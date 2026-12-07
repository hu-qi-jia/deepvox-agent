// 内容脚本侧的 MCP 工具：场景识别、读全部字段、整批写入前的校验。

const test = require('node:test');
const assert = require('node:assert/strict');

const mcpFields = require('../src/lib/mcp-fields.js');
const codec = require('../src/lib/value-codec.js');
const variableCatalog = require('../src/lib/variable-catalog.js');
const { createMcpTools } = require('../src/content/mcp-tools.js');

const G = '﻿';

function fakeDoc(scene, options = {}) {
  const span = { textContent: scene || '' };
  const card = {
    classList: { contains: (name) => name === 'bg-blue-50' },
    querySelector: () => span,
  };
  return {
    title: '呼入机器人-AgentBot',
    location: { href: 'https://b.163.com/deepvox/agentbot?id=10303' },
    defaultView: {},
    getElementById: (id) => (options.global && id === 'roleAndStyle_name' ? {} : null),
    querySelectorAll: (selector) => {
      if (selector === '.border-blue-400' && scene) return [card];
      if (selector.indexOf('button') >= 0) return options.buttons || [];
      return [];
    },
  };
}

function setup(options = {}) {
  const values = options.values || {};
  const writes = [];
  const calls = [];

  global.PromptMcpFields = mcpFields;
  global.PromptKit = codec;
  global.PromptVariableCatalog = variableCatalog;
  global.PromptFields = {
    locateField: (doc, id) => ({ id, kind: values[id] ? values[id].kind || 'textarea' : null, status: values[id] ? 'hidden' : 'missing' }),
  };
  global.PromptFieldIo = {
    readField: (doc, id) => {
      const entry = values[id];
      if (!entry) return { ok: false, id, error: '页面上找不到这个字段' };
      return {
        ok: true,
        id,
        kind: entry.kind || 'textarea',
        counter: entry.kind === 'rich' ? codec.countText(entry.value || '') : String(entry.value || '').length,
        max: entry.max === undefined ? 4000 : entry.max,
        hidden: true,
        value: entry.value || '',
        vars: entry.vars || [],
      };
    },
  };
  global.PromptVariableCatalogClient = {
    createVariableCatalog: () => ({
      list: async () => {
        if (options.catalogError) throw new Error(options.catalogError);
        return [{ id: '13778', name: '门店名称', description: '' }];
      },
    }),
  };

  const fieldIo = {
    async read(id) {
      calls.push(['read', id]);
      const entry = values[id];
      if (!entry) return { ok: false, id, error: '页面上找不到这个字段' };
      return {
        ok: true,
        id,
        kind: entry.kind || 'textarea',
        counter: entry.kind === 'rich' ? codec.countText(entry.value || '') : String(entry.value || '').length,
        max: entry.max === undefined ? 4000 : entry.max,
        hidden: true,
        value: entry.value || '',
        vars: entry.vars || [],
      };
    },
    async write(id, value, opts) {
      calls.push(['write', id, value, opts]);
      writes.push({ id, value });
      const entry = values[id] || (values[id] = { kind: 'rich', max: 4000 });
      entry.value = value;
      return {
        ok: true,
        id,
        counter: entry.kind === 'rich' ? codec.countText(value) : String(value).length,
        max: entry.max,
      };
    },
  };

  const tools = createMcpTools({
    doc: fakeDoc(options.scene === undefined ? '门店信息查询' : options.scene, {
      global: !!options.global,
      buttons: options.buttons,
    }),
    fieldIo,
    fetchImpl:
      options.fetchImpl ||
      (async () => ({
        ok: true,
        json: async () => ({ data: [{ sceneId: 99, sceneName: '门店信息查询', enabled: 1 }] }),
      })),
  });
  return { tools, writes, calls, values };
}

test('status：机器人、场景、场景列表和字段可用性', async () => {
  const { tools } = setup({ values: { promptConfig_processFlow: { kind: 'rich', value: '正文', max: 4000 } } });
  const result = await tools.call('status', {});
  assert.equal(result.ok, true);
  assert.equal(result.robotId, '10303');
  assert.equal(result.sceneName, '门店信息查询');
  assert.equal(result.sceneId, 99);
  assert.equal(result.scenes.length, 1);
  const flow = result.fields.find((field) => field.id === 'promptConfig_processFlow');
  assert.equal(flow.available, true);
  assert.equal(flow.hidden, true);
  assert.equal(flow.max, 4000);
  const knowledge = result.fields.find((field) => field.id === 'promptConfig_knowledge');
  assert.equal(knowledge.available, false);
});

test('read_all：变量显示成 {{名称}}，隐藏字段也读', async () => {
  const { tools } = setup({
    values: {
      promptConfig_processFlow: {
        kind: 'rich',
        value: `进入条件：${G}\${13778}${G}已确认`,
        vars: [{ id: '13778', name: '门店名称' }],
        max: 4000,
      },
      promptConfig_knowledge: { kind: 'textarea', value: '知识', max: 20000 },
    },
  });
  const result = await tools.call('read_all', {});
  assert.equal(result.ok, true);
  const flow = result.fields.find((field) => field.id === 'promptConfig_processFlow');
  assert.equal(flow.text, '进入条件：{{门店名称}}已确认');
  assert.equal(flow.hidden, true);
  const knowledge = result.fields.find((field) => field.id === 'promptConfig_knowledge');
  assert.equal(knowledge.text, '知识');
});

test('write_fields：变量还原成页面标记，隐藏字段照常写', async () => {
  const { tools, writes, calls } = setup({
    values: { promptConfig_processFlow: { kind: 'rich', value: '旧内容', max: 4000 } },
  });
  const result = await tools.call('write_fields', { fields: [{ key: '处理流程', text: '新内容 {{门店名称}}' }] });
  assert.equal(result.ok, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, 'promptConfig_processFlow');
  assert.equal(writes[0].value, `新内容 ${G}\${13778}${G}`);
  const writeCall = calls.find((call) => call[0] === 'write');
  assert.deepEqual(writeCall[3], { allowHidden: true });
});

test('write_fields：未知变量拒绝，且一个字段都不写', async () => {
  const { tools, writes } = setup({
    values: {
      promptConfig_processFlow: { kind: 'rich', value: '旧', max: 4000 },
      promptConfig_knowledge: { kind: 'textarea', value: '知识', max: 20000 },
    },
  });
  const result = await tools.call('write_fields', {
    fields: [
      { key: '场景知识', text: '可以写' },
      { key: '处理流程', text: '引用 {{不存在的变量}}' },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /不存在的变量/);
  assert.equal(writes.length, 0);
});

test('write_fields：超限拒绝，报出字数与上限', async () => {
  const { tools, writes } = setup({
    values: { promptConfig_emotionGuide: { kind: 'rich', value: '', max: 150 } },
  });
  const result = await tools.call('write_fields', { fields: [{ key: '情绪安抚', text: 'x'.repeat(151) }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /151\/150/);
  assert.equal(writes.length, 0);
});

test('write_fields：文本域按字面写，不把 {{}} 当变量', async () => {
  const { tools, writes } = setup({
    values: { promptConfig_knowledge: { kind: 'textarea', value: '', max: 20000 } },
  });
  const result = await tools.call('write_fields', { fields: [{ key: '场景知识', text: '保留 {{字面量}}' }] });
  assert.equal(result.ok, true);
  assert.equal(writes[0].value, '保留 {{字面量}}');
});

test('write_fields：场景没识别出来时拒绝写入', async () => {
  const { tools, writes } = setup({
    scene: '',
    values: { promptConfig_knowledge: { kind: 'textarea', value: '', max: 20000 } },
  });
  const result = await tools.call('write_fields', { fields: [{ key: '场景知识', text: 'x' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /没有识别到当前场景/);
  assert.equal(writes.length, 0);
});

test('write_fields：不认识的字段名直接报错', async () => {
  const { tools, writes } = setup({ values: {} });
  const result = await tools.call('write_fields', { fields: [{ key: '不存在的', text: 'x' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /不认识的字段/);
  assert.equal(writes.length, 0);
});

test('scan_fields：列出输入框、文本域和富文本编辑器，跳过勾选框', async () => {
  const item = (label) => ({ querySelector: (sel) => (sel === '.ant-form-item-label' ? { textContent: label } : null) });
  const input = {
    id: 'roleAndStyle_name',
    tagName: 'INPUT',
    type: 'text',
    maxLength: 20,
    value: '小助手',
    getBoundingClientRect: () => ({ width: 200, height: 32 }),
    closest: (sel) => (sel === '.ant-form-item' ? item('角色名称：') : null),
  };
  const checkbox = { id: '_r_1_', tagName: 'INPUT', type: 'checkbox', value: 'on' };
  const textarea = {
    id: 'fallback_firstTokenTimeoutText',
    tagName: 'TEXTAREA',
    maxLength: 200,
    value: '',
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
    closest: (sel) => (sel === '.ant-form-item' ? item('模型异常兜底话术') : null),
  };
  const editorRoot = {
    id: 'promptConfig_processFlow',
    tagName: 'DIV',
    getBoundingClientRect: () => ({ width: 600, height: 200 }),
    querySelector: (sel) => (sel === '.ql-editor' ? editorInner : null),
    closest: (sel) => (sel === '.ant-form-item' ? item('处理流程') : null),
  };
  const editorInner = {
    innerText: '步骤一',
    closest: (sel) => (sel === '[id]' ? editorRoot : null),
  };

  const doc = {
    title: 'AgentBot',
    location: { href: 'https://b.163.com/deepvox/agentbot?id=10303' },
    querySelectorAll: (sel) => {
      if (sel === '.border-blue-400') return [];
      if (sel === 'input, textarea') return [input, checkbox, textarea];
      if (sel === '.ql-editor') return [editorInner];
      return [];
    },
  };

  const tools = createMcpTools({ doc, fieldIo: { read: async () => ({ ok: false }), write: async () => ({ ok: false }) } });
  const result = await tools.call('scan_fields', {});
  assert.equal(result.ok, true);
  assert.equal(result.robotId, '10303');
  assert.deepEqual(
    result.fields.map((field) => field.id),
    ['roleAndStyle_name', 'fallback_firstTokenTimeoutText', 'promptConfig_processFlow'],
  );
  const name = result.fields[0];
  assert.equal(name.kind, 'input');
  assert.equal(name.label, '角色名称');
  assert.equal(name.maxLength, 20);
  assert.equal(name.visible, true);
  assert.equal(name.length, 3);
  assert.equal(result.fields[1].visible, false);
  assert.equal(result.fields[2].kind, 'rich');
  assert.equal(result.fields[2].length, 3);
});

test('status：选中全局配置时列出 22 个全局字段', async () => {
  const { tools } = setup({ global: true, scene: '全局配置' });
  const result = await tools.call('status', {});
  assert.equal(result.ok, true);
  assert.equal(result.target, 'global');
  assert.equal(result.fields.length, 22);
  assert.equal(result.fields[0].label, '角色名称');
  assert.equal(result.fields[21].label, '内容约束（富文本）');
});

test('write_fields：全局字段按自己的表解析和校验', async () => {
  const { tools, writes } = setup({
    global: true,
    values: { greeting: { kind: 'textarea', value: '', max: 500 } },
  });
  const result = await tools.call('write_fields', { fields: [{ key: '开场白话术', text: '您好，很高兴为您服务。' }] });
  assert.equal(result.ok, true);
  assert.equal(result.target, 'global');
  assert.equal(writes[0].id, 'greeting');
});

test('write_fields：全局配置下场景专属字段报不认识', async () => {
  const { tools, writes } = setup({ global: true });
  const result = await tools.call('write_fields', { fields: [{ key: '场景知识', text: 'x' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /不认识的字段/);
  assert.equal(writes.length, 0);
});

test('write_fields：没有上限的全局字段不拦长度', async () => {
  const { tools, writes } = setup({
    global: true,
    values: { silenceReminder_intelligentPrompt: { kind: 'textarea', value: '', max: null } },
  });
  const text = 'x'.repeat(5000);
  const result = await tools.call('write_fields', { fields: [{ key: '沉默提醒智能提示词', text }] });
  assert.equal(result.ok, true);
  assert.equal(writes[0].value.length, 5000);
});

test('list_variables：返回页面变量清单', async () => {
  const { tools } = setup({});
  const result = await tools.call('list_variables', {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.variables, [{ id: '13778', name: '门店名称', description: '' }]);
});

test('read_scene：不打开场景，通过页面接口读它的字段', async () => {
  const raw = `你好\uFEFF\${13778}\uFEFF`;
  const fetchImpl = async (url) => {
    if (url.indexOf('scene/list') >= 0) {
      return { ok: true, json: async () => ({ data: [{ sceneId: 's2', sceneName: '机型推荐', enabled: 1 }] }) };
    }
    if (url.indexOf('scene/detail') >= 0) {
      return {
        ok: true,
        json: async () => ({
          data: {
            sceneId: 's2',
            sceneName: '机型推荐',
            rowVersion: 7,
            entryIntentDesc: '推荐机型',
            promptConfig: { processFlow: raw, knowledge: '知识库' },
            completionConfig: { completeTextPolicy: '收尾' },
          },
        }),
      };
    }
    return { ok: false, json: async () => ({}) };
  };
  const { tools } = setup({ fetchImpl });
  const result = await tools.call('read_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true);
  assert.equal(result.sceneName, '机型推荐');
  assert.equal(result.sceneId, 's2');
  assert.equal(result.rowVersion, 7);
  assert.deepEqual(
    result.structure.slice().sort(),
    ['completionConfig', 'entryIntentDesc', 'promptConfig', 'rowVersion', 'sceneId', 'sceneName'].sort(),
  );
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.entryIntentDesc.text, '推荐机型');
  assert.equal(byId.promptConfig_processFlow.text, '你好{{门店名称}}');
  assert.equal(byId.promptConfig_processFlow.count, codec.countText(raw));
  assert.equal(byId.completionConfig_completeTextPolicy.text, '收尾');
  assert.equal(byId.sceneName.text, '机型推荐');
  assert.equal(byId.completionConfig_criteria.text, '');
  assert.equal(byId.completionConfig_criteria.kind, 'list');

  const withRaw = await tools.call('read_scene', { scene: '机型推荐', raw: true });
  assert.equal(withRaw.detail.rowVersion, 7);
  assert.equal(withRaw.detail.promptConfig.knowledge, '知识库');
});

test('read_scene：场景名不存在时报可读错误', async () => {
  const { tools } = setup({
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [{ sceneId: 's1', sceneName: '别的场景', enabled: 1 }] }) }),
  });
  const result = await tools.call('read_scene', { scene: '不存在的场景' });
  assert.equal(result.ok, false);
  assert.match(result.error, /没有叫「不存在的场景」的场景/);
});

function sceneApi(options = {}) {
  const raw = options.raw === undefined ? `旧内容${G}\${13778}${G}` : options.raw;
  let detail = {
    id: 'row1',
    robotId: '10303',
    sceneId: 's2',
    sceneName: '机型推荐',
    rowVersion: 7,
    dbCreateTime: 't1',
    dbUpdateTime: 't2',
    entryIntentDesc: '旧意图',
    promptConfig: { processFlow: raw, knowledge: '旧知识' },
    completionConfig: { completeTextPolicy: '收尾', criteria: ['旧条件'] },
  };
  const posts = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.indexOf('scene/list') >= 0) {
      return { ok: true, json: async () => ({ data: [{ sceneId: 's2', sceneName: '机型推荐', enabled: 1 }] }) };
    }
    if (url.indexOf('scene/detail') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: JSON.parse(JSON.stringify(detail)) }) };
    }
    if (url.indexOf('scene/save') >= 0) {
      posts.push({ url, init, body: JSON.parse(init.body) });
      detail = { ...JSON.parse(init.body), rowVersion: (detail.rowVersion || 0) + 1 };
      return { ok: true, json: async () => ({ code: 200, msg: 'success', data: null }) };
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, detail: () => detail };
}

test('write_scene：从 detail 出发只替换指定字段，带 rowVersion 保存并回读核对', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '场景意图', text: '新意图' },
      { key: '处理流程', text: '新内容 {{门店名称}}' },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.equal(result.rowVersion, 7);
  assert.equal(result.rowVersionAfter, 8);
  assert.equal(api.posts.length, 1);
  const body = api.posts[0].body;
  assert.equal(body.robotId, '10303');
  assert.equal(body.rowVersion, 7);
  assert.equal(body.sceneName, '机型推荐');
  assert.equal(body.entryIntentDesc, '新意图');
  assert.equal(body.promptConfig.processFlow, `新内容 ${G}\${13778}${G}`);
  assert.equal(body.promptConfig.knowledge, '旧知识');
  assert.equal(body.completionConfig.completeTextPolicy, '收尾');
  assert.equal('dbCreateTime' in body, false);
  assert.equal('dbUpdateTime' in body, false);
  assert.equal(result.before.rowVersion, 7);
  assert.equal(result.after.rowVersion, 8);
  const afterFlow = result.after.fields.find((field) => field.id === 'promptConfig_processFlow');
  assert.equal(afterFlow.text, '新内容 {{门店名称}}');
});

test('write_scene：完成条件按行写成数组', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '完成条件', text: '第一条\n第二条\n' }],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.deepEqual(api.posts[0].body.completionConfig.criteria, ['第一条', '第二条']);
});

test('write_scene：完成条件为空时拒绝', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '完成条件', text: '  \n ' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /至少写一条/);
  assert.equal(api.posts.length, 0);
});

test('write_scene：未知变量整批拒绝，不发保存请求', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '场景意图', text: '可以写' },
      { key: '处理流程', text: '引用 {{不存在的变量}}' },
    ],
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /不存在的变量/);
  assert.equal(api.posts.length, 0);
});

test('write_scene：超限整批拒绝，不发保存请求', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '场景意图', text: 'x'.repeat(501) }],
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /501\/500/);
  assert.match(result.error, /整批未写入/);
  assert.equal(api.posts.length, 0);
});

test('write_scene：正例 / 反例按 500 校验，471 / 468 字能写入', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const examples = '正'.repeat(471);
  const antiExamples = '反'.repeat(468);
  const result = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '正例', text: examples },
      { key: '反例', text: antiExamples },
    ],
  });
  assert.equal(result.ok, true);
  assert.equal(api.posts.length, 1);
  assert.equal(api.posts[0].body.promptConfig.operatorExamples, examples);
  assert.equal(api.posts[0].body.promptConfig.operatorAntiExamples, antiExamples);
});

test('write_scene：保存接口返回 code 非 0 时报错', async () => {
  const api = sceneApi();
  const { tools } = setup({
    fetchImpl: async (url, init = {}) => {
      if (url.indexOf('scene/save') >= 0) return { ok: true, json: async () => ({ code: 500, msg: '版本冲突' }) };
      return api.fetchImpl(url, init);
    },
  });
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景意图', text: '新意图' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /版本冲突/);
});

function fakeButton(text, options = {}) {
  return {
    textContent: text,
    disabled: !!options.disabled,
    getBoundingClientRect: () => (options.hidden ? { width: 0, height: 0 } : { width: 80, height: 32 }),
    click() {
      if (options.onClick) options.onClick();
    },
  };
}

test('save_page：点可见的「保存」，跳过草稿、隐藏和禁用', async () => {
  let clicked = 0;
  const buttons = [
    fakeButton('保存草稿', { onClick: () => (clicked += 1) }),
    fakeButton('保存', { hidden: true, onClick: () => (clicked += 1) }),
    fakeButton('保存', { disabled: true, onClick: () => (clicked += 1) }),
    fakeButton('保存配置', { onClick: () => (clicked += 1) }),
    fakeButton('保存', { onClick: () => (clicked += 1) }),
  ];
  const { tools } = setup({ buttons });
  const result = await tools.call('save_page', {});
  assert.equal(result.ok, true);
  assert.equal(result.label, '保存');
  assert.equal(clicked, 1, '应该只点一次，且点的是可见的「保存」');
});

test('save_page：没有可点的保存按钮时报错', async () => {
  const { tools } = setup({ buttons: [fakeButton('保存草稿'), fakeButton('保存', { disabled: true })] });
  const result = await tools.call('save_page', {});
  assert.equal(result.ok, false);
  assert.match(result.error, /保存/);
});

test('save_page：dryRun 只报告按钮，不点击', async () => {
  let clicked = 0;
  const buttons = [
    fakeButton('保存', { onClick: () => (clicked += 1) }),
    fakeButton('保存草稿', { hidden: true, onClick: () => (clicked += 1) }),
  ];
  const { tools } = setup({ buttons });
  const result = await tools.call('save_page', { dryRun: true });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.buttons.map((item) => [item.text, item.visible]), [['保存', true]]);
  assert.equal(clicked, 0);

  const none = await setup({ buttons: [] }).tools.call('save_page', { dryRun: true });
  assert.deepEqual(none.buttons, []);
});
