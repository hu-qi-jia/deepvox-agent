// 本地桥接（tools/lib/bridge.mjs）：多个 Chrome 账号的定位与路由。

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { WebSocket } = require('ws');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/** 假扩展：开着机器人 robotId 的配置页；state.answerLocate 为 false 时不应答定位。 */
function fakeExtension(port, robotId, tabId) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'chrome-extension://fake-extension' });
  const calls = [];
  const state = { answerLocate: true };
  ws.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === 'locate') {
      if (state.answerLocate) {
        const tabs = [{ tabId, robotId, url: `https://b.163.com/deepvox/agentbot?id=${robotId}`, focused: false, at: Date.now() }];
        ws.send(JSON.stringify({ type: 'located', id: message.id, tabs }));
      }
      return;
    }
    if (message.type !== 'call') return;
    calls.push(message);
    ws.send(JSON.stringify({ type: 'result', id: message.id, ok: true, robotId }));
  });
  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, calls, state, ready };
}

async function setup() {
  const port = await freePort();
  const { createBridge } = await import('../tools/lib/bridge.mjs');
  const bridge = createBridge({ port, locateTimeoutMs: 100, legacyRetryMs: 150 });
  const first = fakeExtension(port, '5356', 1);
  const second = fakeExtension(port, '8888', 2);
  await Promise.all([first.ready, second.ready]);
  return {
    bridge,
    first,
    second,
    close: async () => {
      first.ws.close();
      second.ws.close();
      await Promise.race([bridge.close(), new Promise((resolve) => setTimeout(resolve, 500))]);
    },
  };
}

test('按 robot 只发给对应账号的标签页，带上 tabId；找不到或没指定时拒绝', async (t) => {
  const { bridge, first, second, close } = await setup();
  t.after(close);

  const result = await bridge.call('status', { robot: '8888' });
  assert.equal(result.robotId, '8888');
  assert.equal(second.calls.length, 1);
  assert.equal(second.calls[0].tabId, 2);
  assert.equal(second.calls[0].params.robot, '8888');
  assert.equal(first.calls.length, 0);

  await assert.rejects(() => bridge.call('status', { robot: '9999' }), /没有打开机器人 9999 的配置页/);
  await assert.rejects(() => bridge.call('status', {}), /连着多个 Chrome 账号/);

  const located = await bridge.call('__connections');
  assert.deepEqual(
    located.tabs.map((tab) => tab.robotId).sort(),
    ['5356', '8888'],
  );
  assert.equal(located.unresponsive, 0);
});

test('一次没应答的扩展先跳过，过了冷却时间再问，答上就恢复', async (t) => {
  const { bridge, second, close } = await setup();
  t.after(close);
  second.state.answerLocate = false;

  const first = await bridge.call('__connections');
  assert.equal(first.unresponsive, 1);
  assert.deepEqual(
    first.tabs.map((tab) => tab.robotId),
    ['5356'],
  );
  await assert.rejects(() => bridge.call('status', { robot: '8888' }), /没有打开机器人 8888 的配置页/);

  second.state.answerLocate = true;
  const withinCooldown = await bridge.call('__connections');
  assert.equal(withinCooldown.unresponsive, 1, '冷却期内不再问它');

  await new Promise((resolve) => setTimeout(resolve, 200));
  const recovered = await bridge.call('__connections');
  assert.equal(recovered.unresponsive, 0);
  const result = await bridge.call('status', { robot: '8888' });
  assert.equal(result.robotId, '8888');
});
