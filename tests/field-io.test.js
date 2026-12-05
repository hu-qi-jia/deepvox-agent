// 字段读写的单元测试。用共享假 DOM 搭出页面结构，桥接和文本域写入用可控的假实现，计时用手动时钟。

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeDoc, addField, renderRichValue } = require('./helpers/fake-dom.js');
const { createClock, settle } = require('./helpers/clock.js');

globalThis.PromptMessages = require('../src/lib/messages.js');
globalThis.PromptFields = require('../src/lib/fields.js');
globalThis.PromptEditorDom = require('../src/lib/editor-dom.js');
globalThis.PromptKit = require('../src/lib/value-codec.js');
const { createFieldIo } = require('../src/content/field-io.js');

const G = '﻿';
const FLOW = 'promptConfig_processFlow';
const KNOWLEDGE = 'promptConfig_knowledge';
const NAMES = { 13778: '门店名称' };
const countText = (value) => String(value).replace(/\$\{-?\d+\}/g, 'X').length;

/**
 * 搭一个带一个字段的假页面。
 * bridge：'apply' 表示收到写请求后立刻更新页面并确认；'silent' 表示不回应；函数则自定义。
 */
function setup({ id = FLOW, kind = 'rich', value = '', counter = null, visible = true, bridge = 'apply' } = {}) {
  const doc = createFakeDoc();
  const field = addField(doc, id, { kind, counter, visible });
  if (kind === 'rich') renderRichValue(field.editor, value, NAMES);
  else field.control.value = value;

  const clock = createClock();
  const textareaWrites = [];
  const requests = [];

  /** 模拟页面收到新值后的反应：重建编辑器 / 更新文本域和计数。 */
  const applyValue = (next) => {
    if (kind === 'rich') renderRichValue(field.editor, next, NAMES);
    else field.control.value = next;
    if (field.counterEl) field.counterEl.textContent = `${countText(next)}/${field.counterEl.textContent.split('/')[1]}`;
  };

  doc.defaultView.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'prompt-kit:isolated') return;
    requests.push(data);
    if (bridge === 'silent') return;
    if (typeof bridge === 'function') {
      bridge(data, { field, applyValue, doc });
      return;
    }
    applyValue(data.value);
    doc.defaultView.emit('message', {
      source: doc.defaultView,
      data: { source: 'prompt-kit:main', requestId: data.requestId, ok: true, id: data.id },
    });
  });

  const io = createFieldIo(doc, {
    win: doc.defaultView,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    writeTextarea: (el, next) => {
      textareaWrites.push({ el, value: next });
      applyValue(next);
      return null;
    },
  });

  return { doc, field, clock, io, requests, textareaWrites };
}

// ---------- 读 ----------

test('读富文本：返回控件类型、值、变量清单、计数和上限', async () => {
  const value = `第一行\n或 ${G}\${13778}${G}已有值`;
  const { io } = setup({ value, counter: '16/4000' });
  assert.deepEqual(await io.read(FLOW), {
    ok: true,
    id: FLOW,
    kind: 'rich',
    counter: 16,
    max: 4000,
    hidden: false,
    value,
    vars: [{ id: '13778', name: '门店名称' }],
  });
});

test('读文本域：值来自 textarea，变量清单为空', async () => {
  const { io } = setup({ id: KNOWLEDGE, kind: 'textarea', value: '知识内容', counter: '4/20000' });
  assert.deepEqual(await io.read(KNOWLEDGE), {
    ok: true,
    id: KNOWLEDGE,
    kind: 'textarea',
    counter: 4,
    max: 20000,
    hidden: false,
    value: '知识内容',
    vars: [],
  });
});

test('读不到字段：找不到、未展开、结构不符各有可读的原因', async () => {
  const missing = setup();
  assert.deepEqual(await missing.io.read('not_exists'), { ok: false, id: 'not_exists', error: '页面上找不到这个字段' });

  const hidden = setup({ visible: false });
  assert.deepEqual(await hidden.io.read(FLOW), { ok: false, id: FLOW, error: '字段所在的面板没有展开' });

  const changed = setup();
  changed.field.control.tagName = 'DIV';
  changed.field.control.children = [];
  assert.match((await changed.io.read(FLOW)).error, /字段结构与预期不符/);
});

test('计数：编辑器里的「1/2」不算；没有计数元素时计数和上限为 null', async () => {
  const { io, field } = setup({ value: '1/2\n3/4', counter: null });
  const result = await io.read(FLOW);
  assert.equal(result.counter, null);
  assert.equal(result.max, null);

  field.counterEl = field.content.ownerDocument.createElement('DIV');
  field.counterEl.textContent = '9 / 100';
  field.content.appendChild(field.counterEl);
  const withCounter = await io.read(FLOW);
  assert.equal(withCounter.counter, 9);
  assert.equal(withCounter.max, 100);
});

test('值里有标记但没有对应标签时，变量用 id 顶上', async () => {
  const { io, field } = setup();
  // 手工塞一个没有 varItem 标签的标记
  const p = field.editor.ownerDocument.createElement('P');
  const text = field.editor.ownerDocument.createTextNode(`${G}\${99}${G}`);
  p.appendChild(text);
  field.editor.appendChild(p);
  const result = await io.read(FLOW);
  assert.deepEqual(result.vars, [{ id: '99', name: '99' }]);
});

// ---------- 写 ----------

test('写文本域：交给原生 setter 写入，等页面更新后核对通过', async () => {
  const { io, clock, textareaWrites } = setup({ id: KNOWLEDGE, kind: 'textarea', value: '旧', counter: '1/20000' });
  const promise = io.write(KNOWLEDGE, '新的知识内容');
  assert.equal(textareaWrites.length, 1);
  assert.equal(textareaWrites[0].value, '新的知识内容');

  await settle();
  clock.tick(350);
  assert.deepEqual(await promise, { ok: true, id: KNOWLEDGE, counter: 6, max: 20000 });
});

test('写文本域：写入实现报错时直接返回失败', async () => {
  const doc = createFakeDoc();
  const field = addField(doc, KNOWLEDGE, { kind: 'textarea', counter: '1/20000' });
  const io = createFieldIo(doc, { win: doc.defaultView, writeTextarea: () => '浏览器不支持用原生 setter 写入文本域' });
  assert.deepEqual(await io.write(KNOWLEDGE, 'x'), { ok: false, id: KNOWLEDGE, error: '浏览器不支持用原生 setter 写入文本域' });
  assert.ok(field);
});

test('写富文本：通过桥接把值交给页面，页面更新后核对通过', async () => {
  const { io, clock, requests, field } = setup({ value: '原文', counter: '2/4000' });
  const next = `改：${G}\${13778}${G}`;
  const promise = io.write(FLOW, next);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].source, 'prompt-kit:isolated');
  assert.equal(requests[0].action, 'write-rich');
  assert.equal(requests[0].id, FLOW);
  assert.equal(requests[0].value, next);
  assert.match(requests[0].requestId, /^pk-\d+-\d+$/);

  await settle();
  clock.tick(350);
  assert.deepEqual(await promise, { ok: true, id: FLOW, counter: countText(next), max: 4000 });
  assert.equal(field.editor.children.length, 1);
});

test('写富文本：桥接回报失败时带上原因', async () => {
  const { io, clock } = setup({
    value: '原文',
    counter: '2/4000',
    bridge: (data, { doc }) => {
      doc.defaultView.emit('message', {
        source: doc.defaultView,
        data: { source: 'prompt-kit:main', requestId: data.requestId, ok: false, id: data.id, error: '找不到字段的表单 onChange，页面结构可能已变化' },
      });
    },
  });
  const promise = io.write(FLOW, 'x');
  await settle();
  assert.deepEqual(await promise, { ok: false, id: FLOW, error: '找不到字段的表单 onChange，页面结构可能已变化' });
  assert.equal(clock.size(), 0);
});

test('写富文本：桥接没有响应时超时返回可读的错误', async () => {
  const { io, clock } = setup({ value: '原文', counter: '2/4000', bridge: 'silent' });
  const promise = io.write(FLOW, 'x');
  await settle();
  clock.tick(6000);
  assert.deepEqual(await promise, { ok: false, id: FLOW, error: '页面桥接没有响应，请刷新页面后重试' });
});

test('来源不对或 requestId 不对的消息不会被当成响应', async () => {
  const { io, clock, doc } = setup({ value: '原文', counter: '2/4000', bridge: 'silent' });
  const promise = io.write(FLOW, 'x');
  await settle();
  doc.defaultView.emit('message', { source: doc.defaultView, data: { source: 'prompt-kit:isolated', requestId: 'pk-1', ok: true } });
  doc.defaultView.emit('message', { source: doc.defaultView, data: { source: 'prompt-kit:main', requestId: 'other', ok: true } });
  doc.defaultView.emit('message', { source: {}, data: { source: 'prompt-kit:main', requestId: 'pk-1', ok: true } });
  await settle();
  clock.tick(6000);
  assert.equal((await promise).ok, false);
});

test('核对失败后隔一会儿复核：页面渲染慢时不误报', async () => {
  const { io, clock, field } = setup({
    value: '原文',
    counter: '2/4000',
    bridge: (data, ctx) => {
      // 先确认，页面内容稍后才更新
      ctx.doc.defaultView.emit('message', {
        source: ctx.doc.defaultView,
        data: { source: 'prompt-kit:main', requestId: data.requestId, ok: true, id: data.id },
      });
    },
  });
  const promise = io.write(FLOW, '新内容');
  await settle();
  clock.tick(350);
  await settle();
  assert.equal(field.editor.children[0].textContent, '原文', '第一次核对时页面还没更新');

  // 复核前页面更新了
  renderRichValue(field.editor, '新内容', NAMES);
  field.counterEl.textContent = `${countText('新内容')}/4000`;
  clock.tick(400);
  assert.deepEqual(await promise, { ok: true, id: FLOW, counter: 3, max: 4000 });
});

test('复核仍失败：返回「写入后页面内容与预期不一致」', async () => {
  const { io, clock } = setup({
    value: '原文',
    counter: '2/4000',
    bridge: (data, { doc }) => {
      // 只确认，不更新页面
      doc.defaultView.emit('message', {
        source: doc.defaultView,
        data: { source: 'prompt-kit:main', requestId: data.requestId, ok: true, id: data.id },
      });
    },
  });
  const promise = io.write(FLOW, '新内容');
  await settle();
  clock.tick(350);
  await settle();
  clock.tick(400);
  assert.deepEqual(await promise, { ok: false, id: FLOW, error: '写入后页面内容与预期不一致' });
});

test('页面计数与写入的值对不上时返回失败', async () => {
  const { io, clock } = setup({
    value: '原文',
    counter: '2/4000',
    bridge: (data, ctx) => {
      ctx.applyValue(data.value);
      ctx.field.counterEl.textContent = '999/4000'; // 页面计数出错
      ctx.doc.defaultView.emit('message', {
        source: ctx.doc.defaultView,
        data: { source: 'prompt-kit:main', requestId: data.requestId, ok: true, id: data.id },
      });
    },
  });
  const promise = io.write(FLOW, '新内容');
  await settle();
  clock.tick(350);
  await settle();
  clock.tick(400);
  assert.deepEqual(await promise, { ok: false, id: FLOW, error: '写入后页面计数与预期不一致' });
});

test('结尾空行不参与核对（页面会自行规整）', async () => {
  const { io, clock } = setup({
    value: '原文',
    counter: '2/4000',
    bridge: (data, ctx) => {
      // 页面把结尾空行规整掉了
      const trimmed = data.value.replace(/\n+$/, '');
      renderRichValue(ctx.field.editor, trimmed, NAMES);
      ctx.field.counterEl.textContent = `${countText(data.value)}/4000`;
      ctx.doc.defaultView.emit('message', {
        source: ctx.doc.defaultView,
        data: { source: 'prompt-kit:main', requestId: data.requestId, ok: true, id: data.id },
      });
    },
  });
  const promise = io.write(FLOW, '新内容\n\n');
  await settle();
  clock.tick(350);
  assert.deepEqual(await promise, { ok: true, id: FLOW, counter: 5, max: 4000 });
});

test('连续写入同一个字段：旧的那次返回 superseded', async () => {
  const { io, clock } = setup({ id: KNOWLEDGE, kind: 'textarea', value: '旧', counter: '1/20000' });
  const first = io.write(KNOWLEDGE, '第一次');
  await settle();
  const second = io.write(KNOWLEDGE, '第二次');
  await settle();
  clock.tick(350);

  assert.deepEqual(await first, { ok: true, id: KNOWLEDGE, superseded: true });
  assert.deepEqual(await second, { ok: true, id: KNOWLEDGE, counter: 3, max: 20000 });
});

test('写不存在的字段：直接返回失败，不发桥接消息', async () => {
  const { io, requests } = setup();
  assert.deepEqual(await io.write('not_exists', 'x'), { ok: false, id: 'not_exists', error: '页面上找不到这个字段' });
  assert.equal(requests.length, 0);
});
