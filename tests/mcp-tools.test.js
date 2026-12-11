// 内容脚本侧的 MCP 工具：场景识别、读全部字段、整批写入前的校验。

const test = require('node:test');
const assert = require('node:assert/strict');

const mcpFields = require('../src/lib/mcp-fields.js');
const mcpList = require('../src/lib/mcp-list.js');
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
  global.PromptMcpList = mcpList;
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
  let detail = options.detail || {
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
  const scenes = options.scenes || [{ sceneId: 's2', sceneName: '机型推荐', enabled: 1 }];
  const posts = [];
  const urls = [];
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    if (url.indexOf('scene/list') >= 0) {
      return { ok: true, json: async () => ({ data: scenes }) };
    }
    if (url.indexOf('scene/detail') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: JSON.parse(JSON.stringify(detail)) }) };
    }
    if (url.indexOf('scene/save') >= 0) {
      posts.push({ url, init, body: JSON.parse(init.body) });
      detail = { ...JSON.parse(init.body), rowVersion: (detail.rowVersion || 0) + 1 };
      return { ok: true, json: async () => ({ code: 200, msg: 'success', data: null }) };
    }
    if (url.indexOf('qiyu/staffList') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: [{ id: 12345, realname: '张三', username: 'zhangsan' }, { id: 12346, realname: '李四', username: 'lisi' }] }) };
    }
    if (url.indexOf('qiyu/staffGroupList') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: [{ id: 77, path: '售后组' }] }) };
    }
    if (url.indexOf('qiyu/ivrList') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: [{ id: 900, diagramName: '总机' }] }) };
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, urls, detail: () => detail };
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

// ---- 标签 / 列表类字段：场景 ----

test('read_scene：快照里有场景红线和转人工条件，转接对象显示名字', async () => {
  const api = sceneApi({
    detail: {
      robotId: '10303',
      sceneId: 's2',
      sceneName: '机型推荐',
      rowVersion: 7,
      promptConfig: { processFlow: '流程', redLines: ['不得编造电话。'] },
      completionConfig: {
        criteria: [`已确认${G}\${13778}${G}`],
        handoffRuleGroups: [
          { conditions: ['用户明确要求转人工'], transferType: 10 },
          { conditions: ['投诉'], transferType: 0, transferTargetId: 12345 },
        ],
      },
    },
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.fields.length, 17, '14 个文本字段 + 完成条件 / 场景红线 / 转人工条件');
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.completionConfig_criteria.text, '已确认{{门店名称}}');
  assert.equal(byId.promptConfig_redLines.text, '不得编造电话。');
  assert.equal(byId.promptConfig_redLines.count, 1);
  assert.equal(byId.promptConfig_redLines.max, 30);
  assert.equal(
    byId.completionConfig_handoffRuleGroups.text,
    '### 条件组 1：默认全局\n条件：用户明确要求转人工\n\n### 条件组 2：客服 张三（12345）\n条件：投诉',
  );
  assert.equal(byId.completionConfig_handoffRuleGroups.count, 2);
  assert.ok(api.urls.some((url) => url.indexOf('qiyu/staffList') >= 0), '有具体转接对象时才读客服清单');
});

test('read_scene：条件组都走默认路由时不读转接对象清单', async () => {
  const api = sceneApi({
    detail: {
      robotId: '10303',
      sceneId: 's2',
      sceneName: '机型推荐',
      rowVersion: 7,
      completionConfig: { handoffRuleGroups: [{ conditions: ['a'] }] },
    },
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true, JSON.stringify(result));
  const groups = result.fields.find((field) => field.id === 'completionConfig_handoffRuleGroups');
  assert.equal(groups.text, '### 条件组 1：默认全局\n条件：a');
  assert.equal(api.urls.some((url) => url.indexOf('qiyu/') >= 0), false);
});

test('write_scene：场景红线按行写成数组，留空即清空', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景红线', text: ' 第一条 \n\n第二条\n' }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.deepEqual(api.posts[0].body.promptConfig.redLines, ['第一条', '第二条']);

  const cleared = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景红线', text: '' }] });
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(api.posts[1].body.promptConfig.redLines, []);
});

test('write_scene：红线超过 6 条或单条超过 30 字整批拒绝', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const tooMany = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '场景红线', text: new Array(7).fill('x').join('\n') }],
  });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /场景红线：最多 6 条，现在 7 条/);

  const tooLong = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景红线', text: 'x'.repeat(31) }] });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /场景红线：第 1 条 31\/30 超出上限/);
  assert.equal(api.posts.length, 0);
});

test('write_scene：完成条件里的变量还原成页面标记，未知变量拒绝', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const ok = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '完成条件', text: '已确认 {{门店名称}}' }] });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(api.posts[0].body.completionConfig.criteria, [`已确认 ${G}\${13778}${G}`]);

  const bad = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '完成条件', text: '引用 {{不存在的变量}}' }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /完成条件：第 1 条的 不存在的变量/);
  assert.equal(api.posts.length, 1);
});

test('write_scene：转人工条件按组写入，名字换成 id，旧字段不再发', async () => {
  const api = sceneApi({
    detail: {
      robotId: '10303',
      sceneId: 's2',
      sceneName: '机型推荐',
      rowVersion: 7,
      completionConfig: { criteria: ['旧条件'], handoffCriteria: ['旧的条件'], transferType: '10' },
    },
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const text = [
    '### 条件组 1：默认全局',
    '条件：用户明确要求转人工',
    '',
    '### 条件组 2：客服 张三',
    '条件：投诉',
    '',
    '### 条件组 3：客服组 77',
    '条件：找售后',
    '',
    '### 条件组 4：IVR 900',
    '条件：按 0',
  ].join('\n');
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工条件', text }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  const body = api.posts[0].body;
  assert.deepEqual(body.completionConfig.handoffRuleGroups, [
    { transferType: 10, transferTargetId: null, conditions: ['用户明确要求转人工'] },
    { transferType: 0, transferTargetId: '12345', conditions: ['投诉'] },
    { transferType: 1, transferTargetId: '77', conditions: ['找售后'] },
    { transferType: 3, transferTargetId: '900', conditions: ['按 0'] },
  ]);
  assert.equal('handoffCriteria' in body.completionConfig, false);
  assert.equal(body.completionConfig.transferType, 10);
  assert.equal(body.completionConfig.transferTargetId, null);
  assert.equal(result.fields[0].count, 4);
});

test('write_scene：转人工条件不合规整批拒绝', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (text) => tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工条件', text }] });

  const unknown = await call('### 条件组 1：客服 王五\n条件：投诉');
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /没有叫「王五」的客服/);

  const noCondition = await call('### 条件组 1：默认全局');
  assert.equal(noCondition.ok, false);
  assert.match(noCondition.error, /第 1 组至少需要 1 条条件/);

  const tooMany = await call(new Array(6).fill('### 条件组 1：默认全局\n条件：a').join('\n\n'));
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /最多 5 个条件组/);

  const tooLong = await call(`### 条件组 1：默认全局\n条件：${'x'.repeat(41)}`);
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /第 1 组第 1 条 41\/40 超出上限/);

  const garbage = await call('条件：没有组头');
  assert.equal(garbage.ok, false);
  assert.match(garbage.error, /前面没有「### 条件组/);

  assert.equal(api.posts.length, 0);
});

test('write_scene：全局字段不属于场景接口', async () => {
  const api = sceneApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '全局红线', text: 'x' }] });
  assert.equal(result.ok, false);
  assert.match(result.error, /不认识的字段「全局红线」/);
  assert.equal(api.posts.length, 0);
});

// ---- 新建 / 删除场景 ----

function sceneListApi(options = {}) {
  let scenes = options.scenes || [{ sceneId: 's2', sceneName: '机型推荐', enabled: 1, rowVersion: 7 }];
  const posts = [];
  const urls = [];
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    if (url.indexOf('scene/list') >= 0) {
      return { ok: true, json: async () => ({ data: JSON.parse(JSON.stringify(scenes)) }) };
    }
    if (url.indexOf('scene/detail') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: { sceneId: 's2', rowVersion: 9 } }) };
    }
    if (url.indexOf('scene/create') >= 0) {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      if (!options.createFails) scenes = scenes.concat([{ sceneId: 's9', sceneName: body.sceneName, enabled: 1, rowVersion: 0 }]);
      return { ok: true, json: async () => ({ code: options.createCode || 0, msg: options.createCode ? '结果待核对' : 'success', data: null }) };
    }
    if (url.indexOf('scene/delete') >= 0) {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      if (options.deleteCode) return { ok: true, json: async () => ({ code: options.deleteCode, msg: '版本冲突' }) };
      scenes = scenes.filter((scene) => scene.sceneId !== body.sceneId);
      return { ok: true, json: async () => ({ code: 0, data: null }) };
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, urls, scenes: () => scenes };
}

test('create_scene：新建只有名称的空场景，回读列表确认', async () => {
  const api = sceneListApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('create_scene', { scene: ' 测试3 ' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.created, true);
  assert.equal(result.verified, true);
  assert.equal(result.sceneName, '测试3');
  assert.equal(result.sceneId, 's9');
  assert.deepEqual(api.posts[0].body, { robotId: '10303', sceneName: '测试3' });
  assert.ok(result.scenes.some((scene) => scene.sceneName === '测试3'));
});

test('create_scene：重名、超长、空名称都拒绝，不发请求', async () => {
  const api = sceneListApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const duplicate = await tools.call('create_scene', { scene: '机型推荐' });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /已经有叫「机型推荐」的场景/);
  const tooLong = await tools.call('create_scene', { scene: 'x'.repeat(21) });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /最多 20 个字符/);
  const empty = await tools.call('create_scene', { scene: '  ' });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /要指定场景名称/);
  assert.equal(api.posts.length, 0);
});

test('create_scene：接口返回「结果待核对」但列表里有它，算成功并提示', async () => {
  const api = sceneListApi({ createCode: 70003 });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('create_scene', { scene: '测试3' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.match(result.warning, /结果待核对/);

  const failed = sceneListApi({ createCode: 500, createFails: true });
  const rejected = await setup({ fetchImpl: failed.fetchImpl }).tools.call('create_scene', { scene: '测试3' });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /新建失败：接口返回 code 500/);
});

test('delete_scene：带 rowVersion 删除，回读列表确认', async () => {
  const api = sceneListApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('delete_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.deleted, true);
  assert.equal(result.verified, true);
  assert.equal(result.sceneId, 's2');
  assert.deepEqual(api.posts[0].body, { robotId: '10303', sceneId: 's2', rowVersion: 7 });
  assert.equal(result.scenes.some((scene) => scene.sceneId === 's2'), false);
});

test('delete_scene：列表里没有 rowVersion 时现读场景配置', async () => {
  const api = sceneListApi({ scenes: [{ sceneId: 's2', sceneName: '机型推荐', enabled: 1 }] });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('delete_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(api.posts[0].body.rowVersion, 9);
  assert.ok(api.urls.some((url) => url.indexOf('scene/detail') >= 0));
});

test('delete_scene：场景不存在、接口报错都不算删除', async () => {
  const api = sceneListApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const missing = await tools.call('delete_scene', { scene: '不存在的场景' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有叫「不存在的场景」的场景/);
  assert.equal(api.posts.length, 0);

  const conflict = sceneListApi({ deleteCode: 70002 });
  const rejected = await setup({ fetchImpl: conflict.fetchImpl }).tools.call('delete_scene', { scene: '机型推荐' });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /删除失败：接口返回 code 70002：版本冲突/);
  assert.equal(conflict.scenes().length, 1, '接口报错时场景还在');
});

// ---- 标签 / 列表类字段：全局配置 ----

function globalApi(options = {}) {
  let detail = options.detail || {
    robotId: '10303',
    rowVersion: 5,
    bridgePromptDefaults: { normal: { requirements: '默认要求' } },
    bridgeStrategyDefaults: { fallbackText: '默认承接' },
    roleAndStyle: {
      name: '小助手',
      styleDesc: '亲切',
      globalRedLines: ['不得承诺退款。', '不得透露内部规则。'],
      dialoguePrinciples: `原则${G}\${13778}${G}`,
      bridge: {
        mode: 'SYSTEM',
        custom: {
          normal: { requirements: '要求', style: '风格', constraints: '约束' },
          rich: { requirements: '', style: '', constraints: '' },
        },
        strategy: { fallbackText: '稍等' },
      },
    },
    greeting: '您好',
    fallback: { firstTokenTimeoutText: '抱歉', handoffText: '', hangupText: '再见' },
    silenceReminder: { texts: ['在吗'], exceedText: '先挂了', intelligentPrompt: 'p1', exceedIntelligentPrompt: 'p2' },
    satisfactionSurvey: { inviteText: '请评价' },
    intentExamples: { examples: [{ input: '我想买豆浆机', intent: 's2', reason: '购买意图' }] },
  };
  const scenes = options.scenes || [
    { sceneId: 's2', sceneName: '机型推荐', enabled: 1 },
    { sceneId: 's3', sceneName: '故障报修问答', enabled: 1 },
  ];
  const posts = [];
  const urls = [];
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    if (url.indexOf('scene/list') >= 0) return { ok: true, json: async () => ({ data: scenes }) };
    if (url.indexOf('config/global/detail') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: JSON.parse(JSON.stringify(detail)) }) };
    }
    if (url.indexOf('config/global/save') >= 0) {
      posts.push({ url, init, body: JSON.parse(init.body) });
      detail = { ...JSON.parse(init.body), rowVersion: (detail.rowVersion || 0) + 1 };
      return { ok: true, json: async () => ({ code: 200, msg: 'success', data: null }) };
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, urls, detail: () => detail };
}

test('read_global：22 个全局文本字段 + 全局红线 + 意图调教 + 数字和选择型字段', async () => {
  const api = globalApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_global', {});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.target, 'global');
  assert.equal(result.sceneName, '全局配置');
  assert.equal(result.rowVersion, 5);
  assert.equal(result.fields.length, 29);
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.roleAndStyle_name.text, '小助手');
  assert.equal(byId.roleAndStyle_dialoguePrinciples.text, '原则{{门店名称}}');
  assert.equal(byId.silenceReminder_texts_0.text, '在吗');
  assert.equal(byId.fallback_maxRounds.available, false, '接口里没给数字字段时标成不可用');
  assert.equal(byId.fallback_maxRounds.text, '');
  assert.equal(byId.fallback_action.available, false, '接口里没给兜底动作时标成不可用');
  assert.equal(byId.fallback_action.text, '');
  assert.equal(byId.roleAndStyle_bridge_custom_normal_style.text, '风格');
  assert.equal(byId.roleAndStyle_globalRedLines.text, '不得承诺退款。\n不得透露内部规则。');
  assert.equal(byId.intentExamples_examples.text, '### 示例 1\n用户输入：我想买豆浆机\n命中场景：机型推荐\n原因：购买意图');

  const withRaw = await tools.call('read_global', { raw: true });
  assert.equal(withRaw.detail.rowVersion, 5);
});

test('read_global：接口里没有的字段标成不可用，不会当成空字符串', async () => {
  const api = globalApi({ detail: { robotId: '10303', rowVersion: 1, roleAndStyle: { name: '小助手' } } });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_global', {});
  assert.equal(result.ok, true, JSON.stringify(result));
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.roleAndStyle_name.available, true);
  assert.equal(byId.fallback_handoffText.available, false);
  assert.equal(byId.fallback_handoffText.text, '');
  assert.equal(byId.roleAndStyle_globalRedLines.text, '');
  assert.equal(byId.intentExamples_examples.count, 0);
});

test('write_global：全局红线和意图调教写进整份配置，带 rowVersion 并回读核对', async () => {
  const api = globalApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('write_global', {
    fields: [
      { key: '全局红线', text: '不得承诺退款。\n不得虚构政策。' },
      { key: '意图调教', text: '### 示例 1\n用户输入：机器坏了\n命中场景：故障报修问答\n原因：报修' },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.equal(result.target, 'global');
  assert.equal(result.rowVersion, 5);
  assert.equal(result.rowVersionAfter, 6);
  const body = api.posts[0].body;
  assert.deepEqual(body.roleAndStyle.globalRedLines, ['不得承诺退款。', '不得虚构政策。']);
  assert.deepEqual(body.intentExamples.examples, [{ input: '机器坏了', intent: 's3', reason: '报修' }]);
  assert.equal(body.roleAndStyle.name, '小助手', '没点名的字段保持原样');
  assert.equal('bridgePromptDefaults' in body, false, '页面保存时也不发默认配置');
  assert.equal('bridgeStrategyDefaults' in body, false);
  const after = result.after.fields.find((field) => field.id === 'intentExamples_examples');
  assert.equal(after.text, '### 示例 1\n用户输入：机器坏了\n命中场景：故障报修问答\n原因：报修');
});

test('write_global：意图调教缺项、场景不存在、承接语三段不全都整批拒绝', async () => {
  const api = globalApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (fields) => tools.call('write_global', { fields });

  const missing = await call([{ key: '意图调教', text: '### 示例 1\n用户输入：机器坏了\n命中场景：故障报修问答' }]);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /缺少原因/);

  const unknownScene = await call([{ key: '意图调教', text: '### 示例 1\n用户输入：x\n命中场景：不存在的场景\n原因：y' }]);
  assert.equal(unknownScene.ok, false);
  assert.match(unknownScene.error, /命中场景「不存在的场景」不存在/);

  const bridge = await call([{ key: '生成要求（常规）', text: '' }]);
  assert.equal(bridge.ok, false);
  assert.match(bridge.error, /要么都填，要么都留空/);

  const sceneOnly = await call([{ key: '完成条件', text: 'x' }]);
  assert.equal(sceneOnly.ok, false);
  assert.match(sceneOnly.error, /不认识的字段「完成条件」/);

  assert.equal(api.posts.length, 0);
});

test('write_global：空列表字段写成数组，数字字段按范围校验', async () => {
  // 接口里没有 silenceReminder / fallback（列表为空时页面不渲染输入框，接口也不返回这一段）。
  const api = globalApi({ detail: { robotId: '10303', rowVersion: 1, roleAndStyle: { name: '小助手' } } });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const result = await tools.call('write_global', {
    fields: [
      { key: '沉默提醒话术', text: '您好，还在吗' },
      { key: '兜底触发轮数', text: '3' },
      { key: '沉默触发间隔（秒）', text: '20' },
      { key: '沉默最大提醒次数', text: '2' },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  const body = api.posts[0].body;
  assert.ok(Array.isArray(body.silenceReminder.texts), 'texts 必须是数组，不能是 {"0": …}');
  assert.deepEqual(body.silenceReminder.texts, ['您好，还在吗']);
  assert.equal(body.fallback.maxRounds, 3);
  assert.equal(body.silenceReminder.intervalSec, 20);
  assert.equal(body.silenceReminder.maxCount, 2);
  assert.equal(body.roleAndStyle.name, '小助手', '没点名的字段保持原样');

  const bad = await tools.call('write_global', { fields: [{ key: '兜底触发轮数', text: '0' }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /要在 1 到 10 之间/);

  const notNumber = await tools.call('write_global', { fields: [{ key: '沉默最大提醒次数', text: '两次' }] });
  assert.equal(notNumber.ok, false);
  assert.match(notNumber.error, /要填整数/);

  const mixed = await tools.call('write_global', {
    fields: [
      { key: '沉默提醒话术', text: '您好' },
      { key: '兜底触发轮数', text: '99' },
    ],
  });
  assert.equal(mixed.ok, false);
  assert.match(mixed.error, /整批未写入/);
  assert.equal(api.posts.length, 1, '被拒绝的批次不发请求');
});

test('read_global：数字字段按接口返回值展示', async () => {
  const api = globalApi({
    detail: {
      robotId: '10303',
      rowVersion: 2,
      roleAndStyle: { name: '小助手' },
      fallback: { maxRounds: 3, handoffText: '转人工' },
      silenceReminder: { texts: ['在吗'], intervalSec: 20, maxCount: 2 },
    },
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_global', {});
  assert.equal(result.ok, true, JSON.stringify(result));
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.fallback_maxRounds.available, true);
  assert.equal(byId.fallback_maxRounds.text, '3');
  assert.equal(byId.silenceReminder_intervalSec.text, '20');
  assert.equal(byId.silenceReminder_maxCount.text, '2');
});

test('read_global：选择型字段显示中文名，没配过标成不可用', async () => {
  const api = globalApi({
    detail: {
      robotId: '10303',
      rowVersion: 2,
      roleAndStyle: { name: '小助手' },
      fallback: { action: 'HANDOFF', handoffText: '转人工' },
      silenceReminder: { exceedAction: 'HANGUP' },
    },
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_global', {});
  assert.equal(result.ok, true, JSON.stringify(result));
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.fallback_action.available, true);
  assert.equal(byId.fallback_action.text, '转接人工');
  assert.equal(byId.silenceReminder_exceedAction.text, '挂断通话');
});

test('write_global：选择型字段只接受选项里的值，中文名和英文值都认', async () => {
  const api = globalApi({ detail: { robotId: '10303', rowVersion: 1, roleAndStyle: { name: '小助手' } } });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const result = await tools.call('write_global', {
    fields: [
      { key: '兜底动作', text: '转接人工' },
      { key: '转人工话术', text: '这就把您转给人工' },
      { key: '沉默超限动作', text: 'HANGUP' },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  const body = api.posts[0].body;
  assert.equal(body.fallback.action, 'HANDOFF');
  assert.equal(body.fallback.handoffText, '这就把您转给人工');
  assert.equal(body.silenceReminder.exceedAction, 'HANGUP');

  const unknown = await tools.call('write_global', { fields: [{ key: '兜底动作', text: '转人工' }] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /只能填 HANDOFF（转接人工） 或 HANGUP（挂断通话）/);

  const empty = await tools.call('write_global', { fields: [{ key: '兜底动作', text: '' }] });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /只能填/);

  const mixed = await tools.call('write_global', {
    fields: [
      { key: '转人工话术', text: '转人工' },
      { key: '兜底动作', text: 'HANDOFF ' },
    ],
  });
  assert.equal(mixed.ok, true, '首尾空格不算错');
  assert.equal(api.posts.length, 2, '被拒绝的批次不发请求');
});

function jsonResponse(payload) {
  return {
    ok: true,
    json: async () => payload,
  };
}

function fakeTestApi() {
  const calls = [];
  const messages = [{ id: 'welcome', speaker: 'BOT', type: 'greeting', context: '您好' }];
  let botSeq = 0;
  let userSeq = 0;

  async function fetchImpl(url, init) {
    calls.push({ url, init });
    if (url.indexOf('cleanOnGoingSession') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('startCall') >= 0) return jsonResponse({ code: 200, data: 'call-1' });
    if (url.indexOf('userSpeak') >= 0) {
      userSeq += 1;
      const body = JSON.parse(init.body);
      messages.push({ id: `user-${userSeq}`, speaker: 'USER', type: 'user', context: body.content });
      return jsonResponse({ code: 200, data: {} });
    }
    if (url.indexOf('userHangup') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('getDialogueAndDetails') >= 0) {
      if (userSeq > botSeq) {
        botSeq += 1;
        messages.push({
          id: `bot-${botSeq}`,
          speaker: 'BOT',
          type: 'response_stream',
          context: `回复 ${botSeq}`,
          subContext: '场景：故障报修问答 | 类型：正式回复',
          diagnosis: { thinkingTiming: { totalMs: 120 } },
        });
      }
      return jsonResponse({ code: 200, data: { details: messages.slice(), dialogue: { recordId: 14355939, callEndTime: 0 } } });
    }
    if (url.indexOf('tenant/info') >= 0) return jsonResponse({ code: 200, data: {} });
    return jsonResponse({ code: 200, data: {} });
  }

  return { fetchImpl, calls, messages };
}

test('huru_test run_case：两轮按顺序发送，返回每轮消息、测试编号和 callId', async () => {
  const api = fakeTestApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl, scene: '故障报修问答' });

  const result = await tools.call('huru_test', {
    action: 'run_case',
    robotId: '10312',
    turns: [
      { turnId: 'T1', userInput: '你好' },
      { turnId: 'T2', userInput: '设备坏了' },
    ],
    timeoutMs: 5000,
    pollIntervalMs: 300,
    quietPolls: 1,
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.callId, 'call-1');
  assert.equal(result.recordId, 14355939);
  assert.equal(result.turns[0].recordId, 14355939, '每轮带上平台测试编号');
  assert.equal(result.turns.length, 2);
  assert.equal(result.turns[0].status, 'replied');
  assert.equal(result.turns[1].status, 'replied');
  assert.equal(result.turns[0].messages.some((item) => item.speaker === 'USER' && item.context === '你好'), true);
  assert.equal(result.turns[0].messages.some((item) => item.speaker === 'BOT'), true);
  assert.equal(result.turns[1].messages.some((item) => item.speaker === 'BOT'), true);
  assert.equal(result.turns[1].messages.some((item) => item.context === '你好'), false, '第二轮不重复返回第一轮消息');

  const urls = api.calls.map((item) => item.url);
  assert.ok(urls[0].indexOf('cleanOnGoingSession') >= 0);
  assert.ok(urls[1].indexOf('startCall') >= 0);
  assert.ok(urls[2].indexOf('getDialogueAndDetails') >= 0);
  assert.ok(urls[3].indexOf('userSpeak') >= 0);
  assert.ok(urls[urls.length - 1].indexOf('userHangup') >= 0);
});

test('huru_test probe：登录态失效时返回 unauthorized，不把问题算成机器人失败', async () => {
  const { tools } = setup({
    fetchImpl: async (url) => {
      if (url.indexOf('tenant/info') >= 0) return { ok: false, status: 401, json: async () => ({}) };
      return jsonResponse({ code: 200, data: {} });
    },
  });

  const result = await tools.call('huru_test', { action: 'probe', robotId: '10312' });
  assert.equal(result.ok, false);
  assert.equal(result.auth, 'unauthorized');
  assert.equal(result.robotId, '10312');
});

test('huru_test probe：网络错误时返回 auth=error，不当成可用', async () => {
  const { tools } = setup({
    fetchImpl: async (url) => {
      if (url.indexOf('tenant/info') >= 0) throw new Error('network down');
      return jsonResponse({ code: 200, data: {} });
    },
  });

  const result = await tools.call('huru_test', { action: 'probe', robotId: '10312' });
  assert.equal(result.ok, false);
  assert.equal(result.auth, 'error');
  assert.match(result.authError, /network down/);
});

test('huru_test run_case：只有沉默提醒不算正式回复，后续轮不发送', async () => {
  const calls = [];
  let spoke = false;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.indexOf('cleanOnGoingSession') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('startCall') >= 0) return jsonResponse({ code: 200, data: 'call-2' });
    if (url.indexOf('userSpeak') >= 0) {
      spoke = true;
      return jsonResponse({ code: 200, data: {} });
    }
    if (url.indexOf('userHangup') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('getDialogueAndDetails') >= 0) {
      const details = [{ id: 1, speaker: 'BOT', type: 'greeting', context: '您好' }];
      if (spoke) details.push({ id: 2, speaker: 'BOT', type: 'reminder', context: '还在吗', subContext: '场景：通用对话 | 类型：沉默提醒' });
      return jsonResponse({ code: 200, data: { details, dialogue: { callEndTime: 0 } } });
    }
    return jsonResponse({ code: 200, data: {} });
  };

  const { tools } = setup({ fetchImpl });
  const result = await tools.call('huru_test', {
    action: 'run_case',
    robotId: '10312',
    turns: [
      { turnId: 'T1', userInput: '你好' },
      { turnId: 'T2', userInput: '还在吗' },
    ],
    timeoutMs: 1000,
    pollIntervalMs: 300,
    quietPolls: 1,
    readyTimeoutMs: 500,
    readyDelayMs: 0,
  });

  assert.equal(result.ok, false);
  assert.equal(result.turns[0].status, 'timeout');
  assert.equal(result.turns[0].reminderOnly, true);
  assert.equal(result.turns[1].status, 'not_run');
  assert.equal(calls.filter((url) => url.indexOf('userSpeak') >= 0).length, 1, '第二轮不再发送');
});

test('huru_test run_case：只有承接语气泡不算正式回复', async () => {
  const calls = [];
  let spoke = false;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.indexOf('cleanOnGoingSession') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('startCall') >= 0) return jsonResponse({ code: 200, data: 'call-3' });
    if (url.indexOf('userSpeak') >= 0) {
      spoke = true;
      return jsonResponse({ code: 200, data: {} });
    }
    if (url.indexOf('userHangup') >= 0) return jsonResponse({ code: 200, data: {} });
    if (url.indexOf('getDialogueAndDetails') >= 0) {
      const details = [{ id: 1, speaker: 'BOT', type: 'greeting', context: '您好' }];
      if (spoke) {
        details.push({ id: 2, speaker: 'BOT', type: 'ack', context: '好的' });
        details.push({ id: 3, speaker: 'BOT', type: 'response_stream', context: '马上为您处理', subContext: '场景：通用对话 | 类型：承接语' });
      }
      return jsonResponse({ code: 200, data: { details, dialogue: { callEndTime: 0 } } });
    }
    return jsonResponse({ code: 200, data: {} });
  };

  const { tools } = setup({ fetchImpl });
  const result = await tools.call('huru_test', {
    action: 'run_case',
    robotId: '10312',
    turns: [
      { turnId: 'T1', userInput: '你好' },
      { turnId: 'T2', userInput: '还在吗' },
    ],
    timeoutMs: 1000,
    pollIntervalMs: 300,
    quietPolls: 1,
    readyTimeoutMs: 500,
    readyDelayMs: 0,
  });

  assert.equal(result.ok, false);
  assert.equal(result.turns[0].status, 'timeout');
  assert.equal(result.turns[0].reminderOnly, false);
  assert.equal(result.turns[1].status, 'not_run');
  assert.equal(calls.filter((url) => url.indexOf('userSpeak') >= 0).length, 1, '承接语之后不能提前发送第二轮');
});

test('davinci_logs list：按会话查日志列表，参数拼进 URL 并带凭据', async () => {
  const calls = [];
  const { tools } = setup({
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ code: 200, data: { list: [{ dbId: '2130945634542391297', sessionId: '14480662' }], total: 1 } });
    },
  });

  const result = await tools.call('davinci_logs', {
    action: 'list',
    startTime: 1796954400000,
    endTime: 1796955200000,
    sessionId: '14480662',
  });

  assert.equal(result.ok, true);
  assert.equal(result.data.total, 1);
  assert.equal(
    calls[0].url,
    'https://gate.netease.com/davinci/api/v2/model/log/list?startTime=1796954400000&endTime=1796955200000&sessionId=14480662&page=1&pageSize=50',
  );
  assert.equal(calls[0].init.credentials, 'include');
});

test('davinci_logs detail：按 dbId 和 createTime 查单条', async () => {
  const calls = [];
  const { tools } = setup({
    fetchImpl: async (url) => {
      calls.push(url);
      return jsonResponse({ code: 0, data: { dbId: '1', rawOutput: 'x' } });
    },
  });
  const result = await tools.call('davinci_logs', { action: 'detail', dbId: 1, createTime: 1796892004975 });
  assert.equal(result.ok, true);
  assert.equal(result.data.rawOutput, 'x');
  assert.equal(calls[0], 'https://gate.netease.com/davinci/api/v2/model/log/detail?dbId=1&createTime=1796892004975');
});

test('davinci_logs：未登录时给出可读提示，缺参数时拒绝', async () => {
  const { tools } = setup({
    fetchImpl: async () => jsonResponse({ code: 302, data: 'https://login.netease.com/openid/?...' }),
  });
  await assert.rejects(() => tools.call('davinci_logs', { action: 'list', startTime: 1, endTime: 2 }), /达芬奇未登录/);

  const missing = await tools.call('davinci_logs', { action: 'list', sessionId: '1' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /startTime/);
  const missingDetail = await tools.call('davinci_logs', { action: 'detail', dbId: '1' });
  assert.equal(missingDetail.ok, false);
  assert.match(missingDetail.error, /createTime/);
});
