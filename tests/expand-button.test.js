// 「展开」按钮挂载逻辑的单元测试。用一个最小假 DOM 顶替页面，只验证对齐逻辑：
// 该挂的挂上、不该挂的不挂、页面变化后能重新对齐。

const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.PromptFields = require('../src/lib/fields.js');
const {
  HOST_CLASS,
  EXPAND_EVENT,
  SYNC_DELAY_MS,
  createExpandButtons,
} = require('../src/content/expand-button.js');

const FLOW = 'promptConfig_processFlow';
const KNOWLEDGE = 'promptConfig_knowledge';

class FakeNode {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = tagName;
    this.parentNode = null;
    this.host = null; // 只有 shadow root 用
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.style = { cssText: '' };
    this.listeners = new Map();
    this.shadowRoot = null;
    this.rect = null;
  }

  /** 向上找：普通节点走 parentNode，shadow root 走 host。 */
  get parent() {
    return this.parentNode || this.host || null;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  get isConnected() {
    let node = this;
    while (node) {
      if (node === this.ownerDocument.body) return true;
      node = node.parent;
    }
    return false;
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const index = ref ? this.children.indexOf(ref) : -1;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) {
      this.children.splice(index, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(other) {
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parent;
    }
    return false;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    let node = this;
    while (node) {
      for (const fn of node.listeners.get(event.type) || []) fn(event);
      if (!event.bubbles) break;
      node = node.parent;
    }
    return true;
  }

  attachShadow() {
    const shadow = new FakeNode(this.ownerDocument, '#shadow-root');
    shadow.host = this;
    this.shadowRoot = shadow;
    return shadow;
  }

  matches(selector) {
    return this.className.split(/\s+/).includes(selector.replace(/^\./, ''));
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  getBoundingClientRect() {
    return this.rect || { width: 0, height: 0 };
  }
}

function createFakeDoc() {
  const doc = {};
  doc.body = new FakeNode(doc, 'BODY');
  doc.createElement = (tag) => new FakeNode(doc, tag.toUpperCase());
  doc.createElementNS = (_ns, tag) => new FakeNode(doc, tag);
  doc.createTextNode = (text) => {
    const node = new FakeNode(doc, '#text');
    node.textContent = text;
    return node;
  };
  doc.getElementById = (id) => {
    const stack = [doc.body];
    while (stack.length) {
      const node = stack.pop();
      if (node.getAttribute('id') === id) return node;
      stack.push(...node.children);
    }
    return null;
  };
  return doc;
}

/** 往假页面里加一个表单项，结构与真实页面一致。 */
function addField(doc, id, { kind = 'rich', visible = true, withLabel = true } = {}) {
  const item = new FakeNode(doc, 'DIV');
  item.className = 'ant-form-item';
  item.rect = visible ? { width: 750, height: 260 } : { width: 0, height: 0 };

  let labelCol = null;
  if (withLabel) {
    labelCol = new FakeNode(doc, 'DIV');
    labelCol.className = 'ant-form-item-label';
    labelCol.appendChild(new FakeNode(doc, 'LABEL'));
    item.appendChild(labelCol);
  }

  const content = new FakeNode(doc, 'DIV');
  content.className = 'ant-form-item-control-input-content';
  const control = new FakeNode(doc, kind === 'rich' ? 'DIV' : 'TEXTAREA');
  control.setAttribute('id', id);
  if (kind === 'rich') {
    const editor = new FakeNode(doc, 'DIV');
    editor.className = 'ql-editor';
    control.appendChild(editor);
  }
  content.appendChild(control);
  item.appendChild(content);
  doc.body.appendChild(item);
  return { item, labelCol, content, control };
}

function setup({ knowledgeVisible = true } = {}) {
  const doc = createFakeDoc();
  const flow = addField(doc, FLOW, { kind: 'rich' });
  const knowledge = addField(doc, KNOWLEDGE, { kind: 'textarea', visible: knowledgeVisible });
  const buttons = createExpandButtons(doc);
  buttons.setConfig({ enabled: true, fields: [FLOW, KNOWLEDGE] });
  return { doc, flow, knowledge, buttons };
}

function hostsIn(node) {
  const out = [];
  const walk = (current) => {
    for (const child of current.children) {
      if (child.className === HOST_CLASS) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/** shadow root 里是 [style, button]。 */
const buttonOf = (host) => host.shadowRoot.children[1];

test('两个字段的标签行末尾各挂一个按钮', () => {
  const { flow, knowledge } = setup();
  assert.equal(flow.labelCol.children.length, 2);
  assert.equal(flow.labelCol.children[1].className, HOST_CLASS);
  assert.equal(flow.labelCol.children[1].getAttribute('data-prompt-kit-field'), FLOW);
  assert.equal(knowledge.labelCol.children[1].getAttribute('data-prompt-kit-field'), KNOWLEDGE);
});

test('按钮在 Shadow DOM 里，文字是「展开」', () => {
  const { flow } = setup();
  const host = flow.labelCol.children[1];
  assert.ok(host.shadowRoot);
  const button = buttonOf(host);
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.children[1].textContent, '展开');
});

test('面板没展开的字段不挂按钮，展开后挂上', () => {
  const { knowledge, buttons } = setup({ knowledgeVisible: false });
  assert.equal(hostsIn(knowledge.item).length, 0);

  knowledge.item.rect = { width: 750, height: 260 };
  buttons.sync();
  assert.equal(hostsIn(knowledge.item).length, 1);
});

test('面板折叠后按钮移除', () => {
  const { knowledge, buttons } = setup();
  assert.equal(hostsIn(knowledge.item).length, 1);

  knowledge.item.rect = { width: 0, height: 0 };
  buttons.sync();
  assert.equal(hostsIn(knowledge.item).length, 0);
});

test('白名单增删字段，按钮跟着增删', () => {
  const { doc, buttons } = setup();

  buttons.setConfig({ enabled: true, fields: [FLOW] });
  assert.deepEqual(hostsIn(doc.body).map((h) => h.getAttribute('data-prompt-kit-field')), [FLOW]);

  buttons.setConfig({ enabled: true, fields: [FLOW, KNOWLEDGE] });
  assert.equal(hostsIn(doc.body).length, 2);
});

test('关闭功能后所有按钮移除，重新打开后恢复', () => {
  const { doc, buttons } = setup();

  buttons.setConfig({ enabled: false, fields: [FLOW, KNOWLEDGE] });
  assert.equal(hostsIn(doc.body).length, 0);

  buttons.setConfig({ enabled: true, fields: [FLOW, KNOWLEDGE] });
  assert.equal(hostsIn(doc.body).length, 2);
});

test('页面把宿主节点移除后，重新挂上且只有一个', () => {
  const { flow, buttons } = setup();
  flow.labelCol.children[1].remove();
  buttons.sync();
  assert.equal(hostsIn(flow.item).length, 1);
});

test('表单整体重建后，按钮挂到新的标签行，没有残留', () => {
  const { doc, flow, buttons } = setup();
  flow.item.remove();
  const rebuilt = addField(doc, FLOW, { kind: 'rich' });
  buttons.sync();
  assert.equal(hostsIn(rebuilt.item).length, 1);
  assert.equal(hostsIn(doc.body).length, 2);
});

test('字段在页面上消失后，按钮移除', () => {
  const { doc, knowledge, buttons } = setup();
  knowledge.item.remove();
  buttons.sync();
  assert.equal(hostsIn(doc.body).length, 1);
  assert.equal(hostsIn(doc.body)[0].getAttribute('data-prompt-kit-field'), FLOW);
});

test('没有标签行的字段：按钮挂到控件区最前面', () => {
  const doc = createFakeDoc();
  const field = addField(doc, 'some_field', { kind: 'textarea', withLabel: false });
  const buttons = createExpandButtons(doc);
  buttons.setConfig({ enabled: true, fields: ['some_field'] });

  assert.equal(field.content.children[0].className, HOST_CLASS);
  assert.equal(field.content.children[1], field.control);
});

test('重复对齐不会产生重复按钮', () => {
  const { doc, buttons } = setup();
  buttons.sync();
  buttons.sync();
  buttons.sync();
  assert.equal(hostsIn(doc.body).length, 2);
});

test('点击按钮发出 prompt-kit:expand，带字段 id，并冒泡到 body', () => {
  const { doc, flow } = setup();
  const events = [];
  doc.body.addEventListener(EXPAND_EVENT, (event) => events.push(event));

  buttonOf(flow.labelCol.children[1]).listeners.get('click')[0]({});

  assert.equal(events.length, 1);
  assert.equal(events[0].detail.id, FLOW);
  assert.equal(events[0].bubbles, true);
  assert.equal(events[0].composed, true);
});

test('start：监听页面变化，防抖后对齐；destroy：断开监听并清空按钮', () => {
  const doc = createFakeDoc();
  const flow = addField(doc, FLOW);

  let observerCallback = null;
  let observeArgs = null;
  let disconnected = false;
  class FakeObserver {
    constructor(callback) {
      observerCallback = callback;
    }
    observe(target, options) {
      observeArgs = { target, options };
    }
    disconnect() {
      disconnected = true;
    }
  }

  let scheduled = null;
  let scheduleCount = 0;
  const env = {
    MutationObserver: FakeObserver,
    setTimeout: (fn, ms) => {
      scheduleCount += 1;
      scheduled = { fn, ms };
      return scheduleCount;
    },
    clearTimeout: () => {
      scheduled = null;
    },
  };

  const buttons = createExpandButtons(doc, env);
  buttons.setConfig({ enabled: true, fields: [FLOW] });
  buttons.start();

  assert.equal(observeArgs.target, doc.body);
  assert.deepEqual(observeArgs.options, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden'],
  });

  // 页面把按钮移除了，然后页面发生变化
  flow.labelCol.children[1].remove();
  observerCallback([]);
  assert.equal(hostsIn(flow.item).length, 0, '防抖到期前不应该同步');
  assert.equal(scheduled.ms, SYNC_DELAY_MS);

  scheduled.fn();
  assert.equal(hostsIn(flow.item).length, 1);

  // 连续多次变化只安排一次对齐
  const before = scheduleCount;
  observerCallback([]);
  observerCallback([]);
  observerCallback([]);
  assert.equal(scheduleCount, before + 1);

  buttons.destroy();
  assert.equal(disconnected, true);
  assert.equal(hostsIn(doc.body).length, 0);
});

test('destroy：尚未到期的对齐被取消', () => {
  const doc = createFakeDoc();
  const flow = addField(doc, FLOW);

  let observerCallback = null;
  class FakeObserver {
    constructor(callback) {
      observerCallback = callback;
    }
    observe() {}
    disconnect() {}
  }
  let scheduled = null;
  const env = {
    MutationObserver: FakeObserver,
    setTimeout: (fn) => {
      scheduled = fn;
      return 1;
    },
    clearTimeout: () => {
      scheduled = null;
    },
  };

  const buttons = createExpandButtons(doc, env);
  buttons.setConfig({ enabled: true, fields: [FLOW] });
  buttons.start();

  flow.labelCol.children[1].remove();
  observerCallback([]);
  assert.ok(scheduled);

  buttons.destroy();
  assert.equal(scheduled, null);
  assert.equal(hostsIn(doc.body).length, 0);
});
