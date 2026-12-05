// 字段读写客户端的单元测试。用假 window 顶替页面，验证请求、应答配对和超时。

const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.PromptMessages = require('../src/lib/messages.js');
const { createFieldIo, TIMEOUT_MS } = require('../src/content/field-io.js');

function createFakeWindow() {
  const listeners = [];
  const sent = [];
  const win = {
    sent,
    addEventListener(type, fn) {
      if (type === 'message') listeners.push(fn);
    },
    postMessage(data) {
      sent.push(data);
      const cloned = JSON.parse(JSON.stringify(data));
      for (const fn of [...listeners]) fn({ source: win, data: cloned });
    },
    /** 模拟桥接回消息；source 省略时表示来自同一个窗口。 */
    reply(data, source) {
      for (const fn of [...listeners]) fn({ source: source || win, data });
    },
  };
  return win;
}

test('read：发出的请求带来源、动作和字段 id，收到对应响应后原样返回结果', async () => {
  const win = createFakeWindow();
  const io = createFieldIo(win);

  const promise = io.read('promptConfig_knowledge');
  assert.equal(win.sent.length, 1);
  const request = win.sent[0];
  assert.equal(request.source, 'prompt-kit:isolated');
  assert.equal(request.action, 'read');
  assert.equal(request.id, 'promptConfig_knowledge');
  assert.match(request.requestId, /^pk-\d+-\d+$/);

  win.reply({
    source: 'prompt-kit:main',
    requestId: request.requestId,
    ok: true,
    id: 'promptConfig_knowledge',
    kind: 'textarea',
    value: '内容',
    vars: [],
    counter: 2,
    max: 20000,
  });

  assert.deepEqual(await promise, {
    ok: true,
    id: 'promptConfig_knowledge',
    kind: 'textarea',
    value: '内容',
    vars: [],
    counter: 2,
    max: 20000,
  });
});

test('write：请求里带新值', async () => {
  const win = createFakeWindow();
  const io = createFieldIo(win);

  const promise = io.write('promptConfig_processFlow', '新内容');
  const request = win.sent[0];
  assert.equal(request.action, 'write');
  assert.equal(request.id, 'promptConfig_processFlow');
  assert.equal(request.value, '新内容');

  win.reply({ source: 'prompt-kit:main', requestId: request.requestId, ok: true, counter: 3 });
  assert.deepEqual(await promise, { ok: true, counter: 3 });
});

test('并发请求按 requestId 各自配对', async () => {
  const win = createFakeWindow();
  const io = createFieldIo(win);

  const first = io.read('a');
  const second = io.read('b');
  assert.notEqual(win.sent[0].requestId, win.sent[1].requestId);

  win.reply({ source: 'prompt-kit:main', requestId: win.sent[1].requestId, ok: true, value: 'B' });
  win.reply({ source: 'prompt-kit:main', requestId: win.sent[0].requestId, ok: true, value: 'A' });

  assert.equal((await first).value, 'A');
  assert.equal((await second).value, 'B');
});

test('requestId 不匹配或来源不对的响应被忽略', async () => {
  const win = createFakeWindow();
  const io = createFieldIo(win);

  let settled = false;
  const promise = io.read('a').then((result) => {
    settled = true;
    return result;
  });

  win.reply({ source: 'prompt-kit:main', requestId: 'pk-other', ok: true, value: '错' });
  win.reply({ source: 'prompt-kit:isolated', requestId: win.sent[0].requestId, ok: true, value: '错' });
  win.reply({ source: 'prompt-kit:main', requestId: win.sent[0].requestId, ok: true, value: '错' }, {});
  await Promise.resolve();
  assert.equal(settled, false);

  win.reply({ source: 'prompt-kit:main', requestId: win.sent[0].requestId, ok: true, value: '对' });
  assert.equal((await promise).value, '对');
});

test('桥接无响应时超时返回可读的错误', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = createFakeWindow();
  const io = createFieldIo(win);

  const promise = io.read('a');
  t.mock.timers.tick(TIMEOUT_MS);

  assert.deepEqual(await promise, { ok: false, error: '页面桥接没有响应，请刷新页面后重试' });
});

test('超时后再收到迟到的响应不会重复兑现', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = createFakeWindow();
  const io = createFieldIo(win);

  const promise = io.read('a');
  const requestId = win.sent[0].requestId;
  t.mock.timers.tick(TIMEOUT_MS);
  assert.equal((await promise).ok, false);

  assert.doesNotThrow(() => {
    win.reply({ source: 'prompt-kit:main', requestId, ok: true, value: '迟到' });
  });
});
