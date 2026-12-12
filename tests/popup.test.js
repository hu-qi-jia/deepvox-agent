// 配置页的交互测试：用假 DOM 和假 chrome 跑 popup.js。
// 重点盯住下拉菜单：菜单挂到 body 下以后，点选项不能被当成「点外面」关掉。
// 以及分栏、连接状态条和机器人概览。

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
  add('SPAN', 'model-status-dot');
  add('SPAN', 'model-status-text');
  add('SPAN', 'mcp-state');
  add('SPAN', 'mcp-state-dot');
  add('SPAN', 'mcp-page');
  add('SPAN', 'mcp-page-dot');
  add('SPAN', 'save-status');

  const tabOverview = add('BUTTON', 'tab-overview');
  tabOverview.setAttribute('aria-controls', 'panel-overview');
  tabOverview.setAttribute('aria-selected', 'true');
  const tabSettings = add('BUTTON', 'tab-settings');
  tabSettings.setAttribute('aria-controls', 'panel-settings');
  tabSettings.setAttribute('aria-selected', 'false');
  add('SECTION', 'panel-overview');
  const panelSettings = add('SECTION', 'panel-settings');
  panelSettings.hidden = true;
  add('DIV', 'summary-strip');
  add('DIV', 'sum-scenes');
  add('DIV', 'sum-enabled');
  add('DIV', 'sum-incomplete');
  const note = add('P', 'overview-note');
  note.hidden = true;
  add('UL', 'scene-list');
  return doc;
}

// 后台怎么回话由测试改：默认只报「本地服务已连接」，没有配置页。
const runtime = {
  overviewCalls: 0,
  handler: (message) => (message.type === 'promptKit/overview' ? { ok: false, error: '没有打开的配置页' } : { connected: true }),
};
let poll = null;

function setup() {
  const doc = buildDocument();
  const area = createArea();

  globalThis.document = doc;
  globalThis.window = doc.defaultView;
  globalThis.chrome = {
    storage: { local: area },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === 'promptKit/overview') runtime.overviewCalls += 1;
        return runtime.handler(message);
      },
    },
  };
  globalThis.PromptConfig = require('../src/lib/config.js');
  globalThis.PromptMessages = require('../src/lib/messages.js');
  globalThis.PromptFields = require('../src/lib/fields.js');
  globalThis.PromptModelClient = require('../src/lib/model-client.js');

  // popup.js 初始化完会挂一个 2 秒轮询；测试里不真的定时，只把回调留下来手动触发。
  globalThis.setInterval = (fn) => {
    poll = fn;
    return 0;
  };

  require('../src/popup/popup.js');

  const ready = new Promise((resolve) => setTimeout(resolve, 0));
  return { doc, area, ready };
}

const { doc, area, ready } = setup();

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const flush = async () => {
  for (let i = 0; i < 6; i += 1) await tick();
};
const byId = (id) => doc.getElementById(id);

const CONNECTED_PAGE = { connected: true, page: { url: 'https://b.163.com/deepvox/agentbot?id=10312', robotId: '10312', scene: '全局配置' } };
// 固定成「今天 00:01 / 昨天 12:00 / 三天前 09:05」，时间文案不随跑测试的时刻变。
const at = (daysAgo, hours, minutes) => {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hours, minutes, 0, 0);
  return date.getTime();
};
const SCENES = [
  {
    sceneId: 's1',
    name: '故障报修问答',
    enabled: true,
    complete: true,
    reasons: [],
    rowVersion: 56,
    updated: at(0, 0, 1),
    flow: { count: 3986, max: 4000 },
    knowledge: { count: 19982, max: 20000 },
    empty: ['对话原则', '情绪安抚'],
  },
  {
    sceneId: 's2',
    name: '未完成的场景',
    enabled: true,
    complete: false,
    reasons: ['完成条件为空'],
    rowVersion: 3,
    updated: at(1, 12, 0),
    flow: { count: 620, max: 4000 },
    knowledge: { count: 0, max: 20000 },
    empty: ['场景知识'],
  },
  {
    sceneId: 's3',
    name: '停用的场景',
    enabled: false,
    complete: true,
    reasons: [],
    rowVersion: 1,
    updated: at(3, 9, 5),
    flow: { count: 10, max: 4000 },
    knowledge: { count: 20, max: 20000 },
    empty: [],
  },
];

test('下拉：点选项不会被当成点外面，选中后立刻保存', async () => {
  await ready;
  const button = byId('field-select-button');
  const menu = byId('field-select-menu');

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
  assert.match(byId('field-select-value').textContent, /场景知识/);
});

test('下拉：点菜单外面才关闭', async () => {
  await ready;
  const button = byId('field-select-button');
  const menu = byId('field-select-menu');
  const outside = byId('model-name');

  // 上一个用例选中后菜单还开着（多选），先让它关掉。
  doc.emit('mousedown', { type: 'mousedown', target: outside });
  button.dispatchEvent({ type: 'click' });
  assert.equal(menu.hidden, false);

  doc.emit('mousedown', { type: 'mousedown', target: outside });
  assert.equal(menu.hidden, true);
  assert.equal(doc.listenerCount('mousedown'), 0, '关闭后撤掉文档级监听');
});

test('连接状态分两行：本地服务和配置页，带状态点', async () => {
  await ready;
  // 测试里的后台只报「本地服务已连接」，没有页面。
  assert.equal(byId('mcp-state').textContent, '已连接');
  assert.equal(byId('mcp-state').className, 'status-value');
  assert.equal(byId('mcp-state-dot').className, 'dot is-ok');
  assert.equal(byId('mcp-page').textContent, '未连接');
  assert.equal(byId('mcp-page').className, 'status-value is-bad');
  assert.equal(byId('mcp-page-dot').className, 'dot is-bad');
  assert.equal(byId('overview-note').textContent, '打开机器人配置页后显示场景概况。');
  assert.equal(byId('summary-strip').hidden, true, '没有配置页时不显示指标');
  assert.equal(runtime.overviewCalls, 0, '没有配置页时不读概览');
});

test('已删除的开关不再出现在配置页里', async () => {
  await ready;
  for (const id of ['enabled', 'model-use', 'effort-select']) {
    assert.equal(byId(id), null, `${id} 应该已经删除`);
  }
});

test('分栏：点「设置」切换面板，方向键也能切', async () => {
  await ready;
  const tabOverview = byId('tab-overview');
  const tabSettings = byId('tab-settings');
  assert.equal(byId('panel-overview').hidden, false);
  assert.equal(byId('panel-settings').hidden, true);

  tabSettings.dispatchEvent({ type: 'click' });
  assert.equal(byId('panel-overview').hidden, true);
  assert.equal(byId('panel-settings').hidden, false);
  assert.equal(tabSettings.getAttribute('aria-selected'), 'true');
  assert.equal(tabOverview.getAttribute('aria-selected'), 'false');

  tabSettings.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(byId('panel-overview').hidden, false);
  assert.equal(byId('panel-settings').hidden, true);
  assert.equal(tabOverview.getAttribute('aria-selected'), 'true');
});

test('机器人概览：配置页连上时读一次，渲染指标和场景卡片', async () => {
  await ready;
  runtime.handler = (message) => (message.type === 'promptKit/overview' ? { ok: true, robotId: '10312', scenes: SCENES } : CONNECTED_PAGE);

  await poll();
  await flush();

  assert.equal(runtime.overviewCalls, 1);
  assert.equal(byId('overview-note').hidden, true);
  assert.equal(byId('summary-strip').hidden, false);
  assert.equal(byId('sum-scenes').textContent, '3');
  assert.equal(byId('sum-enabled').textContent, '2');
  assert.equal(byId('sum-incomplete').textContent, '1');

  const rows = byId('scene-list').children;
  assert.equal(rows.length, 3);
  const tops = rows.map((row) => row.children[0]);
  assert.deepEqual(tops.map((top) => top.children[1].textContent), ['故障报修问答', '未完成的场景', '停用的场景']);
  assert.deepEqual(tops.map((top) => top.children[0].className), ['dot is-ok', 'dot is-warn', 'dot']);

  // 卡片第一行：状态点、名称、「N 项未填」、时间；异常场景多一个标签。
  assert.deepEqual(tops[0].children.map((node) => node.className), ['dot is-ok', 'scene-name', 'scene-unfilled', 'scene-time']);
  assert.equal(tops[0].children[2].textContent, '2 项未填');
  assert.match(tops[0].children[3].textContent, /^今天 \d{2}:\d{2}$/);
  assert.deepEqual(tops[1].children.map((node) => node.className), ['dot is-warn', 'scene-name', 'scene-tag', 'scene-unfilled', 'scene-time']);
  assert.equal(tops[1].children[2].textContent, '未完成');
  assert.match(tops[1].children[4].textContent, /^昨天 \d{2}:\d{2}$/);
  assert.deepEqual(tops[2].children.map((node) => node.className), ['dot', 'scene-name', 'scene-tag is-off', 'scene-time']);
  assert.equal(tops[2].children[2].textContent, '已停用');
  assert.match(tops[2].children[3].textContent, /^\d{1,2}-\d{2} \d{2}:\d{2}$/);

  // 卡片下面两行：流程和知识的字数进度；用量 95% 以上变黄。
  const stats = rows[0].children.slice(1).map((stat) => ({
    text: stat.textContent,
    width: stat.children[1].children[0].style.width,
    near: stat.children[1].children[0].classList.contains('is-near'),
  }));
  assert.deepEqual(stats, [
    { text: '流程3986/4000', width: '99.7%', near: true },
    { text: '知识19982/20000', width: '99.9%', near: true },
  ]);
  assert.equal(rows[1].children[2].children[1].children[0].style.width, '0.0%');
  assert.equal(rows[1].children[2].children[1].children[0].classList.contains('is-near'), false);

  assert.match(rows[0].title, /配置完整/);
  assert.match(rows[0].title, /空字段：对话原则、情绪安抚/);
  assert.match(rows[0].title, /版本 56/);
  assert.match(rows[1].title, /未完成：完成条件为空/);
  assert.match(rows[2].title, /已停用/);
});

test('机器人概览：30 秒内不重读，换了机器人才重读', async () => {
  await ready;
  // 轮询一次（状态没变）、切回概览栏：都用缓存。
  await poll();
  await flush();
  byId('tab-settings').dispatchEvent({ type: 'click' });
  byId('tab-overview').dispatchEvent({ type: 'click' });
  await flush();
  assert.equal(runtime.overviewCalls, 1, '缓存没过期不重读');

  runtime.handler = (message) =>
    message.type === 'promptKit/overview'
      ? { ok: true, robotId: '10313', scenes: [{ ...SCENES[0], name: '别的机器人', error: 'HTTP 500' }] }
      : { connected: true, page: { url: 'https://b.163.com/deepvox/agentbot?id=10313', robotId: '10313', scene: '' } };
  await poll();
  await flush();
  assert.equal(runtime.overviewCalls, 2, '换了机器人要重读');
  assert.equal(byId('sum-scenes').textContent, '1');
  assert.equal(byId('sum-incomplete').textContent, '1', '读不到详情的场景也算待完善');
  const failedRow = byId('scene-list').children[0];
  assert.equal(failedRow.children[1].textContent, '读取失败');
  assert.match(failedRow.title, /读取失败：HTTP 500/);
});

test('机器人概览：读取失败时显示原因', async () => {
  await ready;
  runtime.handler = (message) =>
    message.type === 'promptKit/overview' ? { ok: false, error: '场景列表读取失败：HTTP 500' } : { ...CONNECTED_PAGE, page: { ...CONNECTED_PAGE.page, robotId: '10314' } };
  await poll();
  await flush();
  assert.equal(byId('overview-note').hidden, false);
  assert.equal(byId('overview-note').textContent, '读取失败：场景列表读取失败：HTTP 500');
  assert.equal(byId('summary-strip').hidden, true, '读取失败时不显示旧指标');
  assert.equal(byId('scene-list').children.length, 0);
});
