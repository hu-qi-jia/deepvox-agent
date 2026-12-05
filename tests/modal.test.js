// 全屏编辑弹窗的单元测试。用共享假 DOM 顶替页面，验证打开、显示、编辑同步、关闭确认和几个交互细节。

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeDoc, createEvent } = require('./helpers/fake-dom.js');
const { createClock, settle } = require('./helpers/clock.js');

globalThis.PromptFields = require('../src/lib/fields.js');
globalThis.PromptKit = require('../src/lib/value-codec.js');
globalThis.PromptSyncController = require('../src/lib/sync-controller.js');
globalThis.PromptMessages = require('../src/lib/messages.js');
globalThis.PromptStructure = require('../src/lib/structure-prompt.js');
globalThis.PromptStructureFormat = require('../src/lib/structure-format.js');
globalThis.PromptFormatRules = require('../src/lib/format-rules.js');
globalThis.PromptVariableCatalog = require('../src/lib/variable-catalog.js');
globalThis.PromptVariableCatalogClient = require('../src/content/variable-catalog.js');
const { createSyncController, DEFAULT_DELAY_MS } = require('../src/lib/sync-controller.js');
const { HOST_ID, createModal } = require('../src/content/modal.js');

const G = '﻿';
const FLOW = 'promptConfig_processFlow';
const flush = settle;

const READ_OK = { ok: true, kind: 'rich', value: '原文', vars: [], counter: 2, max: null };

/** 可控的字段读写：读立即返回，写的兑现时机由测试决定。 */
function createIo(read) {
  const reads = [];
  const writes = [];
  return {
    reads,
    writes,
    read(id) {
      reads.push(id);
      return Promise.resolve(typeof read === 'function' ? read(id, reads.length) : read);
    },
    write(id, value) {
      return new Promise((resolve) => writes.push({ id, value, resolve }));
    },
    settleWrite(index, result) {
      writes[index].resolve(result);
    },
  };
}

function setup({ read = READ_OK, sendMessage, loadVariables, useModel = false } = {}) {
  const doc = createFakeDoc();
  const clock = createClock();
  const io = createIo(read);
  const modal = createModal(doc, {
    fieldIo: io,
    sendMessage,
    loadVariables,
    getUseModel: () => useModel,
    createController: (options) =>
      createSyncController({ ...options, setTimer: clock.setTimer, clearTimer: clock.clearTimer }),
  });
  return { doc, clock, io, modal };
}

/** 从假页面里把弹窗的各个元素找出来（按类名）；没有弹窗时返回 null。 */
function uiOf(doc) {
  const host = doc.body.children.find((child) => child.id === HOST_ID);
  if (!host) return null;
  const shadow = host.shadowRoot;
  const backdrop = shadow.children[1];
  const sheet = backdrop.children[0];
  const q = (selector) => sheet.querySelector(selector);
  return {
    host,
    shadow,
    backdrop,
    sheet,
    title: q('.pk-title'),
    count: q('.pk-count'),
    closeButton: q('.pk-close'),
    editor: q('.pk-editor'),
    card: q('.pk-card'),
    errorBox: q('.pk-error'),
    errorText: q('.pk-error-text'),
    retryButton: q('.pk-retry'),
    notice: q('.pk-notice'),
    warn: q('.pk-warn'),
    footer: q('.pk-footer'),
    variableButton: q('.pk-variable'),
    structureButton: q('.pk-structure'),
    picker: q('.pk-picker'),
    pickerNote: q('.pk-picker-note'),
    pickerSearch: q('.pk-picker-search'),
    pickerList: q('.pk-picker-list'),
    pickerClose: q('.pk-picker-close'),
    compare: q('.pk-compare'),
    before: q('.pk-before'),
    after: q('.pk-after'),
    report: q('.pk-report'),
    cancelButton: q('.pk-cancel'),
    applyButton: q('.pk-apply'),
    confirm: q('.pk-confirm'),
    confirmText: q('.pk-alert-message'),
    stayButton: q('.pk-stay'),
    discardButton: q('.pk-discard'),
    status: q('.pk-status'),
    hint: q('.pk-hint'),
  };
}

/** 模拟在文本域里输入。 */
function type(ui, text) {
  ui.editor.value = text;
  ui.editor.dispatchEvent(createEvent('input', { bubbles: true }));
}

const pressEsc = (ui) => {
  const event = createEvent('keydown', { key: 'Escape', bubbles: true });
  ui.editor.dispatchEvent(event);
  return event;
};

// ---------- 打开、显示、关闭 ----------

test('打开后先显示加载中，读取成功后显示字段名、内容和计数', async () => {
  const { doc, io, modal } = setup({
    read: {
      ok: true,
      id: FLOW,
      kind: 'rich',
      value: `第一行\n或 ${G}\${13778}${G}已有值`,
      vars: [{ id: '13778', name: '门店名称' }],
      counter: 12,
      max: 4000,
    },
  });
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
  assert.deepEqual(io.reads, [FLOW]);

  await flush();
  ui = uiOf(doc);
  assert.equal(ui.editor.value, '第一行\n或 {{门店名称}}已有值');
  assert.equal(ui.editor.readOnly, false);
  assert.equal(ui.count.textContent, '12 / 4000');
  assert.equal(ui.status.textContent, '已同步');
  assert.equal(ui.errorBox.hidden, true);
  assert.equal(ui.editor.hidden, false);
  assert.equal(ui.confirm.hidden, true);
  assert.equal(modal.isOpen(), true);
});

test('没有上限时只显示已用；内容已超过上限时计数标红', async () => {
  const { doc, modal } = setup({ read: { ...READ_OK, value: 'abcd', counter: 4, max: null } });
  modal.open(FLOW);
  await flush();
  assert.equal(uiOf(doc).count.textContent, '4');
  assert.equal(uiOf(doc).count.classList.contains('pk-over'), false);
  modal.close();

  modal.open(FLOW);
  await flush();
  assert.equal(uiOf(doc).count.textContent, '4');
  modal.close();

  const over = setup({ read: { ...READ_OK, value: 'abcdef', counter: 6, max: 3 } });
  over.modal.open(FLOW);
  await flush();
  assert.equal(uiOf(over.doc).count.textContent, '6 / 3');
  assert.equal(uiOf(over.doc).count.classList.contains('pk-over'), true);
});

test('未知字段的标题用 id', async () => {
  const { doc, modal } = setup();
  modal.open('some_field');
  await flush();
  assert.equal(uiOf(doc).title.textContent, 'some_field');
});

test('读取失败时显示错误和重试按钮，重试成功后显示内容', async () => {
  const { doc, io, modal } = setup({
    read: (_id, attempt) =>
      attempt === 1 ? { ok: false, error: '页面桥接没有响应' } : { ...READ_OK, value: '好了', counter: 2, max: 100 },
  });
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
  assert.equal(io.reads.length, 2);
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

test('已同步时 Esc 直接关闭：宿主移除、监听器移除、回调 onClose', async () => {
  const doc = createFakeDoc();
  const closed = [];
  const modal = createModal(doc, {
    fieldIo: createIo(READ_OK),
    onClose: (id) => closed.push(id),
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const event = pressEsc(ui);
  assert.equal(event.defaultPrevented, true);
  await flush();

  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
  assert.deepEqual(closed, [FLOW]);
  assert.equal(ui.backdrop.listeners.get('keydown').length, 0);
  assert.equal(ui.closeButton.listeners.get('click').length, 0);
  assert.equal(doc.defaultView.listenerCount('keydown'), 0);
  assert.equal(doc.defaultView.listenerCount('blur'), 0);
  assert.equal(doc.listenerCount('visibilitychange'), 0);
  assert.doesNotThrow(() => ui.backdrop.dispatchEvent(createEvent('keydown', { key: 'Escape', bubbles: true })));
});

test('点遮罩不关闭，点「关闭」按钮才关闭', async () => {
  const { doc, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const mousedown = createEvent('mousedown', { bubbles: true });
  ui.backdrop.dispatchEvent(mousedown);
  assert.equal(modal.isOpen(), true);
  assert.equal(mousedown.defaultPrevented, true);

  ui.closeButton.dispatchEvent(createEvent('click'));
  await flush();
  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
});

test('重复打开只保留一个弹窗', async () => {
  const { doc, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  modal.open(FLOW);
  await flush();
  assert.equal(doc.body.children.filter((child) => child.id === HOST_ID).length, 1);
  assert.equal(io.reads.length, 2);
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

// ---------- 编辑与同步 ----------

test('输入后防抖到期写回页面，成功后显示「已同步」和页面计数', async () => {
  const { doc, clock, io, modal } = setup({ read: { ...READ_OK, value: '原文', counter: 2, max: 100 } });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  type(ui, '新内容');
  assert.equal(ui.status.textContent, '同步中…');
  assert.equal(io.writes.length, 0);

  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes.length, 1);
  assert.equal(io.writes[0].id, FLOW);
  assert.equal(io.writes[0].value, '新内容');

  io.settleWrite(0, { ok: true, counter: 3 });
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.status.textContent, '已同步');
  assert.equal(ui.status.classList.contains('pk-bad'), false);
  assert.equal(ui.count.textContent, '3 / 100');
});

test('变量显示成 {{名称}}，写回时还原成变量标记', async () => {
  const { doc, clock, io, modal } = setup({
    read: {
      ok: true,
      value: `或 ${G}\${13778}${G}已有值`,
      vars: [{ id: '13778', name: '门店名称' }],
      counter: 9,
      max: 4000,
    },
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.editor.value, '或 {{门店名称}}已有值');

  type(ui, '改：{{门店名称}}');
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes[0].value, `改：${G}\${13778}${G}`);
});

test('组字期间不同步，组字结束后才同步', async () => {
  const { doc, clock, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  ui.editor.dispatchEvent(createEvent('compositionstart', { bubbles: true }));
  type(ui, 'zhong');
  clock.tick(1000);
  await flush();
  assert.equal(io.writes.length, 0);
  assert.equal(ui.status.textContent, '已同步');

  ui.editor.value = '中';
  ui.editor.dispatchEvent(createEvent('compositionend', { bubbles: true }));
  assert.equal(ui.status.textContent, '同步中…');
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.deepEqual(io.writes.map((item) => item.value), ['中']);
});

test('超限：标红提示、不写入；删减到上限内后恢复同步', async () => {
  const { doc, clock, io, modal } = setup({ read: { ...READ_OK, value: 'abcde', counter: 5, max: 5 } });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  type(ui, 'abcdef');
  assert.equal(ui.status.textContent, '超出上限，未同步');
  assert.equal(ui.status.title, '超出上限，未同步');
  assert.equal(ui.status.classList.contains('pk-bad'), true);
  assert.equal(ui.count.textContent, '6 / 5');
  assert.equal(ui.count.classList.contains('pk-over'), true);
  assert.equal(ui.editor.classList.contains('pk-over'), true);

  clock.tick(1000);
  await flush();
  assert.equal(io.writes.length, 0);

  type(ui, 'abcd');
  ui = uiOf(doc);
  assert.equal(ui.status.textContent, '同步中…');
  assert.equal(ui.status.classList.contains('pk-bad'), false);
  assert.equal(ui.count.classList.contains('pk-over'), false);
  assert.equal(ui.editor.classList.contains('pk-over'), false);

  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.deepEqual(io.writes.map((item) => item.value), ['abcd']);
});

test('写入失败：状态栏显示原因并标红', async () => {
  const { doc, clock, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'x');
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  io.settleWrite(0, { ok: false, error: '写入后页面内容与预期不一致' });
  await flush();

  assert.equal(ui.status.textContent, '同步失败：写入后页面内容与预期不一致');
  assert.equal(ui.status.classList.contains('pk-bad'), true);
});

test('未识别的变量给出提示，不阻止同步', async () => {
  const { doc, clock, io, modal } = setup({
    read: { ok: true, value: 'x', vars: [{ id: '13778', name: '门店名称' }], counter: 1, max: 100 },
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.warn.hidden, true);

  type(ui, '{{甲}} {{门店名称}}');
  assert.equal(ui.warn.hidden, false);
  assert.match(ui.warn.textContent, /\{\{甲\}\}/);
  assert.match(ui.warn.textContent, /按普通文本写入/);

  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  io.settleWrite(0, { ok: true, counter: 12 });
  await flush();
  assert.equal(ui.warn.hidden, false, '内容没变，提示还在');

  type(ui, '{{门店名称}}');
  assert.equal(ui.warn.hidden, true);
});

test('失焦和标签页隐藏时强制同步；标签页可见时不触发', async () => {
  const { doc, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'x');
  doc.defaultView.emit('blur', createEvent('blur'));
  await flush();
  assert.equal(io.writes.length, 1);
  io.settleWrite(0, { ok: true, counter: 1 });
  await flush();

  type(ui, 'xy');
  doc.visibilityState = 'hidden';
  doc.emit('visibilitychange', createEvent('visibilitychange'));
  await flush();
  assert.equal(io.writes.length, 2);
  io.settleWrite(1, { ok: true, counter: 2 });
  await flush();

  type(ui, 'xyz');
  doc.visibilityState = 'visible';
  doc.emit('visibilitychange', createEvent('visibilitychange'));
  await flush();
  assert.equal(io.writes.length, 2);
});

// ---------- 关闭前的同步与确认 ----------

test('关闭前强制同步：还没到防抖的改动在关闭时写入，成功后直接关闭', async () => {
  const { doc, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'x');
  assert.equal(io.writes.length, 0);

  pressEsc(ui);
  await flush();
  assert.equal(io.writes.length, 1, '关闭时立即写入');
  assert.equal(modal.isOpen(), true, '等写入结果');

  io.settleWrite(0, { ok: true, counter: 1 });
  await flush();
  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
});

test('有未同步改动（超限）时关闭要确认：继续编辑 / 放弃改动', async () => {
  const { doc, io, modal } = setup({ read: { ...READ_OK, value: 'ab', counter: 2, max: 2 } });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  type(ui, 'abc');
  pressEsc(ui);
  await flush();

  ui = uiOf(doc);
  assert.equal(modal.isOpen(), true);
  assert.equal(io.writes.length, 0, '超限不写入');
  assert.equal(ui.confirm.hidden, false);
  assert.match(ui.confirmText.textContent, /超出了字数上限/);
  assert.equal(ui.shadow.activeElement, ui.stayButton);

  ui.stayButton.dispatchEvent(createEvent('click'));
  assert.equal(ui.confirm.hidden, true);
  assert.equal(ui.shadow.activeElement, ui.editor);
  assert.equal(modal.isOpen(), true);

  pressEsc(ui);
  await flush();
  assert.equal(uiOf(doc).confirm.hidden, false, '再次 Esc 仍然只是确认');

  uiOf(doc).discardButton.dispatchEvent(createEvent('click'));
  assert.equal(modal.isOpen(), false);
  assert.equal(uiOf(doc), null);
});

test('写入失败后关闭要确认，放弃改动才关闭', async () => {
  const { doc, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'x');
  pressEsc(ui);
  await flush();
  io.settleWrite(0, { ok: false, error: '桥接超时' });
  await flush();

  assert.equal(modal.isOpen(), true);
  assert.equal(ui.confirm.hidden, false);
  assert.match(ui.confirmText.textContent, /同步失败（桥接超时）/);

  ui.discardButton.dispatchEvent(createEvent('click'));
  assert.equal(modal.isOpen(), false);
});

test('同步成功后确认条自动消失', async () => {
  const { doc, clock, io, modal } = setup({ read: { ...READ_OK, value: 'ab', counter: 2, max: 2 } });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'abc');
  pressEsc(ui);
  await flush();
  assert.equal(ui.confirm.hidden, false);

  type(ui, 'a');
  assert.equal(ui.confirm.hidden, true, '回到上限内，开始同步');
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  io.settleWrite(0, { ok: true, counter: 1 });
  await flush();
  assert.equal(ui.confirm.hidden, true);
  assert.equal(ui.status.textContent, '已同步');
});

test('关闭会销毁控制器：迟到的写入结果不再改动页面', async () => {
  const { doc, clock, io, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'x');
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes.length, 1);

  modal.close();
  assert.equal(uiOf(doc), null);
  assert.doesNotThrow(() => io.settleWrite(0, { ok: true, counter: 1 }));
  await flush();
  assert.equal(doc.defaultView.listenerCount('blur'), 0);
  assert.equal(doc.listenerCount('visibilitychange'), 0);
});

// ---------- 焦点、滚动、事件隔离 ----------

test('Tab 在弹窗内的可聚焦元素之间循环', async () => {
  const { doc, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  assert.equal(ui.shadow.activeElement, ui.editor, '打开后焦点在编辑器里');

  // 编辑器后面还有「一键结构化」按钮：编辑器 → 按钮交给浏览器，编辑器 → 关闭是绕回
  const plainFromEditor = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.editor.dispatchEvent(plainFromEditor);
  assert.equal(plainFromEditor.defaultPrevented, false);

  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.structureButton.focus();
  ui.structureButton.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.closeButton);

  const shiftTab = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.closeButton.dispatchEvent(shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.structureButton);

  ui.closeButton.focus();
  const plainTab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.closeButton.dispatchEvent(plainTab);
  assert.equal(plainTab.defaultPrevented, false, '中间的移动交给浏览器');
});

test('读取失败时重试按钮也参与焦点循环', async () => {
  const { doc, modal } = setup({ read: { ok: false, error: 'x' } });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.editor.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.closeButton);

  const plain = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.closeButton.dispatchEvent(plain);
  assert.equal(plain.defaultPrevented, false);

  ui.retryButton.focus();
  const plainShift = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.retryButton.dispatchEvent(plainShift);
  assert.equal(plainShift.defaultPrevented, false);

  ui.closeButton.focus();
  const shiftTab = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.closeButton.dispatchEvent(shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.retryButton);
});

test('警告框打开时，Tab 只在它的两个按钮之间循环；点警告框外面不关闭', async () => {
  const { doc, modal } = setup({ read: { ...READ_OK, value: 'ab', counter: 2, max: 2 } });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, 'abc');
  pressEsc(ui);
  await flush();
  assert.equal(ui.confirm.hidden, false);
  assert.equal(ui.confirm.getAttribute('role'), 'alertdialog');

  // 焦点不在警告框里时，Tab 回到第一个按钮
  ui.closeButton.focus();
  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.closeButton.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.stayButton);

  // 最后一个按钮按 Tab：绕回第一个
  ui.discardButton.focus();
  const wrap = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.discardButton.dispatchEvent(wrap);
  assert.equal(wrap.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.stayButton);

  // 第一个按钮按 Shift+Tab：绕到最后一个
  const shiftTab = createEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true });
  ui.stayButton.dispatchEvent(shiftTab);
  assert.equal(shiftTab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.discardButton);

  // 点警告框外面：不关闭，焦点不跑
  const mousedown = createEvent('mousedown', { bubbles: true });
  ui.confirm.dispatchEvent(mousedown);
  assert.equal(mousedown.defaultPrevented, true);
  assert.equal(modal.isOpen(), true);
  assert.equal(ui.confirm.hidden, false);
});

test('滚动：文本域自己滚；弹窗里别的地方把滚动转给文本域', async () => {
  const { doc, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  const onEditor = createEvent('wheel', { bubbles: true, deltaY: 120 });
  ui.editor.dispatchEvent(onEditor);
  assert.equal(onEditor.defaultPrevented, false);

  // 顶栏 / 页脚 / 内边距上滚：不拦掉，转给文本域
  ui.editor.scrollTop = 0;
  const onFooter = createEvent('wheel', { bubbles: true, deltaY: 200 });
  ui.sheet.dispatchEvent(onFooter);
  assert.equal(onFooter.defaultPrevented, true);
  assert.equal(ui.editor.scrollTop, 200);

  const onHeader = createEvent('wheel', { bubbles: true, deltaY: 3, deltaMode: 1 });
  ui.header = ui.shadow.querySelector('.pk-header');
  ui.header.dispatchEvent(onHeader);
  assert.equal(onHeader.defaultPrevented, true);
  assert.equal(ui.editor.scrollTop, 248, '按行滚时一行算 16px');

  // 遮罩：拦掉，页面不跟着滚
  const onBackdrop = createEvent('wheel', { bubbles: true, deltaY: 100 });
  ui.backdrop.dispatchEvent(onBackdrop);
  assert.equal(onBackdrop.defaultPrevented, true);
  assert.equal(ui.editor.scrollTop, 248, '遮罩上的滚动不转给文本域');

  const touch = createEvent('touchmove', { bubbles: true });
  ui.sheet.dispatchEvent(touch);
  assert.equal(touch.defaultPrevented, true);

  const touchOnEditor = createEvent('touchmove', { bubbles: true });
  ui.editor.dispatchEvent(touchOnEditor);
  assert.equal(touchOnEditor.defaultPrevented, false);
});

test('滚动：变量选择器里的行上滚轮不被拦（列表自己能滚）', async () => {
  const { doc, modal } = setup({ loadVariables: async () => CATALOG });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  click(ui.variableButton);

  const row = ui.pickerList.children[0];
  const event = createEvent('wheel', { bubbles: true, deltaY: 120 });
  row.dispatchEvent(event);
  assert.equal(event.defaultPrevented, false);

  // 选择器的标题区：不归列表，转给文本域之前先被拦（选择器里没有可转的目标）
  const title = ui.shadow.querySelector('.pk-picker-title');
  const onTitle = createEvent('wheel', { bubbles: true, deltaY: 120 });
  title.dispatchEvent(onTitle);
  assert.equal(onTitle.defaultPrevented, true);
});

test('滚动：对比页里按指针所在的栏转，标题栏的滚动转给新文', async () => {
  const sender = createSender([{ ok: true, text: STRUCTURED }]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);

  const onReport = createEvent('wheel', { bubbles: true, deltaY: 120 });
  ui.report.dispatchEvent(onReport);
  assert.equal(onReport.defaultPrevented, false, '检查结果列表自己能滚');

  const onLeftTitle = createEvent('wheel', { bubbles: true, deltaY: 120 });
  ui.shadow.querySelector('.pk-col-before').children[0].dispatchEvent(onLeftTitle);
  assert.equal(onLeftTitle.defaultPrevented, true);
  assert.equal(ui.before.scrollTop, 120);

  const onRightTitle = createEvent('wheel', { bubbles: true, deltaY: 120 });
  ui.shadow.querySelector('.pk-col-after').children[0].dispatchEvent(onRightTitle);
  assert.equal(onRightTitle.defaultPrevented, true);
  assert.equal(ui.after.scrollTop, 120);

  const onHeader = createEvent('wheel', { bubbles: true, deltaY: 90 });
  ui.shadow.querySelector('.pk-header').dispatchEvent(onHeader);
  assert.equal(onHeader.defaultPrevented, true);
  assert.equal(ui.after.scrollTop, 210, '不在任何一栏上时转给可编辑的新文');
});

test('弹窗里的输入类事件不传到页面', async () => {
  const { doc, modal } = setup();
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
  const { doc, modal } = setup();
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
  await flush();
  assert.equal(modal.isOpen(), false);

  for (const type of ['keydown', 'keyup', 'keypress']) {
    assert.equal(doc.defaultView.listenerCount(type), 0, `${type} 的捕获监听应该移除`);
  }
});

test('创建同步控制器时带上打开时读到的原值', async () => {
  const doc = createFakeDoc();
  let captured = null;
  const modal = createModal(doc, {
    fieldIo: createIo({ ...READ_OK, value: '原文' }),
    createController: (options) => {
      captured = options;
      return createSyncController({ ...options, setTimer: () => 0, clearTimer: () => {} });
    },
  });
  modal.open(FLOW);
  await flush();
  assert.equal(captured.originalValue, '原文');
  assert.equal(captured.max, null);
  assert.deepEqual(captured.vars, []);
});

// ---------- 一键结构化 ----------

const ORIGINAL = '### 步骤1\n进入条件：1.a 2.b';
const STRUCTURED = '### 步骤1\n进入条件：\n1. a\n2. b';

/** 可控的后台通道：记录发出的消息，按顺序兑现预设的回应。 */
function createSender(responses) {
  const sent = [];
  const queue = responses.slice();
  return {
    sent,
    sendMessage(message) {
      sent.push(message);
      const next = queue.shift();
      if (typeof next === 'function') return next(message);
      return Promise.resolve(next);
    },
  };
}

const click = (node) => node.dispatchEvent(createEvent('click'));
const editAfter = (ui, text) => {
  ui.after.value = text;
  ui.after.dispatchEvent(createEvent('input', { bubbles: true }));
};
const reportText = (ui) => ui.report.children.map((node) => node.textContent).join('\n');

test('点「一键结构化」：把编辑区当前内容交给后台，显示原文 / 新文对比，页面不被写入', async () => {
  const sender = createSender([{ ok: true, text: `\`\`\`\n${STRUCTURED}\n\`\`\`` }]);
  const { doc, io, modal } = setup({ read: { ...READ_OK, value: '旧内容', counter: 3, max: 100 }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  type(ui, ORIGINAL);
  assert.equal(ui.notice.hidden, true);
  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);

  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].type, PromptMessages.MODEL_CHAT);
  assert.equal(sender.sent[0].messages.length, 2);
  assert.equal(sender.sent[0].messages[0].role, 'system');
  assert.equal(sender.sent[0].messages[1].content, ORIGINAL);

  assert.equal(ui.card.hidden, true);
  assert.equal(ui.compare.hidden, false);
  assert.equal(ui.footer.hidden, true);
  assert.equal(ui.before.value, ORIGINAL);
  assert.equal(ui.after.value, STRUCTURED, '模型输出外面包的代码块标记要去掉');
  assert.equal(ui.before.readOnly, true);
  assert.equal(ui.after.readOnly, false);
  assert.equal(reportText(ui), '');
  assert.equal(ui.applyButton.disabled, false);
  assert.equal(io.writes.length, 0, '确认之前不写页面');
});

test('结构化失败：显示原因，回到编辑，页面不变', async () => {
  const sender = createSender([{ ok: false, error: 'API Key 无效或没有权限（HTTP 401）' }]);
  const { doc, io, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);

  assert.equal(ui.notice.hidden, false);
  assert.match(ui.notice.textContent, /结构化失败：API Key 无效或没有权限（HTTP 401）/);
  assert.match(ui.notice.textContent, /页面内容没有变/);
  assert.equal(ui.card.hidden, false);
  assert.equal(ui.compare.hidden, true);
  assert.equal(ui.editor.readOnly, false);
  assert.equal(ui.structureButton.disabled, false);
  assert.equal(ui.structureButton.textContent, '一键结构化');
  assert.equal(ui.editor.value, ORIGINAL);
  assert.equal(io.writes.length, 0);
});

test('后台没有响应：提示重新加载扩展', async () => {
  const sender = createSender([() => Promise.reject(new Error('Receiving end does not exist'))]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  assert.match(uiOf(doc).notice.textContent, /后台没有响应/);
});

test('取消：回到编辑，编辑区和页面都不变', async () => {
  const sender = createSender([{ ok: true, text: STRUCTURED }]);
  const { doc, io, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);
  click(ui.cancelButton);

  ui = uiOf(doc);
  assert.equal(ui.compare.hidden, true);
  assert.equal(ui.card.hidden, false);
  assert.equal(ui.footer.hidden, false);
  assert.equal(ui.editor.value, ORIGINAL);
  assert.equal(ui.notice.hidden, true);
  assert.equal(io.writes.length, 0);
});

test('确认写入：新文进入编辑区并同步到页面', async () => {
  const sender = createSender([{ ok: true, text: STRUCTURED }]);
  const { doc, clock, io, modal } = setup({ read: { ...READ_OK, value: ORIGINAL, counter: 21, max: 100 }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);
  click(ui.applyButton);

  ui = uiOf(doc);
  assert.equal(ui.compare.hidden, true);
  assert.equal(ui.editor.value, STRUCTURED);
  assert.equal(ui.status.textContent, '同步中…');
  assert.equal(io.writes.length, 0, '还要等防抖');

  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes.length, 1);
  assert.equal(io.writes[0].value, STRUCTURED);
});

test('变量有出入：标红且不能确认；改对后可以确认', async () => {
  const sender = createSender([{ ok: true, text: '### 步骤1\n或 门店名称 已有值' }]);
  const { doc, modal } = setup({
    read: {
      ok: true,
      value: `### 步骤1\n或 ${G}\${13778}${G}已有值`,
      vars: [{ id: '13778', name: '门店名称' }],
      counter: 20,
      max: 4000,
    },
    sendMessage: sender.sendMessage, useModel: true,
  });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);

  assert.match(reportText(ui), /变量有出入：少了 \{\{门店名称\}\}/);
  assert.equal(ui.applyButton.disabled, true);
  click(ui.applyButton);
  assert.equal(uiOf(doc).compare.hidden, false, '点确认也不写入');

  editAfter(ui, '### 步骤1\n或 {{门店名称}} 已有值');
  assert.ok(!reportText(ui).includes('变量有出入'));
  assert.equal(ui.applyButton.disabled, false);
});

test('新文超出字数上限：不能确认', async () => {
  const sender = createSender([{ ok: true, text: '### 步骤1\n' + '一二三四五六七八九十' }]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: '### 步骤1', counter: 6, max: 10 }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();

  assert.match(reportText(ui), /超出字数上限（\d+ \/ 10）/);
  assert.equal(ui.applyButton.disabled, true);
});

test('等模型返回时：按钮禁用、编辑区只读；期间关闭弹窗，结果到达后不改动页面', async () => {
  let resolveSend;
  const sender = createSender([() => new Promise((resolve) => { resolveSend = resolve; })]);
  const { doc, io, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.structureButton.disabled, true);
  assert.equal(ui.structureButton.textContent, '结构化中…');
  assert.equal(ui.editor.readOnly, true);

  modal.close();
  resolveSend({ ok: true, text: STRUCTURED });
  await flush();
  await flush();
  assert.equal(uiOf(doc), null);
  assert.equal(io.writes.length, 0);
});

test('对比页上 Esc 回到编辑，不关弹窗', async () => {
  const sender = createSender([{ ok: true, text: STRUCTURED }]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);

  const event = pressEsc(ui);
  assert.equal(event.defaultPrevented, true);
  await flush();

  assert.equal(modal.isOpen(), true);
  ui = uiOf(doc);
  assert.equal(ui.compare.hidden, true);
  assert.equal(ui.editor.value, ORIGINAL);
  assert.equal(ui.shadow.activeElement, ui.editor);
});

test('对比页上 Tab 在对比区的元素之间循环', async () => {
  const sender = createSender([{ ok: true, text: STRUCTURED }]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.shadow.activeElement, ui.after, '打开对比后焦点在新文上');

  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.applyButton.focus();
  ui.applyButton.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.closeButton);
});

test('顶栏的关闭是图标按钮，没有文字', async () => {
  const { doc, modal } = setup();
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.closeButton.textContent, '');
  assert.equal(ui.closeButton.getAttribute('aria-label'), '关闭');
  assert.equal(ui.closeButton.children[0].tagName.toLowerCase(), 'svg');
});

test('场景知识也能用一键结构化，走通用规则', async () => {
  const sender = createSender([{ ok: true, text: 'x' }]);
  const { doc, modal } = setup({
    read: { ok: true, kind: 'textarea', value: '## 标题\n条件：1.a 2.b', vars: [], counter: 10, max: 100 },
    sendMessage: sender.sendMessage,
    useModel: true,
  });
  modal.open('promptConfig_knowledge');
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.structureButton.hidden, false);

  click(ui.structureButton);
  await flush();
  await flush();
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].messages[0].content, PromptStructure.SYSTEM_PROMPT_GENERAL);
});

test('处理流程走模板规则', async () => {
  const sender = createSender([{ ok: true, text: 'x' }]);
  const { doc, modal } = setup({ read: READ_OK, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  await flush();
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].messages[0].content, PromptStructure.SYSTEM_PROMPT_FLOW);
});

test('文本域字段没有「插入变量」按钮', async () => {
  const loads = [];
  const { doc, modal } = setup({
    read: { ok: true, kind: 'textarea', value: 'x', vars: [], counter: 1, max: 100 },
    loadVariables: async () => {
      loads.push(1);
      return CATALOG;
    },
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.variableButton.hidden, true);
  assert.equal(ui.structureButton.hidden, false);
  click(ui.variableButton);
  assert.equal(ui.picker.hidden, true, '隐藏的按钮点了也不打开选择器');
});

test('默认在本地排版：点「一键结构化」立刻出对比，不调用后台', async () => {
  const original = '### 步骤1\n进入条件：1.a 2.b';
  const { doc, modal } = setup({
    read: { ok: true, kind: 'rich', value: original, vars: [], counter: 21, max: 100 },
    loadVariables: async () => [],
  });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  ui = uiOf(doc);

  assert.equal(ui.compare.hidden, false);
  assert.equal(ui.before.value, original);
  assert.equal(ui.after.value, '### 步骤1\n进入条件：\n1.a\n2.b');
  assert.equal(reportText(ui), '');
  assert.equal(ui.applyButton.disabled, false);
  assert.equal(ui.notice.hidden, true);
});

test('读取失败时没有「一键结构化」按钮', async () => {
  const { doc, modal } = setup({ read: { ok: false, error: 'x' } });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  assert.equal(ui.footer.hidden, true);
});

// ---------- 插入变量 ----------

const CATALOG = [
  { id: '15194', name: '进线次数', description: '用户当天进线的次数' },
  { id: '13778', name: '门店名称', description: '用户咨询的门店标准名称' },
];
const pickerNames = (ui) => ui.pickerList.children.map((node) => node.querySelector('.pk-picker-name').textContent);
const pickRow = (ui, id) => ui.pickerList.children.find((node) => node.getAttribute('data-id') === id);
const search = (ui, text) => {
  ui.pickerSearch.value = text;
  ui.pickerSearch.dispatchEvent(createEvent('input', { bubbles: true }));
};

test('打开弹窗时读取变量清单：清单里的变量和字段里已有的都能选', async () => {
  const loads = [];
  const { doc, modal } = setup({
    read: { ok: true, kind: 'rich', value: `或 ${G}\${999}${G}`, vars: [{ id: '999', name: '老变量' }], counter: 9, max: 100 },
    loadVariables: async () => {
      loads.push(1);
      return CATALOG;
    },
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  assert.equal(loads.length, 1);
  assert.equal(ui.picker.hidden, true);
  click(ui.variableButton);
  assert.equal(ui.picker.hidden, false);
  assert.equal(ui.pickerNote.hidden, true);
  assert.deepEqual(pickerNames(ui), ['进线次数', '门店名称', '老变量']);
  assert.equal(pickRow(ui, '15194').querySelector('.pk-picker-token').textContent, '{{进线次数}}');
  assert.equal(pickRow(ui, '15194').querySelector('.pk-picker-desc').textContent, '用户当天进线的次数');
  assert.equal(ui.shadow.activeElement, ui.pickerSearch);
});

test('选一个变量：插到光标处并同步到页面，写回的是变量标记', async () => {
  const { doc, clock, io, modal } = setup({
    read: { ok: true, kind: 'rich', value: '开头\n结尾', vars: [], counter: 4, max: 100 },
    loadVariables: async () => CATALOG,
  });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.variableButton);
  ui.editor.selectionStart = 2;
  ui.editor.selectionEnd = 2;
  click(pickRow(ui, '15194'));

  ui = uiOf(doc);
  assert.equal(ui.picker.hidden, true);
  assert.equal(ui.editor.value, '开头{{进线次数}}\n结尾');
  assert.equal(ui.shadow.activeElement, ui.editor);
  assert.equal(ui.status.textContent, '同步中…');
  assert.equal(ui.warn.hidden, true, '清单里的变量不算未识别');

  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes.length, 1);
  assert.equal(io.writes[0].value, `开头${G}\${15194}${G}\n结尾`);
});

test('有选区时，插入的变量替换选区', async () => {
  const { doc, modal } = setup({
    read: { ok: true, kind: 'rich', value: '开头\n结尾', vars: [], counter: 4, max: 100 },
    loadVariables: async () => CATALOG,
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  click(ui.variableButton);
  ui.editor.selectionStart = 0;
  ui.editor.selectionEnd = 2;
  click(pickRow(ui, '13778'));
  assert.equal(ui.editor.value, '{{门店名称}}\n结尾');
});

test('搜索变量：按名称或说明过滤，没有匹配时提示', async () => {
  const { doc, modal } = setup({ loadVariables: async () => CATALOG });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  click(ui.variableButton);

  search(ui, '门店');
  assert.deepEqual(pickerNames(ui), ['门店名称']);
  search(ui, '当天');
  assert.deepEqual(pickerNames(ui), ['进线次数']);
  search(ui, '没有这个');
  assert.equal(ui.pickerList.children.length, 1);
  assert.equal(ui.pickerList.children[0].textContent, '没有匹配的变量');
  search(ui, '');
  assert.deepEqual(pickerNames(ui), ['进线次数', '门店名称']);
});

test('变量清单读取失败：提示只能选字段里已有的变量，仍能插入', async () => {
  const { doc, clock, io, modal } = setup({
    read: { ok: true, kind: 'rich', value: '或 已有值', vars: [{ id: '13778', name: '门店名称' }], counter: 6, max: 100 },
    loadVariables: async () => {
      throw new Error('变量清单接口返回 HTTP 500');
    },
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  click(ui.variableButton);
  assert.equal(ui.pickerNote.hidden, false);
  assert.match(ui.pickerNote.textContent, /HTTP 500/);
  assert.match(ui.pickerNote.textContent, /只能选字段里已有的变量/);
  assert.deepEqual(pickerNames(ui), ['门店名称']);

  click(pickRow(ui, '13778'));
  assert.equal(ui.editor.value, '或 已有值{{门店名称}}');
  assert.equal(ui.warn.hidden, true);
  clock.tick(DEFAULT_DELAY_MS);
  await flush();
  assert.equal(io.writes[0].value, `或 已有值${G}\${13778}${G}`);
});

test('清单里没有的 {{xxx}} 仍按普通文本写入并提示', async () => {
  const { doc, modal } = setup({
    read: { ok: true, kind: 'rich', value: 'x', vars: [], counter: 1, max: 100 },
    loadVariables: async () => CATALOG,
  });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);

  type(ui, '{{进线次数}} 和 {{没有这个}}');
  assert.equal(ui.warn.hidden, false);
  assert.match(ui.warn.textContent, /\{\{没有这个\}\}/);
  assert.ok(!ui.warn.textContent.includes('进线次数'));
});

test('选择器打开时 Esc 只关选择器，弹窗还在', async () => {
  const { doc, modal } = setup({ loadVariables: async () => CATALOG });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  click(ui.variableButton);

  const event = pressEsc(ui);
  assert.equal(event.defaultPrevented, true);
  await flush();

  assert.equal(modal.isOpen(), true);
  assert.equal(uiOf(doc).picker.hidden, true);
  assert.equal(uiOf(doc).shadow.activeElement, uiOf(doc).editor);
});

test('点「取消」关选择器；点选择器外面不关', async () => {
  const { doc, modal } = setup({ loadVariables: async () => CATALOG });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  click(ui.variableButton);

  const mousedown = createEvent('mousedown', { bubbles: true });
  ui.picker.dispatchEvent(mousedown);
  assert.equal(mousedown.defaultPrevented, true);
  assert.equal(ui.picker.hidden, false);

  click(ui.pickerClose);
  assert.equal(ui.picker.hidden, true);
});

test('选择器打开时 Tab 在搜索框和「取消」之间循环', async () => {
  const { doc, modal } = setup({ loadVariables: async () => CATALOG });
  modal.open(FLOW);
  await flush();
  const ui = uiOf(doc);
  click(ui.variableButton);

  const tab = createEvent('keydown', { key: 'Tab', bubbles: true });
  ui.pickerClose.focus();
  ui.pickerClose.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(ui.shadow.activeElement, ui.pickerSearch);
});

test('等模型返回时「插入变量」也不能点；对比页上没有这个按钮', async () => {
  let resolveSend;
  const sender = createSender([() => new Promise((resolve) => { resolveSend = resolve; })]);
  const { doc, modal } = setup({ read: { ...READ_OK, value: ORIGINAL }, sendMessage: sender.sendMessage, useModel: true });
  modal.open(FLOW);
  await flush();
  let ui = uiOf(doc);

  click(ui.structureButton);
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.variableButton.disabled, true);

  resolveSend({ ok: true, text: STRUCTURED });
  await flush();
  await flush();
  ui = uiOf(doc);
  assert.equal(ui.compare.hidden, false);
  assert.equal(ui.footer.hidden, true);
  assert.equal(ui.variableButton.disabled, false);
  click(ui.variableButton);
  assert.equal(ui.picker.hidden, true, '对比页上打不开选择器');
});
