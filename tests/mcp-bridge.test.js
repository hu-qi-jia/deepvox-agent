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
  return {
    runtime: {
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
    },
    alarms: {
      create: () => {},
      onAlarm: { addListener: () => {} },
    },
    __connect: connectListeners,
    __message: messageListeners,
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

test('配置页查连接状态：同步返回快照', () => {
  const { chrome, ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  chrome.__connect[0](fakePort(9));

  let answered = null;
  const handled = chrome.__message[0]({ type: messages.MCP_STATUS }, {}, (value) => {
    answered = value;
  });
  assert.equal(handled, false);
  assert.equal(answered.connected, true);
  assert.equal(answered.tabs, 1);
});

test('服务端的 ping 会回 pong', () => {
  const { ws } = setup();
  ws.open();
  ws.receive({ type: 'ready' });
  assert.ok(ws.sent.some((item) => item.type === 'hello'));
  ws.receive({ type: 'ping' });
  assert.ok(ws.sent.some((item) => item.type === 'pong'));
});
