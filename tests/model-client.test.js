// 模型接口纯函数的单元测试。不发请求：只检查拼出来的请求、解析响应、把错误翻译成中文。

const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../src/lib/model-client.js');

const MODEL = {
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'sk-secret-key-123456',
  model: 'deepseek-chat',
};

test('请求地址：接口地址后面补 /chat/completions，尾部斜杠不影响', () => {
  assert.equal(client.chatEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.equal(client.chatEndpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(client.chatEndpoint(' https://api.deepseek.com// '), 'https://api.deepseek.com/chat/completions');
});

test('请求地址：已经写到 /chat/completions 的不再追加', () => {
  assert.equal(
    client.chatEndpoint('https://api.deepseek.com/v1/chat/completions'),
    'https://api.deepseek.com/v1/chat/completions',
  );
});

test('请求地址：空值返回空串', () => {
  assert.equal(client.chatEndpoint(''), '');
  assert.equal(client.chatEndpoint(undefined), '');
});

test('主机权限模式与主机名', () => {
  assert.equal(client.originPattern('https://api.deepseek.com/v1'), 'https://api.deepseek.com/*');
  assert.equal(client.originPattern('http://localhost:11434/v1'), 'http://localhost:11434/*');
  assert.equal(client.hostOf('https://api.deepseek.com/v1'), 'api.deepseek.com');
  assert.equal(client.originPattern('not a url'), '');
  assert.equal(client.hostOf('not a url'), '');
});

test('配置校验：三项齐全时没有问题', () => {
  assert.deepEqual(client.validateModel(MODEL), []);
});

test('配置校验：逐项报出缺了什么', () => {
  assert.deepEqual(client.validateModel({ baseUrl: '', apiKey: '', model: '' }), [
    '缺少接口地址',
    '缺少 API Key',
    '缺少模型名',
  ]);
  assert.deepEqual(client.validateModel({ baseUrl: 'ftp://x', apiKey: 'k', model: 'm' }), [
    '接口地址不是 http(s) 链接',
  ]);
  assert.deepEqual(client.validateModel(undefined), ['缺少接口地址', '缺少 API Key', '缺少模型名']);
});

test('配置校验：只有空白的项算缺', () => {
  assert.deepEqual(client.validateModel({ baseUrl: '  ', apiKey: '\t', model: ' ' }), [
    '缺少接口地址',
    '缺少 API Key',
    '缺少模型名',
  ]);
});

test('拼请求：地址、方法、请求头、消息体', () => {
  const messages = [
    { role: 'system', content: '规则' },
    { role: 'user', content: '原文' },
  ];
  const { url, init } = client.buildChatRequest(MODEL, messages);

  assert.equal(url, 'https://api.deepseek.com/chat/completions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Authorization, 'Bearer sk-secret-key-123456');
  assert.deepEqual(JSON.parse(init.body), {
    model: 'deepseek-chat',
    messages,
    stream: false,
    temperature: 0,
    reasoning_effort: 'low',
  });
});

test('思考强度：默认最低档，medium / high 直接发 reasoning_effort', () => {
  const body = (effort) => JSON.parse(client.buildChatRequest({ ...MODEL, effort }, [{ role: 'user', content: 'x' }]).init.body);
  assert.equal(body('low').reasoning_effort, 'low');
  assert.equal(body('medium').reasoning_effort, 'medium');
  assert.equal(body('high').reasoning_effort, 'high');
  assert.equal(body(undefined).reasoning_effort, 'low');
  assert.equal(body('ultra').reasoning_effort, 'low');
});

test('思考强度关闭：按 DeepSeek 的写法关掉思考', () => {
  const parsed = JSON.parse(client.buildChatRequest({ ...MODEL, effort: 'off' }, [{ role: 'user', content: 'x' }]).init.body);
  assert.deepEqual(parsed.thinking, { type: 'disabled' });
  assert.equal(parsed.reasoning_effort, 'none');
});

test('拼请求：API Key 两端的空白去掉', () => {
  const { init } = client.buildChatRequest({ ...MODEL, apiKey: '  sk-secret-key-123456  ' }, [{ role: 'user', content: 'x' }]);
  assert.equal(init.headers.Authorization, 'Bearer sk-secret-key-123456');
});

test('拼请求：配置不全或没有消息时抛错，错误里不含 API Key', () => {
  assert.throws(() => client.buildChatRequest({ ...MODEL, apiKey: '' }, [{ role: 'user', content: 'x' }]), /缺少 API Key/);
  assert.throws(() => client.buildChatRequest(MODEL, []), /没有可发送的消息/);
  assert.throws(() => client.buildChatRequest(MODEL, undefined), /没有可发送的消息/);
  try {
    client.buildChatRequest({ baseUrl: '', apiKey: '', model: '' }, []);
  } catch (error) {
    assert.ok(!error.message.includes('sk-'));
  }
});

test('测试连接的消息只有一条，内容要求只回 OK', () => {
  const list = client.pingMessages();
  assert.equal(list.length, 1);
  assert.equal(list[0].role, 'user');
  assert.match(list[0].content, /OK/);
});

test('读响应：取出第一条回复的文字', () => {
  const result = client.parseChatResponse({
    choices: [{ message: { role: 'assistant', content: '### 块\n进入条件：' } }],
  });
  assert.deepEqual(result, { ok: true, text: '### 块\n进入条件：' });
});

test('读响应：没有 choices、没有内容、空白内容都算失败', () => {
  for (const json of [null, {}, { choices: [] }, { choices: [{}] }, { choices: [{ message: {} }] }, { choices: [{ message: { content: '  \n' } }] }]) {
    const result = client.parseChatResponse(json);
    assert.equal(result.ok, false);
    assert.match(result.error, /没有返回内容/);
  }
});

test('HTTP 错误：按状态码给出能看懂的原因，并带上服务商的说明', () => {
  assert.match(client.describeHttpError(401, ''), /^API Key 无效或没有权限（HTTP 401）$/);
  assert.match(client.describeHttpError(403, ''), /^API Key 无效或没有权限（HTTP 403）$/);
  assert.match(client.describeHttpError(404, ''), /^接口地址不存在（HTTP 404）$/);
  assert.match(client.describeHttpError(429, ''), /^请求太频繁或额度不足（HTTP 429）$/);
  assert.match(client.describeHttpError(500, ''), /^模型服务出错（HTTP 500）$/);
  assert.match(client.describeHttpError(503, ''), /^模型服务出错（HTTP 503）$/);
  assert.match(client.describeHttpError(418, ''), /^请求被拒绝（HTTP 418）$/);

  const withDetail = client.describeHttpError(401, JSON.stringify({ error: { message: 'Authentication Fails' } }));
  assert.equal(withDetail, 'API Key 无效或没有权限（HTTP 401）：Authentication Fails');
});

test('HTTP 错误：响应体不是 JSON 时不附说明', () => {
  assert.equal(client.describeHttpError(502, '<html>Bad Gateway</html>'), '模型服务出错（HTTP 502）');
});

test('HTTP 错误：说明过长时截断', () => {
  const detail = client.describeHttpError(400, JSON.stringify({ error: { message: 'x'.repeat(500) } }));
  assert.ok(detail.length < 260, `说明太长：${detail.length}`);
});

test('请求异常：超时与网络失败各有说法', () => {
  const abort = new Error('The operation was aborted');
  abort.name = 'AbortError';
  assert.match(client.describeFailure(abort), /超时/);
  assert.match(client.describeFailure(new TypeError('Failed to fetch')), /网络请求失败/);
  assert.match(client.describeFailure(new TypeError('Load failed')), /网络请求失败/);
  assert.match(client.describeFailure(new Error('boom')), /请求失败：boom/);
  assert.match(client.describeFailure(null), /请求失败：未知错误/);
});

test('抹密钥：按原文替换，也去掉 sk- 开头的串', () => {
  assert.equal(client.redact('key=sk-secret-key-123456', 'sk-secret-key-123456'), 'key=***');
  assert.equal(client.redact('Invalid API key: sk-abcdef123456'), 'Invalid API key: sk-***');
  assert.equal(client.redact('nothing to hide', ''), 'nothing to hide');
  assert.equal(client.redact(undefined), '');
});

test('抹密钥：服务商回显了密钥的错误说明不会把密钥带到界面上', () => {
  const body = JSON.stringify({ error: { message: 'Invalid API key: sk-secret-key-123456' } });
  const text = client.redact(client.describeHttpError(401, body), MODEL.apiKey);
  assert.ok(!text.includes('sk-secret-key-123456'), text);
  assert.match(text, /API Key 无效或没有权限/);
});
