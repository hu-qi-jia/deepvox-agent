// 全屏编辑弹窗的单元测试。用共享假 DOM 顶替页面，验证打开、显示、关闭和几个交互细节。

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeDoc, createEvent } = require('./helpers/fake-dom.js');

globalThis.PromptFields = require('../src/lib/fields.js');
globalThis.PromptKit = require('../src/lib/value-codec.js');
const { HOST_ID, createModal } = require('../src/content/modal.js');

const G = '﻿';
const FLOW = 'promptConfig_processFlow';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createIo(read) {
  const calls = [];
  return {
    calls,
    read(id) {
      calls.push(id);
      return Promise.resolve(typeof read === 'function' ? read(id, calls.length) : read);
    },
    write(id, value) {
      calls.push(['write', id, value]);
      return Promise.resolve({ ok: true });
    },
  };
}

/** 从假页面里把弹窗的各个元素找出来；没有弹窗时返回 null。 */
function uiOf(doc) {
  const host = doc.body.children.find((child) => child.id === HOST_ID);
  if (!host) return null;
  const backdrop = host.shadowRoot.children[1];
  const sheet = backdrop.children[0];
  const [header, body, footer] = sheet.children;
  const titleGroup = header.children[0];
  return {
    host,
    shadow: host.shadowRoot,
    backdrop,
    sheet,
    title: titleGroup.children[0],
    count: titleGroup.children[1],
    closeButton: header.children[1],
    editor: body.children[0],
    errorBox: body.children[1],
    errorText: body.children[1].children[0],
    retryButton: body.children[1].children[1],
    status: footer.children[0],
    hint: footer.children[1],
  };
}

const READ_OK = { ok: true, value: 'x', vars: [], counter: 1, max: null };

test('打开后先显示加载中，读取成功后显示字段名、内容和计数', async () => {
  const doc = createFakeDoc();
  const io = createIo({
    ok: true,
    id: FLOW,
    kind: 'rich',
    value: `第一行\n或 ${G}\${13778}${G}已有值`,
    vars: [{ id: '13778', name: '门店名称' }],
    counter: 12,
    max: 4000,
  });
  const modal = createModal(doc, { fieldIo: io });
  modal.open(FLOW);

  let ui = uiOf(doc);
  assert.ok(ui, '弹窗宿主应该挂在 body 下');
  assert.equal(ui.host.parentNode, doc.body);
  assert.equal(ui.host.getAttribute('data-prompt-kit-field'), FLOW);
  assert.match(ui.host.style.cssText, /position:fixed/);
  assert.equal(ui.sheet.getAttribute('role'), 'dialog');
  assert.equal(ui.sheet.getAttribute('aria-labelledby'), 'pk-title');
  assert.equal(ui.shadow.children[0].tagName, 'STYLE');
  assert.equal(ui.title.textContent, '处理流程');
  assert.equal(ui.editor.value, '加载中…');
  assert.equal(ui.editor.readOnly, true);
  assert.deepEqual(io.calls, [FLOW]);

  await flush();
  ui = uiOf(doc);
  assert.equal(ui.editor.value, '第一行\n或 {{门店名称}}已有值');
  assert.equal(ui.count.textContent, '12 / 4000');
  assert.equal(ui.status.textContent, '只读预览');
  assert.equal(ui.errorBox.hidden, true);
  assert.equal(ui.editor.hidden, false);
  assert.equal(modal.isOpen(), true);
});

test('没有上限时只显示已用；超过上限时计数标红', async () => {
  const doc = createFakeDoc();
  let modal = createModal(doc, { fieldIo: createIo({ ...READ_OK, value: 'abcd', counter: 4, max: null }) });
  modal.open(FLOW);
  await flush();
  assert.equal(uiOf(doc).count.textContent, '4');
  assert.equal(uiOf(doc).count.classList.contains('pk-over'), false);
  modal.close();

  modal = createModal(doc, { fieldIo: createIo({ ...READ_OK, value: 'abcdef', counter: 6, max: 3 }) });
  modal.open(FLOW);
  await flush();
  assert.equal(uiOf(doc).count.textContent, '6 / 3');
  assert.equal(uiOf(doc).count.classList.contains('pk-over'), true);
});

test('未知字段的标题用 id', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open('some_field');
  await flush();
  assert.equal(uiOf(doc).title.textContent, 'some_field');
});

test('读取失败时显示错误和重试按钮，重试成功后显示内容', async () => {
  const doc = createFakeDoc();
  let attempt = 0;
  const io = createIo(() => {
    attempt += 1;
    return attempt === 1
      ? { ok: false, error: '页面桥接没有响应' }
      : { ...READ_OK, value: '好了', counter: 2, max: 100 };
  });
  const modal = createModal(doc, { fieldIo: io });
  modal.open(FLOW);
  await flush();

  let ui = uiOf(doc);
  assert.equal(ui.editor.hidden, true);
  assert.equal(ui.errorBox.hidden, false);
  assert.equal(ui.errorText.textContent, '读取失败：页面桥接没有响应');
  assert.equal(ui.status.textContent, '读取失败');

  ui.retryButton.dispatchEvent(createEvent('click'));
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.editor.hidden, false);
  assert.equal(ui.editor.value, '好了');
  assert.equal(io.calls.length, 2);
});

test('读取时抛异常也按读取失败处理', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, {
    fieldIo: {
      read: () => Promise.reject(new Error('炸了')),
      write: () => Promise.resolve({ ok: true }),
    },
  });
  modal.open(FLOW);
  await flush();
  assert.equal(uiOf(doc).errorText.textContent, '读取失败：炸了');
});

test('Esc 关闭：宿主从页面移除，监听器一并移除，并回调 onClose', async () => {
  const doc = createFakeDoc();
  const closed = [];
  const modal = createModal(doc, { fieldIo: createIo(READ_OK), onClose: (id) => closed.push(id) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const event = createEvent('keydown', { key: 'Escape', bubbles: true });
  ui.editor.dispatchEvent(event);

  assert.equal(event.defaultPrevented, true);
  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
  assert.deepEqual(closed, [FLOW]);
  assert.equal(ui.backdrop.listeners.get('keydown').length, 0);
  assert.equal(ui.closeButton.listeners.get('click').length, 0);
  assert.doesNotThrow(() => ui.backdrop.dispatchEvent(createEvent('keydown', { key: 'Escape', bubbles: true })));
});

test('点遮罩不关闭，点「关闭」按钮才关闭', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const mousedown = createEvent('mousedown', { bubbles: true });
  ui.backdrop.dispatchEvent(mousedown);
  assert.equal(modal.isOpen(), true);
  assert.equal(mousedown.defaultPrevented, true);

  ui.closeButton.dispatchEvent(createEvent('click'));
  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
});

test('重复打开只保留一个弹窗', async () => {
  const doc = createFakeDoc();
  const io = createIo(READ_OK);
  const modal = createModal(doc, { fieldIo: io });
  modal.open(FLOW);
  await flush();
  modal.open(FLOW);
  await flush();
  assert.equal(doc.body.children.filter((child) => child.id === HOST_ID).length, 1);
  assert.equal(io.calls.length, 2);
});

test('读取返回前就关闭：结果到达后不再改动页面', async () => {
  const doc = createFakeDoc();
  let resolveRead;
  const modal = createModal(doc, {
    fieldIo: {
      read: () => new Promise((resolve) => {
        resolveRead = resolve;
      }),
      write: () => Promise.resolve({ ok: true }),
    },
  });
  modal.open(FLOW);
  modal.close();
  resolveRead({ ...READ_OK, value: '迟到' });
  await flush();

  assert.equal(uiOf(doc), null);
  assert.equal(modal.isOpen(), false);
});

test('Tab 在弹窗内的可聚焦元素之间循环', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  assert.equal(ui.shadow.activeElement, ui.editor, '打开后焦点在编辑器里');

  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.editor.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.closeButton);

  const shiftTab = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.closeButton.dispatchEvent(shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.editor);

  // 焦点在第一个元素上按 Tab：不是最后一个，交给浏览器自己移动
  ui.closeButton.focus();
  const plainTab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.closeButton.dispatchEvent(plainTab);
  assert.equal(plainTab.defaultPrevented, false, '中间的移动交给浏览器');
});

test('读取失败时重试按钮也参与焦点循环', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo({ ok: false, error: 'x' }) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  // 焦点不在可聚焦元素上（编辑器已隐藏）时，Tab 回到第一个
  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.editor.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.closeButton);

  // 从关闭按钮 Tab 到重试按钮：中间移动不拦截
  const plain = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.closeButton.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, false);

  // 从最后一个（重试按钮）按 Shift+Tab：不是第一个，交给浏览器
  ui.retryButton.focus();
  const plainShift = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.retryButton.dispatchEvent(plainShift);
  assert.equal(plainShift.defaultPrevented, false);

  // 从第一个（关闭按钮）按 Shift+Tab：绕到最后一个（重试按钮）
  ui.closeButton.focus();
  const shiftTab = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.closeButton.dispatchEvent(shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.retryButton);
});

test('滚动：不在编辑器上的滚轮 / 触摸滑动被拦掉', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const onEditor = createEvent('wheel', { bubbles: true });
  ui.editor.dispatchEvent(onEditor);
  assert.equal(onEditor.defaultPrevented, false);

  const onBackdrop = createEvent('wheel', { bubbles: true });
  ui.backdrop.dispatchEvent(onBackdrop);
  assert.equal(onBackdrop.defaultPrevented, true);

  const touch = createEvent('touchmove', { bubbles: true });
  ui.sheet.dispatchEvent(touch);
  assert.equal(touch.defaultPrevented, true);
});

test('弹窗里的输入类事件不传到页面', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const types = ['beforeinput', 'input', 'compositionstart', 'compositionend'];
  const seen = [];
  for (const type of types) {
    doc.body.addEventListener(type, () => seen.push(type));
  }

  for (const type of types) {
    const event = createEvent(type, { bubbles: true });
    ui.editor.dispatchEvent(event);
    assert.equal(event.propagationStopped, true, `${type} 应该被拦在弹窗内`);
  }
  assert.deepEqual(seen, []);
});

test('键盘事件在 window 捕获阶段就被拦掉，Esc 也在这里处理；关闭后监听器移除', async () => {
  const doc = createFakeDoc();
  const modal = createModal(doc, { fieldIo: createIo(READ_OK) });
  modal.open(FLOW);
  await flush();

  for (const type of ['keydown', 'keyup', 'keypress']) {
    assert.equal(doc.defaultView.listenerCount(type), 1, `${type} 应该有一个捕获监听`);
  }

  const key = createEvent('keydown', { key: 'a' });
  doc.defaultView.emit('keydown', key);
  assert.equal(key.propagationStopped, true);
  assert.equal(modal.isOpen(), true);

  const esc = createEvent('keydown', { key: 'Escape' });
  doc.defaultView.emit('keydown', esc);
  assert.equal(esc.defaultPrevented, true);
  assert.equal(modal.isOpen(), false);

  for (const type of ['keydown', 'keyup', 'keypress']) {
    assert.equal(doc.defaultView.listenerCount(type), 0, `${type} 的捕获监听应该移除`);
  }
});
