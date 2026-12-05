// 配置存储的单元测试。不需要浏览器：用一个假的 storage area 顶替 chrome.storage.local。

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STORAGE_KEY,
  DEFAULT_CONFIG,
  normalizeConfig,
  mergeConfig,
  createConfigStore,
  getStore,
} = require('../src/lib/config.js');

function createFakeArea() {
  const data = {};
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

test('空存储读出默认值：功能开、两个字段、模型三要素为空', async () => {
  const store = createConfigStore(createFakeArea());
  assert.deepEqual(await store.load(), {
    enabled: true,
    fields: ['promptConfig_processFlow', 'promptConfig_knowledge'],
    useModel: false,
    model: { baseUrl: '', apiKey: '', model: '', effort: 'low' },
  });
});

test('save 只改传入的项，其余保持不变', async () => {
  const store = createConfigStore(createFakeArea());
  const saved = await store.save({ enabled: false });
  assert.equal(saved.enabled, false);
  assert.deepEqual(saved.fields, DEFAULT_CONFIG.fields.slice());
  assert.deepEqual(saved.model, { baseUrl: '', apiKey: '', model: '', effort: 'low' });
  assert.deepEqual(await store.load(), saved);
});

test('一键结构化默认本地排版，useModel 可以单独打开', async () => {
  const store = createConfigStore(createFakeArea());
  assert.equal((await store.load()).useModel, false);
  assert.equal((await store.save({ useModel: true })).useModel, true);
  assert.deepEqual((await store.load()).fields, ['promptConfig_processFlow', 'promptConfig_knowledge']);
  assert.equal(normalizeConfig({ useModel: 'yes' }).useModel, false);
});

test('save 模型时保留没传入的字段', async () => {
  const store = createConfigStore(createFakeArea());
  await store.save({ model: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' } });
  const saved = await store.save({ model: { apiKey: 'sk-test' } });
  assert.deepEqual(saved.model, {
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
    effort: 'low',
  });
});

test('save 不修改传入的 patch 对象', async () => {
  const store = createConfigStore(createFakeArea());
  const patch = { model: { apiKey: 'sk-test' } };
  await store.save(patch);
  assert.deepEqual(patch, { model: { apiKey: 'sk-test' } });
});

test('字段白名单：去重、去空、忽略非字符串', () => {
  const config = normalizeConfig({
    fields: [' promptConfig_knowledge ', 'promptConfig_knowledge', '', '  ', 42, null, 'promptConfig_processFlow'],
  });
  assert.deepEqual(config.fields, ['promptConfig_knowledge', 'promptConfig_processFlow']);
});

test('字段白名单：空数组是合法值，不会被默认值补回来', () => {
  assert.deepEqual(normalizeConfig({ fields: [] }).fields, []);
});

test('字段白名单：不是数组时回落默认值', () => {
  assert.deepEqual(normalizeConfig({ fields: 'promptConfig_knowledge' }).fields, DEFAULT_CONFIG.fields.slice());
});

test('模型：baseUrl 去掉尾部斜杠，非字符串按空串', () => {
  const config = normalizeConfig({
    model: { baseUrl: ' https://api.deepseek.com// ', apiKey: 123, model: ' deepseek-chat ' },
  });
  assert.deepEqual(config.model, { baseUrl: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-chat', effort: 'low' });
});

test('思考强度：默认最低，可设成关闭 / 中 / 高，不认识的回落最低', () => {
  assert.equal(DEFAULT_CONFIG.model.effort, 'low');
  assert.equal(normalizeConfig({}).model.effort, 'low');
  for (const effort of ['off', 'low', 'medium', 'high']) {
    assert.equal(normalizeConfig({ model: { effort } }).model.effort, effort);
  }
  assert.equal(normalizeConfig({ model: { effort: 'ultra' } }).model.effort, 'low');
});

test('开关：非布尔值回落默认值', () => {
  assert.equal(normalizeConfig({ enabled: 'no' }).enabled, true);
  assert.equal(normalizeConfig({ enabled: false }).enabled, false);
});

test('mergeConfig：patch 里值为 undefined 的项不算覆盖', () => {
  const current = { enabled: false, fields: ['a'], model: { baseUrl: 'https://x', apiKey: 'k', model: 'm' } };
  const merged = mergeConfig(current, { enabled: undefined, model: { baseUrl: undefined } });
  assert.equal(merged.enabled, false);
  assert.deepEqual(merged.fields, ['a']);
  assert.equal(merged.model.baseUrl, 'https://x');
});

test('mergeConfig：不修改传入的对象', () => {
  const current = { enabled: true, fields: ['a'], model: { baseUrl: '', apiKey: '', model: '' } };
  const patch = { fields: ['b'] };
  mergeConfig(current, patch);
  assert.deepEqual(current.fields, ['a']);
  assert.deepEqual(patch.fields, ['b']);
});

test('onChange：保存后收到规整后的新配置，取消订阅后不再收到', async () => {
  const area = createFakeArea();
  const store = createConfigStore(area);
  const seen = [];
  const unsubscribe = store.onChange((config) => seen.push(config));

  await store.save({ fields: ['promptConfig_knowledge', 'promptConfig_knowledge'] });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].fields, ['promptConfig_knowledge']);

  unsubscribe();
  await store.save({ enabled: false });
  assert.equal(seen.length, 1);
});

test('onChange：别的键变化不触发回调', async () => {
  const area = createFakeArea();
  const store = createConfigStore(area);
  let calls = 0;
  store.onChange(() => { calls += 1; });
  await area.set({ 'other.key': 1 });
  assert.equal(calls, 0);
});

test('写入的存储键是 promptKit.config', async () => {
  const area = createFakeArea();
  await createConfigStore(area).save({ enabled: false });
  assert.deepEqual(Object.keys(area.data), [STORAGE_KEY]);
});

test('createConfigStore：缺 area 或缺方法时抛错', () => {
  assert.throws(() => createConfigStore(), TypeError);
  assert.throws(() => createConfigStore({ get: async () => ({}) }), TypeError);
});

test('getStore：没有 chrome.storage 的环境（如 node、MAIN 世界）抛错', () => {
  assert.throws(() => getStore(), /chrome\.storage\.local/);
});
