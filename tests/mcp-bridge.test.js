// 后台 MCP 桥：连上本地服务、把调用转给内容脚本、把结果送回去。

const test = require('node:test');
const assert = require('node:assert/strict');

const messages = require('../src/lib/messages.js');
const { createMcpBridge } = require('../src/lib/mcp-bridge.js');

const tick = () => new Promise((resolve) => setImmediate(resolve));

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeWebSocket.last = this;
  }

  send(text) {
    this.sent.push(JSON.parse(text));
  }

  close() {
    this.readyState = 3;
    if (this.onclose) this.onclose();
  }

  open() {
    this.readyState = 1;
    if (this.onopen) this.onopen();
  }

  receive(payload) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(payload) });
  }
}

function fakeChrome() {
  const connectListeners = [];
  const messageListeners = [];
  const reloaded = [];
  return {
    runtime: {
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    tabs: { reload: (tabId) => reloaded.push(tabId) },
    __connect: connectListeners,
    __message: messageListeners,
    __reloaded: reloaded,
  };
}

function fakePort(tabId) {
  const listeners = [];
  const sent = [];
  return {
    sender: { tab: { id: tabId, url: 'https://b.163.com/deepvox/agentbot?id=10303' } },
    onMessage: { addListener: (fn) => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage: (message) => sent.push(message),
    __listeners: listeners,
    __sent: sent,
  };
}

function setup() {
  const chrome = fakeChrome();
  const bridge = createMcpBridge({
    chrome,
    messages,
    WebSocketImpl: FakeWebSocket,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (timer.unref) timer.unref();
      return timer;
    },
    clearTimer: (timer) => clearTimeout(timer),
  });
  bridge.start();
  return { chrome, bridge, ws: FakeWebSocket.last };
}

test('连上本地服务后标记为已连接，断开后变回未连接', async () => {
  const { bridge, ws } = setup();
  assert.equal(bridge.snapshot().connected, false);

  ws.open();
  ws.receive({ type: 'ready' });
  assert.equal(bridge.snapshot().connected, true);

  ws.close();
  assert.equal(bridge.snapshot().connected, false);
});

test('服务端调用被转给内容脚本，结果原样送回', async () => {
  const { chrome, bridge, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });

  const port = fakePort(7);
  chrome.__connect[0](port);

  ws.receive({ type: 'call', id: 'm1', method: 'status', params: {} });
  await tick();
  assert.equal(port.__sent.length, 1);
  assert.equal(port.__sent[0].method, 'status');
  assert.equal(port.__sent[0].type, 'call');

  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, robotId: '10303', sceneName: '门店信息查询' });
  await tick();

  const reply = ws.sent.find((item) => item.type === 'result' && item.id === 'm1');
  assert.ok(reply, '没有把结果送回服务端');
  assert.equal(reply.ok, true);
  assert.equal(reply.sceneName, '门店信息查询');
  assert.equal(bridge.snapshot().tabs, 1);
});

test('内容脚本报错时，错误原样送回', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(8);
  chrome.__connect[0](port);

  ws.receive({ type: 'call', id: 'm2', method: 'read_all', params: {} });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: false, error: '页面没有响应' });
  await tick();

  const reply = ws.sent.find((item) => item.id === 'm2');
  assert.equal(reply.ok, false);
  assert.equal(reply.error, '页面没有响应');
});

test('没有打开的配置页时，直接返回可读错误', async () => {
  const { bridge, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });

  const result = await bridge.route('status', {});
  assert.equal(result.ok, false);
  assert.match(result.error, /没有打开的配置页/);
});

test('配置页查连接状态：后台状态 + 页面当前所在位置', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(9);
  chrome.__connect[0](port);

  let answered = null;
  const handled = chrome.__message[0]({ type: messages.MCP_STATUS }, {}, (value) => {
    answered = value;
  });
  assert.equal(handled, true, '要等页面回话，异步回包');
  await tick();
  assert.equal(port.__sent.length, 1);
  assert.equal(port.__sent[0].method, 'status');
  assert.equal(port.__sent[0].params.light, true);
  port.__listeners[0]({
    type: 'result',
    id: port.__sent[0].id,
    ok: true,
    robotId: '10312',
    robotName: '九阳售后客服',
    sceneName: '其他问题',
    page: { url: 'https://b.163.com/deepvox/agentbot?id=10312', title: 'AgentBot' },
  });
  await tick();

  assert.equal(answered.connected, true);
  assert.equal(answered.tabs, 1);
  assert.deepEqual(answered.page, { url: 'https://b.163.com/deepvox/agentbot?id=10312', robotId: '10312', robotName: '九阳售后客服', scene: '其他问题' });
});

test('配置页查连接状态：页面跳到了机器人列表页时，如实报告它不在配置页', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(10);
  chrome.__connect[0](port);

  let answered = null;
  chrome.__message[0]({ type: messages.MCP_STATUS }, {}, (value) => {
    answered = value;
  });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, robotId: '', sceneName: '', page: { url: 'https://b.163.com/deepvox/robotsList' } });
  await tick();

  assert.equal(answered.connected, true, '本地服务那一段还是通的');
  assert.deepEqual(answered.page, { url: 'https://b.163.com/deepvox/robotsList', robotId: '', robotName: '', scene: '' });
});

test('配置页查连接状态：没有页面或页面不回话时，page 为空', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });

  let answered = null;
  chrome.__message[0]({ type: messages.MCP_STATUS }, {}, (value) => {
    answered = value;
  });
  await tick();
  assert.equal(answered.connected, true);
  assert.equal(answered.tabs, 0);
  assert.equal(answered.page, null);

  const port = fakePort(11);
  chrome.__connect[0](port);
  chrome.__message[0]({ type: messages.MCP_STATUS }, {}, (value) => {
    answered = value;
  });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: false, error: '页面没有响应' });
  await tick();
  assert.equal(answered.page, null);
});

test('服务端的 ping 会回 pong', () => {
  const { ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  assert.ok(ws.sent.some((item) => item.type === 'hello'));
  ws.receive({ type: 'ping' });
  assert.ok(ws.sent.some((item) => item.type === 'pong'));
});

test('内容脚本要求刷新时：结果先送回服务端，再刷新页面，并记下要重新选中的卡片', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });

  const port = fakePort(11);
  chrome.__connect[0](port);

  ws.receive({ type: 'call', id: 'm9', method: 'reload_page', params: { target: 'scene', sceneName: '机型推荐' } });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, reload: true, restore: { target: 'scene', sceneName: '机型推荐' } });
  await tick();

  const reply = ws.sent.find((item) => item.id === 'm9');
  assert.equal(reply.ok, true);
  assert.equal(reply.reloaded, true);
  assert.equal(reply.reload, undefined, 'reload / restore 是给后台看的，不往服务端送');
  assert.deepEqual(chrome.__reloaded, [11]);

  // 刷新后页面重新连上来：hello 时收到一次要重新选中的卡片。
  const next = fakePort(11);
  chrome.__connect[0](next);
  next.__listeners[0]({ type: 'hello', focused: true });
  assert.deepEqual(next.__sent.find((item) => item.type === 'restore'), { type: 'restore', target: 'scene', sceneName: '机型推荐' });
  next.__listeners[0]({ type: 'hello', focused: false });
  assert.equal(next.__sent.filter((item) => item.type === 'restore').length, 1, '只发一次');
});

test('普通的调用结果不会触发刷新', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(12);
  chrome.__connect[0](port);

  ws.receive({ type: 'call', id: 'm10', method: 'write_scene', params: {} });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, written: true });
  await tick();

  assert.deepEqual(chrome.__reloaded, []);
  assert.equal(ws.sent.find((item) => item.id === 'm10').reloaded, undefined);
});

test('没有 tabs.reload 可用时不刷新，结果里如实报告', async () => {
  const { chrome, ws } = setup();
  delete chrome.tabs;
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(13);
  chrome.__connect[0](port);

  ws.receive({ type: 'call', id: 'm11', method: 'reload_page', params: {} });
  await tick();
  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, reload: true });
  await tick();

  assert.equal(ws.sent.find((item) => item.id === 'm11').reloaded, false);
});

test('弹窗查机器人概览：转给页面读，原样回给弹窗', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const port = fakePort(20);
  chrome.__connect[0](port);

  let answered = null;
  const handled = chrome.__message[0]({ type: messages.OVERVIEW }, {}, (value) => {
    answered = value;
  });
  assert.equal(handled, true, '要等页面回话，异步回包');
  await tick();
  assert.equal(port.__sent.length, 1);
  assert.equal(port.__sent[0].method, 'overview');

  port.__listeners[0]({ type: 'result', id: port.__sent[0].id, ok: true, robotId: '10312', scenes: [{ name: '其他问题' }] });
  await tick();
  assert.equal(answered.ok, true);
  assert.equal(answered.robotId, '10312');
  assert.equal(answered.scenes[0].name, '其他问题');
});

test('弹窗查机器人概览：没有配置页时返回可读错误', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });

  let answered = null;
  chrome.__message[0]({ type: messages.OVERVIEW }, {}, (value) => {
    answered = value;
  });
  await tick();
  assert.equal(answered.ok, false);
  assert.match(answered.error, /没有打开的配置页/);
});

test('服务端定位：逐个标签页现问机器人，回 located', async () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const first = fakePort(21);
  const second = fakePort(22);
  chrome.__connect[0](first);
  chrome.__connect[0](second);

  ws.receive({ type: 'locate', id: 'l1' });
  await tick();
  for (const [port, robotId] of [
    [first, '5356'],
    [second, '8888'],
  ]) {
    const ask = port.__sent.find((item) => item.type === 'call' && item.method === 'status');
    assert.ok(ask, '每个标签页都要问一次');
    assert.equal(ask.params.light, true);
    port.__listeners[0]({ type: 'result', id: ask.id, ok: true, robotId });
  }
  await tick();

  const reply = ws.sent.find((item) => item.type === 'located');
  assert.equal(reply.id, 'l1');
  assert.deepEqual(
    reply.tabs.map((tab) => [tab.tabId, tab.robotId]),
    [
      [21, '5356'],
      [22, '8888'],
    ],
  );
});

test('服务端指定 tabId 时只发给那个标签页；标签页断了给可读错误', async () => {
  const { chrome, bridge, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  const first = fakePort(31);
  const second = fakePort(32);
  chrome.__connect[0](first);
  chrome.__connect[0](second);

  ws.receive({ type: 'call', id: 'm20', method: 'read_scene', params: { robot: '8888' }, tabId: 32 });
  await tick();
  assert.equal(first.__sent.length, 0, '不能发给别的标签页');
  assert.equal(second.__sent.length, 1);
  second.__listeners[0]({ type: 'result', id: second.__sent[0].id, ok: true, robotId: '8888' });
  await tick();
  assert.equal(ws.sent.find((item) => item.id === 'm20').robotId, '8888');

  const missing = await bridge.route('status', {}, 99);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /目标页面连接已断开/);
});
