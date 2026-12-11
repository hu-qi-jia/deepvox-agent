// 配置页的交互测试：用假 DOM 和假 chrome 跑 popup.js。
// 重点盯住下拉菜单：菜单挂到 body 下以后，点选项不能被当成「点外面」关掉。

const test = require('node:test');
const assert = require('node:assert/strict');

const { FakeNode, createFakeDoc } = require('./helpers/fake-dom.js');

function createArea(initial = {}) {
  const data = { ...initial };
  const listeners = new Set();
  return {
    data,
    async get(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? { [key]: data[key] } : {};
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: data[key], newValue: value };
        data[key] = value;
      }
      for (const listener of [...listeners]) listener(changes, 'local');
    },
    onChanged: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
    },
  };
}

function buildDocument() {
  const doc = createFakeDoc();
  doc.defaultView.innerHeight = 600;
  doc.defaultView.innerWidth = 340;
  const add = (tag, id, rect) => {
    const node = new FakeNode(doc, tag);
    node.setAttribute('id', id);
    if (rect) node.rect = rect;
    doc.body.appendChild(node);
    return node;
  };

  const select = add('DIV', 'field-select');
  const button = add('BUTTON', 'field-select-button', { width: 300, height: 30 });
  button.rect = { width: 300, height: 30, top: 60, bottom: 90, left: 20 };
  const value = add('SPAN', 'field-select-value');
  const menu = add('DIV', 'field-select-menu');
  menu.hidden = true;
  select.appendChild(button);
  select.appendChild(value);

  add('INPUT', 'model-base-url');
  add('INPUT', 'model-api-key');
  add('INPUT', 'model-name');
  add('BUTTON', 'model-save');
  add('BUTTON', 'model-test');
  add('BUTTON', 'model-clear');
  add('P', 'model-status');
  add('SPAN', 'mcp-state');
  add('SPAN', 'mcp-page');
  add('SPAN', 'save-status');
  return doc;
}

function setup() {
  const doc = buildDocument();
  const area = createArea();

  globalThis.document = doc;
  globalThis.window = doc.defaultView;
  globalThis.chrome = {
    storage: { local: area },
    runtime: { sendMessage: async () => ({ connected: true }) },
  };
  globalThis.PromptConfig = require('../src/lib/config.js');
  globalThis.PromptMessages = require('../src/lib/messages.js');
  globalThis.PromptFields = require('../src/lib/fields.js');
  globalThis.PromptModelClient = require('../src/lib/model-client.js');

  // popup.js 初始化完会挂一个 2 秒轮询；测试里不需要，换成空实现免得进程不退出。
  globalThis.setInterval = () => 0;

  require('../src/popup/popup.js');

  const ready = new Promise((resolve) => setTimeout(resolve, 0));
  return { doc, area, ready };
}

const { doc, area, ready } = setup();

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('下拉：点选项不会被当成点外面，选中后立刻保存', async () => {
  await ready;
  const button = doc.getElementById('field-select-button');
  const menu = doc.getElementById('field-select-menu');

  button.dispatchEvent({ type: 'click' });
  assert.equal(menu.hidden, false, '点按钮应该打开菜单');
  assert.equal(doc.listenerCount('mousedown'), 1, '打开后挂上文档级 mousedown');

  const option = menu.children.find((node) => node.textContent.includes('处理流程'));
  assert.ok(option, '菜单里应该有「处理流程」');

  // 真实浏览器里 mousedown 会在 click 之前冒泡到 document。
  doc.emit('mousedown', { type: 'mousedown', target: option });
  assert.equal(menu.hidden, false, '点菜单里的选项不应该被当成点外面');

  option.dispatchEvent({ type: 'click' });
  await tick();

  assert.ok(!area.data['promptKit.config'].fields.includes('promptConfig_processFlow'));
  assert.match(doc.getElementById('field-select-value').textContent, /场景知识/);
});

test('下拉：点菜单外面才关闭', async () => {
  await ready;
  const button = doc.getElementById('field-select-button');
  const menu = doc.getElementById('field-select-menu');
  const outside = doc.getElementById('model-name');

  // 上一个用例选中后菜单还开着（多选），先让它关掉。
  doc.emit('mousedown', { type: 'mousedown', target: outside });
  button.dispatchEvent({ type: 'click' });
  assert.equal(menu.hidden, false);

  doc.emit('mousedown', { type: 'mousedown', target: outside });
  assert.equal(menu.hidden, true);
  assert.equal(doc.listenerCount('mousedown'), 0, '关闭后撤掉文档级监听');
});

test('连接状态分两行：本地服务和配置页', async () => {
  await ready;
  // 测试里的后台只报「本地服务已连接」，没有页面。
  assert.equal(doc.getElementById('mcp-state').textContent, '已连接');
  assert.equal(doc.getElementById('mcp-page').textContent, '未连接');
});

test('已删除的开关不再出现在配置页里', async () => {
  await ready;
  for (const id of ['enabled', 'model-use', 'effort-select']) {
    assert.equal(doc.getElementById(id), null, `${id} 应该已经删除`);
  }
});
