// 后台服务线程的单元测试。不碰浏览器：chrome、storage、fetch 都是假的。

const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/lib/config.js');
const client = require('../src/lib/model-client.js');
const messages = require('../src/lib/messages.js');
const { createModelService } = require('../src/background.js');

const MODEL = {
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'sk-secret-key-123456',
  model: 'deepseek-chat',
};

function createFakeArea() {
  const data = {};
  return {
    data,
    async get(key) {
      return Object.prototype.hasOwnProperty.call(data, key) ? { [key]: data[key] } : {};
    },
    async set(items) {
      Object.assign(data, items);
    },
    onChanged: { addListener() {}, removeListener() {} },
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function createEnv(options = {}) {
  const calls = [];
  const listeners = [];
  const chrome = {
    storage: { local: createFakeArea() },
    permissions: {
      contains: async () => (options.granted === undefined ? true : options.granted),
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };
  const fetchImpl = options.fetchImpl || (async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { choices: [{ message: { content: 'OK' } }] });
  });
  const service = createModelService({
    chrome,
    fetchImpl,
    config,
    client,
    messages,
    timeoutMs: options.timeoutMs,
  });
  return { chrome, calls, listeners, service };
}

async function saveModel(chrome, model) {
  await config.createConfigStore(chrome.storage.local).save({ model });
}

/** 走一遍真实的消息通道：发消息 → 监听器 → sendResponse。 */
function send(env, message) {
  return new Promise((resolve) => {
    const listener = env.listeners[0];
    const kept = listener(message, { id: 'test-extension' }, resolve);
    if (kept !== true) resolve(undefined);
  });
}

test('配置不完整时不发请求，并说明缺了什么', async () => {
  const env = createEnv();
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /模型未配置好/);
  assert.match(result.error, /缺少接口地址/);
  assert.equal(env.calls.length, 0);
});

test('没有主机权限时不发请求，并提示去配置页授权', async () => {
  const env = createEnv({ granted: false });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /api\.deepseek\.com/);
  assert.match(result.error, /保存并授权/);
  assert.equal(env.calls.length, 0);
});

test('配置完整且已授权：按 OpenAI 兼容格式发请求并返回文字', async () => {
  const env = createEnv();
  await saveModel(env.chrome, MODEL);
  const list = [{ role: 'user', content: '原文' }];
  const result = await env.service.chat(list);

  assert.deepEqual(result, { ok: true, text: 'OK' });
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(env.calls[0].init.method, 'POST');
  assert.equal(env.calls[0].init.headers.Authorization, 'Bearer sk-secret-key-123456');
  assert.ok(env.calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(env.calls[0].init.body).messages, list);
  assert.equal(JSON.parse(env.calls[0].init.body).reasoning_effort, 'none');
  assert.deepEqual(JSON.parse(env.calls[0].init.body).thinking, { type: 'disabled' });
});

test('读取配置时用存储里的值，而不是调用方传的', async () => {
  const env = createEnv();
  await saveModel(env.chrome, { ...MODEL, model: 'deepseek-reasoner' });
  await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(JSON.parse(env.calls[0].init.body).model, 'deepseek-reasoner');
});

test('401：给出能看懂的原因，错误里不含 API Key', async () => {
  const env = createEnv({
    fetchImpl: async () => jsonResponse(401, { error: { message: 'Invalid API key: sk-secret-key-123456' } }),
  });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);

  assert.equal(result.ok, false);
  assert.match(result.error, /API Key 无效或没有权限（HTTP 401）/);
  assert.ok(!result.error.includes('sk-secret-key-123456'), result.error);
});

test('500 与 429：各自的原因', async () => {
  const env500 = createEnv({ fetchImpl: async () => jsonResponse(500, 'oops') });
  await saveModel(env500.chrome, MODEL);
  assert.match((await env500.service.chat([{ role: 'user', content: 'x' }])).error, /模型服务出错（HTTP 500）/);

  const env429 = createEnv({ fetchImpl: async () => jsonResponse(429, '') });
  await saveModel(env429.chrome, MODEL);
  assert.match((await env429.service.chat([{ role: 'user', content: 'x' }])).error, /请求太频繁或额度不足/);
});

test('接口返回的不是 JSON：提示检查接口地址', async () => {
  const env = createEnv({ fetchImpl: async () => jsonResponse(200, '<html>登录页</html>') });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /不是 JSON/);
});

test('模型返回空内容：提示重试', async () => {
  const env = createEnv({ fetchImpl: async () => jsonResponse(200, { choices: [{ message: { content: '' } }] }) });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /没有返回内容/);
});

test('网络失败：提示检查接口地址和网络', async () => {
  const env = createEnv({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /网络请求失败/);
});

test('超时：中止请求并提示超时', async () => {
  const env = createEnv({
    timeoutMs: 5,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /超时/);
});

test('读响应体失败时按空响应体处理，不抛异常', async () => {
  const env = createEnv({
    fetchImpl: async () => ({ ok: false, status: 502, text: async () => { throw new Error('stream error'); } }),
  });
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /模型服务出错（HTTP 502）/);
});

test('权限查询抛异常时按未授权处理', async () => {
  const env = createEnv();
  env.chrome.permissions.contains = async () => { throw new Error('no permissions api'); };
  await saveModel(env.chrome, MODEL);
  const result = await env.service.chat([{ role: 'user', content: 'x' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /保存并授权/);
  assert.equal(env.calls.length, 0);
});

test('消息通道：ping 用固定的测试消息，忽略调用方传的 messages', async () => {
  const env = createEnv();
  await saveModel(env.chrome, MODEL);
  env.service.listen();

  const result = await send(env, { type: messages.MODEL_CHAT, purpose: 'ping', messages: [{ role: 'user', content: '不该用这条' }] });
  assert.deepEqual(result, { ok: true, text: 'OK' });
  assert.deepEqual(JSON.parse(env.calls[0].init.body).messages, client.pingMessages());
});

test('消息通道：带 messages 的请求原样发送', async () => {
  const env = createEnv();
  await saveModel(env.chrome, MODEL);
  env.service.listen();

  const list = [{ role: 'system', content: '规则' }, { role: 'user', content: '原文' }];
  const result = await send(env, { type: messages.MODEL_CHAT, messages: list });
  assert.deepEqual(result, { ok: true, text: 'OK' });
  assert.deepEqual(JSON.parse(env.calls[0].init.body).messages, list);
});

test('消息通道：失败时也通过 sendResponse 回可读的错误', async () => {
  const env = createEnv({ granted: false });
  await saveModel(env.chrome, MODEL);
  env.service.listen();

  const result = await send(env, { type: messages.MODEL_CHAT, purpose: 'ping' });
  assert.equal(result.ok, false);
  assert.match(result.error, /保存并授权/);
});

test('消息通道：别的消息类型不接管', async () => {
  const env = createEnv();
  env.service.listen();
  assert.equal(await send(env, { type: 'promptKit/unknown' }), undefined);
  assert.equal(await send(env, null), undefined);
  assert.equal(env.calls.length, 0);
});

test('后台不把 API Key 写进任何日志', async () => {
  const env = createEnv({
    fetchImpl: async () => jsonResponse(401, { error: { message: 'sk-secret-key-123456 is invalid' } }),
  });
  await saveModel(env.chrome, MODEL);

  const logged = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...args) => logged.push(args.map(String).join(' '));
  try {
    await env.service.chat([{ role: 'user', content: 'x' }]);
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(logged, []);
});
