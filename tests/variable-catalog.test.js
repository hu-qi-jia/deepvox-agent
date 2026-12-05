// 变量清单的单元测试：规整接口返回、合并、筛选，以及从页面接口读取。

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVariableCatalog, mergeVariables, searchVariables } = require('../src/lib/variable-catalog.js');

globalThis.PromptVariableCatalog = require('../src/lib/variable-catalog.js');
const { ENDPOINT, createVariableCatalog } = require('../src/content/variable-catalog.js');

const RESPONSE = {
  code: 200,
  data: {
    list: [
      { id: 15194, code: 'incomingCallCount', name: '进线次数', description: '用户当天进线的次数', valueType: 2, source: 'SYSTEM', scope: 'CALL_RUNTIME' },
      { id: 13778, code: 'storeName', name: '门店名称', description: '用户咨询的门店标准名称', valueType: 1, source: 'CUSTOM', scope: 'CALL_RUNTIME' },
    ],
  },
};

test('规整：取出 id、名称、说明', () => {
  assert.deepEqual(parseVariableCatalog(RESPONSE), [
    { id: '15194', name: '进线次数', description: '用户当天进线的次数' },
    { id: '13778', name: '门店名称', description: '用户咨询的门店标准名称' },
  ]);
});

test('规整：缺 id、缺名称、非数字 id 的项丢掉', () => {
  const json = {
    data: {
      list: [
        { id: 1, name: '甲' },
        { id: null, name: '乙' },
        { id: 3 },
        { id: 'abc', name: '丙' },
        { id: ' 4 ', name: ' 丁 ' },
        null,
        'x',
      ],
    },
  };
  assert.deepEqual(parseVariableCatalog(json), [
    { id: '1', name: '甲', description: '' },
    { id: '4', name: '丁', description: '' },
  ]);
});

test('规整：按 id 去重，保留先出现的', () => {
  const json = { data: { list: [{ id: 1, name: '甲' }, { id: 1, name: '乙' }] } };
  assert.deepEqual(parseVariableCatalog(json), [{ id: '1', name: '甲', description: '' }]);
});

test('规整：结构不对时返回空数组', () => {
  for (const json of [null, undefined, {}, { data: {} }, { data: { list: 'x' } }, 'text']) {
    assert.deepEqual(parseVariableCatalog(json), []);
  }
});

test('合并：清单在前，字段里独有的变量跟在后面，按 id 去重', () => {
  const catalog = [{ id: '13778', name: '门店名称' }, { id: '15194', name: '进线次数', description: '当天次数' }];
  const field = [{ id: '13778', name: '门店名称' }, { id: '999', name: '老变量' }];
  assert.deepEqual(mergeVariables(field, catalog), [
    { id: '13778', name: '门店名称', description: '' },
    { id: '15194', name: '进线次数', description: '当天次数' },
    { id: '999', name: '老变量', description: '' },
  ]);
});

test('合并：同一个 id 用清单里的名称', () => {
  const merged = mergeVariables([{ id: '1', name: '旧名字' }], [{ id: '1', name: '新名字' }]);
  assert.deepEqual(merged, [{ id: '1', name: '新名字', description: '' }]);
});

test('合并：清单为空或不可用时只剩字段里的变量', () => {
  const field = [{ id: '1', name: '甲' }];
  assert.deepEqual(mergeVariables(field, []), [{ id: '1', name: '甲', description: '' }]);
  assert.deepEqual(mergeVariables(field, null), [{ id: '1', name: '甲', description: '' }]);
  assert.deepEqual(mergeVariables(null, null), []);
});

test('筛选：按名称或说明匹配，忽略大小写和首尾空白', () => {
  const list = [
    { id: '1', name: '进线次数', description: '当天进线的次数' },
    { id: '2', name: '门店名称', description: 'Store Name' },
    { id: '3', name: '通话ID', description: '' },
  ];
  assert.deepEqual(searchVariables(list, '进线').map((v) => v.id), ['1']);
  assert.deepEqual(searchVariables(list, 'store').map((v) => v.id), ['2']);
  assert.deepEqual(searchVariables(list, '  次数 ').map((v) => v.id), ['1']);
  assert.deepEqual(searchVariables(list, '').map((v) => v.id), ['1', '2', '3']);
  assert.deepEqual(searchVariables(list, null).map((v) => v.id), ['1', '2', '3']);
  assert.deepEqual(searchVariables(list, '没有这个'), []);
  assert.deepEqual(searchVariables(null, 'x'), []);
});

test('读取：按页面接口的地址和方法发请求，带上登录态', async () => {
  const calls = [];
  const catalog = createVariableCatalog(
    { defaultView: null },
    {
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => RESPONSE };
      },
    },
  );
  const list = await catalog.list();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ENDPOINT);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].init.body), { usageType: 'SCENE_REFERENCE', variableIds: [] });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(list.map((v) => v.name), ['进线次数', '门店名称']);
});

test('读取：没有 fetch 的环境直接抛错', async () => {
  const catalog = createVariableCatalog({ defaultView: null });
  await assert.rejects(() => catalog.list(), /不能发请求/);
});

test('读取：接口返回非 2xx 时抛错，带上状态码', async () => {
  const catalog = createVariableCatalog(
    { defaultView: null },
    { fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) },
  );
  await assert.rejects(() => catalog.list(), /HTTP 500/);
});

test('读取：超时后中止请求', async () => {
  const catalog = createVariableCatalog(
    { defaultView: null },
    {
      timeoutMs: 5,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    },
  );
  await assert.rejects(() => catalog.list(), (error) => error.name === 'AbortError');
});
