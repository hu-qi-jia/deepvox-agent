// 内容脚本侧的 MCP 工具：场景识别、读全部字段、整批写入前的校验。

const test = require('node:test');
const assert = require('node:assert/strict');

const mcpFields = require('../src/lib/mcp-fields.js');
const mcpList = require('../src/lib/mcp-list.js');
const mcpVariable = require('../src/lib/mcp-variable.js');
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
      if (selector === 'div.cursor-pointer') return options.cards || [];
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
  global.PromptMcpVariable = mcpVariable;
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
      cards: options.cards,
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
  const enabledPosts = [];
  const urls = [];
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    if (url.indexOf('scene/list') >= 0) {
      return { ok: true, json: async () => ({ data: scenes }) };
    }
    if (url.indexOf('scene/detail') >= 0) {
      return { ok: true, json: async () => ({ code: 0, data: JSON.parse(JSON.stringify(detail)) }) };
    }
    if (url.indexOf('scene/enabled/update') >= 0) {
      const body = JSON.parse(init.body);
      enabledPosts.push(body);
      detail = { ...detail, enabled: body.enabled, rowVersion: (detail.rowVersion || 0) + 1 };
      return { ok: true, json: async () => ({ code: 200, msg: 'success', data: null }) };
    }
    if (url.indexOf('scene/save') >= 0) {
      posts.push({ url, init, body: JSON.parse(init.body) });
      detail = { ...JSON.parse(init.body), rowVersion: (detail.rowVersion || 0) + 1 };
      return { ok: true, json: async () => ({ code: 200, msg: 'success', data: null }) };
    }
    if (url.indexOf('config/faq/categories') >= 0) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: options.faqCategories || [
            { id: 1, name: '售前', status: 0 },
            { id: 2, name: '售后', status: 0 },
            { id: 11, name: '退换货', parentId: 2, status: 0 },
          ],
        }),
      };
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
  return { fetchImpl, posts, enabledPosts, urls, detail: () => detail };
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
  assert.equal(result.fields.length, 27, '14 个文本字段 + 完成条件 / 场景红线 / 转人工条件 + 配置模式 / 场景启用 / 转人工方式 / 采集变量 + 6 个 FAQ 配置字段');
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
  assert.equal(result.fields.length, 34);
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

// ---- 写入后自动刷新 ----

function listCard(name, clicked) {
  return {
    querySelector: (selector) => (selector === 'span.font-medium' ? { textContent: name } : null),
    click: () => clicked.push(name),
  };
}

test('reload_page：只回传刷新后要重新选中的卡片，刷新本身由后台发起', async () => {
  const { tools } = setup();
  assert.deepEqual(await tools.call('reload_page', { target: 'scene', sceneName: '机型推荐' }), {
    ok: true,
    reload: true,
    restore: { target: 'scene', sceneName: '机型推荐' },
  });
  assert.deepEqual((await tools.call('reload_page', { target: 'global' })).restore, { target: 'global', sceneName: '' });
  assert.deepEqual((await tools.call('reload_page')).restore, { target: 'scene', sceneName: '' });
});

test('restore：刷新后点回原来的场景卡片', async () => {
  const clicked = [];
  const { tools } = setup({
    scene: '别的场景',
    cards: [listCard('全局配置', clicked), listCard('别的场景', clicked), listCard('机型推荐', clicked)],
  });
  const result = await tools.call('restore', { target: 'scene', sceneName: '机型推荐' });
  assert.deepEqual(result, { ok: true, restored: true, name: '机型推荐' });
  assert.deepEqual(clicked, ['机型推荐']);
});

test('restore：全局写入后点回「全局配置」；已经停在那张卡片上就什么都不点', async () => {
  const clicked = [];
  const { tools } = setup({ scene: '全局配置', cards: [listCard('全局配置', clicked), listCard('机型推荐', clicked)] });
  assert.deepEqual(await tools.call('restore', { target: 'global' }), { ok: true, restored: true, name: '全局配置' });
  assert.deepEqual(clicked, []);

  const other = [];
  const second = setup({ scene: '机型推荐', cards: [listCard('全局配置', other), listCard('机型推荐', other)] });
  assert.deepEqual(await second.tools.call('restore', { target: 'global' }), { ok: true, restored: true, name: '全局配置' });
  assert.deepEqual(other, ['全局配置']);
});

test('restore：没有要重新选中的卡片时什么都不做', async () => {
  const { tools } = setup({ scene: '' });
  assert.deepEqual(await tools.call('restore', { target: 'scene', sceneName: '' }), { ok: true, restored: false });
});

// ---- 变量管理（知识管理 → 变量）----

function variableApi(initial = []) {
  const state = {
    items: initial.map((item) => ({
      id: item.id,
      enName: item.code,
      cnName: item.name,
      description: item.description || '',
      varType: item.varType || 1,
      mapFieldName: item.mapFieldName || '',
      relatedEntitySwitch: item.relatedEntitySwitch || 0,
      entityId: item.entityId === undefined ? null : item.entityId,
      presetType: item.presetType === undefined ? 2 : item.presetType,
    })),
    nextId: 100,
    posts: [],
    removed: [],
  };
  const ok = (data) => ({ ok: true, json: async () => ({ code: 200, data }) });
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url === '/api/deepvox/console/variable/page') return ok({ total: state.items.length, list: state.items });
    if (url === '/api/deepvox/console/variable/save') {
      state.posts.push(body);
      state.items.push({ id: state.nextId++, presetType: 2, ...body });
      return ok(null);
    }
    if (url === '/api/deepvox/console/variable/edit') {
      state.posts.push(body);
      Object.assign(state.items.find((item) => item.id === body.id), body);
      return ok(null);
    }
    if (url.startsWith('/api/deepvox/console/variable/remove?id=')) {
      state.removed.push(url);
      state.items = state.items.filter((item) => String(item.id) !== url.split('=')[1]);
      return ok(null);
    }
    return { ok: true, json: async () => ({ data: [] }) };
  };
  return { state, fetchImpl };
}

test('huru_variable list：分页拉全并规整成统一形态', async () => {
  const api = variableApi([
    { id: 7, code: 'device_name', name: '设备名称', varType: 2 },
    { id: 8, code: 'entered_scene', name: '进入场景', presetType: 1 },
  ]);
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('huru_variable', { action: 'list' });
  assert.equal(result.ok, true);
  assert.equal(result.total, 2);
  assert.deepEqual(result.variables[0], {
    id: 7,
    code: 'device_name',
    name: '设备名称',
    description: '',
    varType: 2,
    varTypeLabel: '数值',
    mapFieldName: '',
    relatedEntitySwitch: false,
    entityId: null,
    presetType: 2,
  });
  assert.equal(result.variables[1].presetType, 1);
});

test('huru_variable create：按页面字段名提交，回读核对后返回新变量', async () => {
  const api = variableApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('huru_variable', { action: 'create', code: 'device_name', name: '设备名称', description: '用户说的设备', varType: '字符' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.created, true);
  assert.equal(result.verified, true);
  assert.equal(result.variable.id, 100);
  assert.equal(result.variable.name, '设备名称');
  assert.deepEqual(api.state.posts, [
    { enName: 'device_name', cnName: '设备名称', description: '用户说的设备', varType: 1, mapFieldName: '', relatedEntitySwitch: 0 },
  ]);
});

test('huru_variable create：不合规或 code 重名时整批拒绝，不发请求', async () => {
  const api = variableApi([{ id: 7, code: 'device_name', name: '设备名称' }]);
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const invalid = await tools.call('huru_variable', { action: 'create', code: '设备', name: 'x', varType: 1 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /整批未写入/);
  assert.match(invalid.error, /code 只能包含英文字母/);

  const duplicate = await tools.call('huru_variable', { action: 'create', code: 'device_name', name: '另一个', varType: 1 });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /已经有 code 为「device_name」的变量/);
  assert.deepEqual(api.state.posts, []);
});

test('huru_variable update：按 code 定位，只改传了的字段；改 code 被拒绝', async () => {
  const api = variableApi([{ id: 7, code: 'device_name', name: '设备名称', description: '旧描述', varType: 1 }]);
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('huru_variable', { action: 'update', code: 'device_name', name: '设备名称（新）' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  assert.equal(result.before.name, '设备名称');
  assert.equal(result.variable.name, '设备名称（新）');
  assert.equal(result.variable.description, '旧描述');
  assert.deepEqual(api.state.posts[0], {
    id: 7,
    enName: 'device_name',
    cnName: '设备名称（新）',
    description: '旧描述',
    varType: 1,
    mapFieldName: '',
    relatedEntitySwitch: 0,
  });

  const renamed = await tools.call('huru_variable', { action: 'update', id: 7, code: 'other', name: 'x' });
  assert.equal(renamed.ok, false);
  assert.match(renamed.error, /编辑时不能改 code/);
  assert.equal(api.state.posts.length, 1);

  const missing = await tools.call('huru_variable', { action: 'update', code: 'nope', name: 'x' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有 code 为「nope」的变量/);
});

test('huru_variable delete：删除后回读确认；找不到就不删', async () => {
  const api = variableApi([{ id: 7, code: 'device_name', name: '设备名称' }]);
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const missing = await tools.call('huru_variable', { action: 'delete', code: 'nope' });
  assert.equal(missing.ok, false);
  assert.deepEqual(api.state.removed, []);

  const result = await tools.call('huru_variable', { action: 'delete', code: 'device_name' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.deleted, true);
  assert.equal(result.verified, true);
  assert.equal(result.before.id, 7);
  assert.deepEqual(api.state.removed, ['/api/deepvox/console/variable/remove?id=7']);
  assert.equal(api.state.items.length, 0);
});

test('huru_variable：action 不认识或没指定变量时拒绝', async () => {
  const { tools } = setup({ fetchImpl: variableApi().fetchImpl });
  assert.match((await tools.call('huru_variable', { action: 'rename' })).error, /action 只能是 list、create、update 或 delete/);
  assert.match((await tools.call('huru_variable', { action: 'delete' })).error, /要指定变量/);
});

// ---- 全局配置：沉默提醒方式、承接语 ----

function bridgeDetail(overrides = {}) {
  return {
    robotId: '10303',
    rowVersion: 3,
    roleAndStyle: {
      name: '小助手',
      bridge: {
        enabled: false,
        mode: 'SYSTEM',
        strategy: {
          intelligentEnabled: true,
          fallbackText: '请稍等一下。',
          fixedGroups: [
            { groupId: 'general', name: '通用对话承接', purpose: '用户补充或说明情况时使用。', phrases: ['您说的情况我了解了。', '请稍等一下。'] },
          ],
        },
      },
    },
    silenceReminder: { texts: ['您好，还在吗？'], exceedText: '先挂了', intelligentPrompt: '提醒提示词', exceedIntelligentPrompt: '超限提示词' },
    ...overrides,
  };
}

test('read_global：沉默提醒方式、承接语开关 / 模式 / 固定承接组', async () => {
  const api = globalApi({ detail: bridgeDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_global', {});
  assert.equal(result.ok, true, JSON.stringify(result));
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.silenceReminder_reminderMode.available, false, '接口里没给沉默提醒方式时标成不可用');
  assert.equal(byId.roleAndStyle_bridge_enabled.text, '关');
  assert.equal(byId.roleAndStyle_bridge_mode.text, '系统默认');
  assert.equal(byId.roleAndStyle_bridge_strategy_intelligentEnabled.text, '开');
  assert.equal(byId.roleAndStyle_bridge_strategy_fixedGroups.available, true);
  assert.equal(byId.roleAndStyle_bridge_strategy_fixedGroups.count, 1);
  assert.equal(
    byId.roleAndStyle_bridge_strategy_fixedGroups.text,
    '### 承接组 1：general 通用对话承接\n用途：用户补充或说明情况时使用。\n话术：您说的情况我了解了。\n话术：请稍等一下。',
  );
});

test('write_global：沉默提醒方式按最终状态校验联动字段', async () => {
  const api = globalApi({ detail: bridgeDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const fixed = await tools.call('write_global', { fields: [{ key: '沉默提醒方式', text: '固定话术' }] });
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.equal(api.posts[0].body.silenceReminder.reminderMode, 'FIXED');

  const smart = await tools.call('write_global', { fields: [{ key: '沉默提醒方式', text: '智能生成' }] });
  assert.equal(smart.ok, true, JSON.stringify(smart));
  assert.equal(api.posts[1].body.silenceReminder.reminderMode, 'INTELLIGENT');

  const unknown = await tools.call('write_global', { fields: [{ key: '沉默提醒方式', text: '随机' }] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /只能填 FIXED（固定话术） 或 INTELLIGENT（智能生成）/);

  const missingPrompt = globalApi({ detail: bridgeDetail({ silenceReminder: { texts: ['在吗'], exceedText: '先挂了' } }) });
  const second = setup({ fetchImpl: missingPrompt.fetchImpl });
  const rejected = await second.tools.call('write_global', { fields: [{ key: '沉默提醒方式', text: 'INTELLIGENT' }] });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /沉默提醒智能提示词必须填写/);
  assert.match(rejected.error, /沉默超时智能提示词必须填写/);
  assert.equal(missingPrompt.posts.length, 0, '被拒绝的批次不发请求');

  // 固定话术下把唯一一条提醒话术清空：拒绝。
  const noText = globalApi({ detail: bridgeDetail({ silenceReminder: { texts: ['在吗'], exceedText: '先挂了' } }) });
  const third = setup({ fetchImpl: noText.fetchImpl });
  const cleared = await third.tools.call('write_global', { fields: [{ key: '沉默提醒话术', text: '' }] });
  assert.equal(cleared.ok, false);
  assert.match(cleared.error, /沉默提醒话术至少要有一条/);
});

test('write_global：承接语的开关、模式、固定承接组和自定义提示词按页面规则校验', async () => {
  const api = globalApi({ detail: bridgeDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const enabled = await tools.call('write_global', {
    fields: [
      { key: '启用承接语', text: '开' },
      { key: '启用智能承接', text: '关' },
      {
        key: '固定承接组',
        text: '### 承接组 1：general 通用对话承接\n用途：用户补充或说明情况时使用。\n话术：您说的情况我了解了。\n\n### 承接组 2：after-sales 售后承接\n用途：用户提到售后时使用。\n话术：售后问题我帮您记下。',
      },
    ],
  });
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  const bridge = api.posts[0].body.roleAndStyle.bridge;
  assert.equal(bridge.enabled, true);
  assert.equal(bridge.strategy.intelligentEnabled, false);
  assert.equal(bridge.strategy.fixedGroups.length, 2);
  assert.deepEqual(bridge.strategy.fixedGroups[1], { groupId: 'after-sales', name: '售后承接', purpose: '用户提到售后时使用。', phrases: ['售后问题我帮您记下。'] });

  const badSwitch = await tools.call('write_global', { fields: [{ key: '启用承接语', text: '也许' }] });
  assert.equal(badSwitch.ok, false);
  assert.match(badSwitch.error, /只能填 开 或 关/);

  const noGeneral = await tools.call('write_global', {
    fields: [{ key: '固定承接组', text: '### 承接组 1：after-sales 售后承接\n用途：售后\n话术：好的。' }],
  });
  assert.equal(noGeneral.ok, false);
  assert.match(noGeneral.error, /必须保留唯一一个组 ID 为 general 的通用对话承接组/);

  const duplicateName = await tools.call('write_global', {
    fields: [
      {
        key: '固定承接组',
        text: '### 承接组 1：general 通用对话承接\n用途：通用\n话术：好的。\n\n### 承接组 2：g2 通用对话承接\n用途：另一个\n话术：稍等。',
      },
    ],
  });
  assert.equal(duplicateName.ok, false);
  assert.match(duplicateName.error, /组名称「通用对话承接」重复了/);

  const longPhrase = await tools.call('write_global', {
    fields: [{ key: '固定承接组', text: `### 承接组 1：general 通用对话承接\n用途：通用\n话术：${'话'.repeat(21)}` }],
  });
  assert.equal(longPhrase.ok, false);
  assert.match(longPhrase.error, /固定话术最多 20 个字符/);

  const unparsable = await tools.call('write_global', { fields: [{ key: '固定承接组', text: '承接组 general' }] });
  assert.equal(unparsable.ok, false);
  assert.match(unparsable.error, /固定承接组：第 1 行看不懂/);

  const customMode = await tools.call('write_global', { fields: [{ key: '承接语模式', text: '自定义' }] });
  assert.equal(customMode.ok, false);
  assert.match(customMode.error, /承接语模式选「自定义」时，六项自定义提示词必须都填/);

  const partial = await tools.call('write_global', {
    fields: [
      { key: '生成要求（常规）', text: '要求' },
      { key: '表达风格（常规）', text: '风格' },
      { key: '内容约束（常规）', text: '约束' },
    ],
  });
  assert.equal(partial.ok, false);
  assert.match(partial.error, /六项（常规和富文本的生成要求、表达风格、内容约束）要么都填，要么都留空/);

  const enableWithoutStrategy = globalApi({ detail: bridgeDetail({ roleAndStyle: { name: '小助手', bridge: { enabled: false, mode: 'SYSTEM' } } }) });
  const second = setup({ fetchImpl: enableWithoutStrategy.fetchImpl });
  const rejected = await second.tools.call('write_global', { fields: [{ key: '启用承接语', text: '开' }] });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /必须先设置「启用智能承接」/);
  assert.match(rejected.error, /兜底承接语必须填写/);
  assert.match(rejected.error, /至少保留一个固定承接组/);
  assert.equal(enableWithoutStrategy.posts.length, 0);
});

test('write_global：没碰承接语和沉默提醒的写入，不受历史遗留的不完整配置影响', async () => {
  const api = globalApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  // 默认假配置里自定义提示词只有常规三项（历史遗留），改角色名称不应该被拦。
  const result = await tools.call('write_global', { fields: [{ key: '角色名称', text: '新名字' }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(api.posts[0].body.roleAndStyle.name, '新名字');
});

// ---- 场景配置：配置模式、场景启用、转人工方式、采集变量 ----

function sceneDetail(overrides = {}) {
  return {
    robotId: '10303',
    sceneId: 's2',
    sceneName: '机型推荐',
    rowVersion: 7,
    enabled: 1,
    configMode: 'STANDARD',
    promptConfig: { processFlow: '流程', systemPrompt: '', knowledge: '旧知识' },
    completionConfig: { criteria: ['旧条件'], transferType: 10, transferTargetId: null, handoffRuleGroups: [] },
    slotsConfig: { slots: [] },
    ...overrides,
  };
}

test('read_scene：配置模式、场景启用、转人工方式、采集变量', async () => {
  const api = sceneApi({
    detail: sceneDetail({
      completionConfig: { criteria: ['旧条件'], transferType: 0, transferTargetId: 12345 },
      slotsConfig: {
        slots: [
          { variableId: 13778, required: true, collectMode: false, extractDesc: '识别设备', collectDesc: '追问型号', positiveExamples: ['豆浆机'], negativeExamples: [] },
        ],
      },
    }),
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('read_scene', { scene: '机型推荐' });
  assert.equal(result.ok, true, JSON.stringify(result));
  const byId = Object.fromEntries(result.fields.map((field) => [field.id, field]));
  assert.equal(byId.configMode.text, '普通');
  assert.equal(byId.enabled.text, '开');
  assert.equal(byId.completionConfig_transferType.text, '客服 张三（12345）');
  assert.equal(byId.slotsConfig_slots.count, 1);
  assert.equal(
    byId.slotsConfig_slots.text,
    '### 采集变量 1：门店名称（13778）\n是否必填：是\n分段采集：否\n提取说明：识别设备\n收集策略：追问型号\n正例：豆浆机',
  );
});

test('write_scene：配置模式按最终状态校验专家 Prompt、处理流程和完成条件', async () => {
  const api = sceneApi({ detail: sceneDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const noPrompt = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '配置模式', text: 'EXPERT' }] });
  assert.equal(noPrompt.ok, false);
  assert.match(noPrompt.error, /配置模式选「专家」时，专家 Prompt 必须填写/);

  const clearedFlow = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '处理流程', text: '' }] });
  assert.equal(clearedFlow.ok, false);
  assert.match(clearedFlow.error, /配置模式选「普通」时，处理流程必须填写/);

  const clearedCriteria = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '完成条件', text: '' }] });
  assert.equal(clearedCriteria.ok, false);
  assert.match(clearedCriteria.error, /完成条件：至少写一条/);

  // 历史遗留的空完成条件：切回普通模式时也要拦。
  const emptyCriteria = sceneApi({ detail: sceneDetail({ completionConfig: { criteria: [], transferType: 10, handoffRuleGroups: [] } }) });
  const second = setup({ fetchImpl: emptyCriteria.fetchImpl });
  const backToStandard = await second.tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '配置模式', text: '普通' }] });
  assert.equal(backToStandard.ok, false);
  assert.match(backToStandard.error, /配置模式选「普通」时，完成条件至少要有一条/);
  assert.equal(emptyCriteria.posts.length, 0);

  const unknown = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '配置模式', text: '高级' }] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /只能填 STANDARD（普通） 或 EXPERT（专家）/);
  assert.equal(api.posts.length, 0, '被拒绝的批次不发请求');

  const expert = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '配置模式', text: '专家' },
      { key: '专家 Prompt', text: '整段提示词' },
    ],
  });
  assert.equal(expert.ok, true, JSON.stringify(expert));
  assert.equal(api.posts[0].body.configMode, 'EXPERT');
  assert.equal(api.posts[0].body.promptConfig.systemPrompt, '整段提示词');
});

test('write_scene：场景级转人工方式按名称或 id 解析转接对象，写完回读核对', async () => {
  const api = sceneApi({ detail: sceneDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const byName = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '客服 张三' }] });
  assert.equal(byName.ok, true, JSON.stringify(byName));
  assert.equal(api.posts[0].body.completionConfig.transferType, 0);
  assert.equal(api.posts[0].body.completionConfig.transferTargetId, '12345');

  const byId = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '客服组 77' }] });
  assert.equal(byId.ok, true, JSON.stringify(byId));
  assert.equal(api.posts[1].body.completionConfig.transferType, 1);
  assert.equal(api.posts[1].body.completionConfig.transferTargetId, '77');

  const back = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '默认全局' }] });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.equal(api.posts[2].body.completionConfig.transferType, 10);
  assert.equal(api.posts[2].body.completionConfig.transferTargetId, null);

  const noTarget = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '客服' }] });
  assert.equal(noTarget.ok, false);
  assert.match(noTarget.error, /「客服」后面要写转接对象/);

  const unknownName = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '客服 王五' }] });
  assert.equal(unknownName.ok, false);
  assert.match(unknownName.error, /没有叫「王五」的客服/);

  const unknownType = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '转人工方式', text: '机器人' }] });
  assert.equal(unknownType.ok, false);
  assert.match(unknownType.error, /转人工方式「机器人」不认识/);
  assert.equal(api.posts.length, 3);
});

test('write_scene：场景启用走单独的接口，带 rowVersion 并回读核对', async () => {
  const api = sceneApi({ detail: sceneDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const off = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景启用', text: '关' }] });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.equal(off.verified, true);
  assert.deepEqual(api.enabledPosts, [{ robotId: '10303', sceneId: 's2', enabled: 0, rowVersion: 7 }]);
  assert.equal(api.posts.length, 0, '只改启用状态时不发 scene/save');
  assert.equal(off.after.fields.find((field) => field.id === 'enabled').text, '关');

  const both = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '场景启用', text: '开' },
      { key: '场景意图', text: '新意图' },
    ],
  });
  assert.equal(both.ok, true, JSON.stringify(both));
  assert.deepEqual(api.enabledPosts[1], { robotId: '10303', sceneId: 's2', enabled: 1, rowVersion: 8 });
  assert.equal(api.posts.length, 1);
  assert.equal(api.posts[0].body.rowVersion, 9, '保存其余字段时用启用状态修改之后的 rowVersion');
  assert.equal(api.posts[0].body.entryIntentDesc, '新意图');
  assert.equal(both.before.fields.find((field) => field.id === 'enabled').text, '关', '写入前快照是改动之前的');

  const bad = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '场景启用', text: '也许' }] });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /只能填 开 或 关/);
  assert.equal(api.enabledPosts.length, 2);
});

test('write_scene：采集变量按名称或 id 绑定变量，并按页面规则校验', async () => {
  const api = sceneApi({ detail: sceneDetail() });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const text = '### 采集变量 1：门店名称\n是否必填：是\n分段采集：否\n提取说明：识别设备\n收集策略：追问型号\n正例：豆浆机\n正例：破壁机\n反例：坏了';
  const result = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(api.posts[0].body.slotsConfig.slots, [
    {
      variableId: 13778,
      required: true,
      collectMode: false,
      extractDesc: '识别设备',
      collectDesc: '追问型号',
      positiveExamples: ['豆浆机', '破壁机'],
      negativeExamples: ['坏了'],
    },
  ]);

  const byId = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text: '### 采集变量 1：13778' }] });
  assert.equal(byId.ok, true, JSON.stringify(byId));
  assert.deepEqual(api.posts[1].body.slotsConfig.slots, [
    { variableId: 13778, required: false, collectMode: false, extractDesc: '', collectDesc: '', positiveExamples: [], negativeExamples: [] },
  ]);

  const cleared = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text: '' }] });
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.deepEqual(api.posts[2].body.slotsConfig.slots, []);

  const unknownName = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text: '### 采集变量 1：设备名称' }] });
  assert.equal(unknownName.ok, false);
  assert.match(unknownName.error, /没有叫「设备名称」的采集变量/);

  const badId = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text: '### 采集变量 1：999' }] });
  assert.equal(badId.ok, false);
  assert.match(badId.error, /绑定的变量 ID 999 不可用/);

  const long = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '采集变量', text: `### 采集变量 1：门店名称\n提取说明：${'说'.repeat(201)}` }],
  });
  assert.equal(long.ok, false);
  assert.match(long.error, /提取说明最多 200 个字符/);

  const longExample = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '采集变量', text: `### 采集变量 1：门店名称\n正例：${'例'.repeat(51)}` }],
  });
  assert.equal(longExample.ok, false);
  assert.match(longExample.error, /第 1 条正例最多 50 个字符/);

  const unparsable = await tools.call('write_scene', { scene: '机型推荐', fields: [{ key: '采集变量', text: '采集变量 门店名称' }] });
  assert.equal(unparsable.ok, false);
  assert.match(unparsable.error, /采集变量：第 1 行看不懂/);

  const badSwitch = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [{ key: '采集变量', text: '### 采集变量 1：门店名称\n是否必填：也许' }],
  });
  assert.equal(badSwitch.ok, false);
  assert.match(badSwitch.error, /第 2 行只能填 是 或 否/);
  assert.equal(api.posts.length, 3);
});

test('overview：场景数量 + 发布记录（机器人状态、版本历史）', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.indexOf('scene/list') >= 0) {
      return {
        ok: true,
        json: async () => ({
          data: [
            { sceneId: 's1', sceneName: '故障报修问答', enabled: 1, rowVersion: 7 },
            { sceneId: 's2', sceneName: '停用的场景', enabled: 0, rowVersion: 1 },
          ],
        }),
      };
    }
    if (url.indexOf('robot/detail') >= 0) return { ok: true, json: async () => ({ data: { status: 3, name: '测试机器人' } }) };
    if (url.indexOf('config/history') >= 0) {
      return {
        ok: true,
        json: async () => ({
          data: {
            draftRevision: 12,
            historyDays: 30,
            list: [
              { versionNo: 12, versionName: '售后分流优化', publishedAt: 1797068375000, updateNote: '修流程4', releaseId: 101 },
              { versionNo: 11, versionName: null, publishedAt: 1796958562000, updateNote: null, releaseId: 100 },
            ],
          },
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const { tools } = setup({ fetchImpl });
  const result = await tools.call('overview', {});
  assert.equal(result.ok, true);
  assert.equal(result.robotId, '10303');
  assert.deepEqual(result.scenes, [
    { sceneId: 's1', name: '故障报修问答', enabled: true },
    { sceneId: 's2', name: '停用的场景', enabled: false },
  ]);
  assert.equal(result.releaseError, '');
  assert.equal(result.release.status, 3);
  assert.equal(result.release.draftRevision, 12);
  assert.equal(result.release.historyDays, 30);
  assert.deepEqual(result.release.list[0], { versionNo: 12, versionName: '售后分流优化', publishedAt: 1797068375000, updateNote: '修流程4', releaseId: 101 });
  assert.deepEqual(result.release.list[1], { versionNo: 11, versionName: '', publishedAt: 1796958562000, updateNote: '', releaseId: 100 });
  assert.equal(urls.some((url) => url.indexOf('scene/detail') >= 0), false, '不再逐个场景读详情');
  assert.equal(urls.filter((url) => url.indexOf('robot/detail') >= 0).length, 1);
  assert.equal(urls.filter((url) => url.indexOf('config/history') >= 0).length, 1);
});

test('overview：版本信息读不到时单独报错；场景列表读不到才整体失败', async () => {
  const fetchImpl = async (url) => {
    if (url.indexOf('scene/list') >= 0) return { ok: true, json: async () => ({ data: [{ sceneId: 's1', sceneName: '半成品', enabled: 1 }] }) };
    return { ok: false, status: 500, json: async () => ({}) };
  };
  const { tools } = setup({ fetchImpl });
  const result = await tools.call('overview', {});
  assert.equal(result.ok, true);
  assert.equal(result.scenes.length, 1);
  assert.equal(result.release, null);
  assert.match(result.releaseError, /HTTP 500/);

  const failed = setup({ fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  const error = await failed.tools.call('overview', {});
  assert.equal(error.ok, false);
  assert.match(error.error, /场景列表读取失败：HTTP 401/);
});

function publishApi(overrides = {}) {
  const posts = [];
  const fetchImpl = async (url, init = {}) => {
    const reply = (data) => ({ ok: true, json: async () => ({ data }) });
    if (url.indexOf('config/global/detail') >= 0) {
      return reply(overrides.global || {
        roleAndStyle: { name: '小九', styleDesc: '亲切', transferType: 2 },
        greeting: '您好',
        fallback: { action: 'HANDOFF', firstTokenTimeoutText: '稍等一下' },
        silenceReminder: { reminderMode: 'FIXED', texts: ['还在吗'] },
      });
    }
    if (url.indexOf('scene/list') >= 0) return reply([{ sceneId: 's1', sceneName: '故障报修问答', enabled: 1, rowVersion: 7 }]);
    if (url.indexOf('scene/detail') >= 0) {
      return reply(overrides.scene || {
        sceneName: '故障报修问答',
        entryIntentDesc: '意图',
        completionGoalDesc: '目标',
        configMode: 'STANDARD',
        promptConfig: { processFlow: '流程' },
        completionConfig: { criteria: ['完成'], transferType: 10, handoffRuleGroups: [] },
      });
    }
    if (url.indexOf('robot/release') >= 0) {
      posts.push({ url, init: { ...init, body: JSON.parse(init.body || '{}') } });
      if (overrides.releaseError) throw new Error(overrides.releaseError);
      return reply({ status: 1 });
    }
    if (url.indexOf('robot/detail') >= 0) {
      // 发布成功后接口回读到的状态是「就绪」（2）；发布前是「有更新」（3）。
      const status = overrides.status !== undefined ? overrides.status : posts.length ? 2 : 3;
      return reply({ status });
    }
    if (url.indexOf('config/history') >= 0) return reply(overrides.history || { draftRevision: 12, historyDays: 30, list: [{ versionNo: 13, versionName: '售后分流优化', publishedAt: 1797068375000, updateNote: '修流程4' }, { versionNo: 12, versionName: '', publishedAt: 1796958562000, updateNote: '' }] });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetchImpl, posts };
}

test('publish：不带 confirm 只检查，不调发布接口', async () => {
  const api = publishApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('publish', { versionName: '售后分流优化', updateNote: '修流程4' });
  assert.equal(result.ok, true);
  assert.equal(result.dryRun, true);
  assert.equal(result.published, false);
  assert.equal(result.statusText, '有更新');
  assert.equal(result.draftRevision, 12);
  assert.deepEqual(result.problems, []);
  assert.equal(api.posts.length, 0, '只检查不发布');
});

test('publish：检查不通过时 confirm 也拒绝发布，并列出问题', async () => {
  const api = publishApi({ global: { roleAndStyle: { name: '', styleDesc: '亲切', transferType: 0 }, greeting: '您好', fallback: { action: 'HANDOFF', firstTokenTimeoutText: '稍等' }, silenceReminder: { reminderMode: 'FIXED', texts: ['还在吗'] } } });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const check = await tools.call('publish', {});
  assert.deepEqual(check.problems, ['全局配置：角色名称未填写', '全局配置：转接对象未选择']);
  const result = await tools.call('publish', { confirm: true, versionName: '优化' });
  assert.equal(result.ok, false);
  assert.match(result.error, /发布前检查未通过/);
  assert.deepEqual(result.problems, ['全局配置：角色名称未填写', '全局配置：转接对象未选择']);
  assert.equal(api.posts.length, 0, '检查不通过不发请求');
});

test('publish：检查通过且 confirm 后发布，带草稿版本号和版本说明，发布后回读', async () => {
  const api = publishApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('publish', { confirm: true, versionName: '售后分流优化', updateNote: '修流程4' });
  assert.equal(result.ok, true);
  assert.equal(result.published, true);
  assert.equal(result.after.status, 2);
  assert.equal(result.after.statusText, '就绪');
  assert.equal(result.after.version.versionNo, 13);
  assert.equal(api.posts.length, 1);
  assert.deepEqual(api.posts[0].init.body, { id: '10303', expectedDraftRevision: 12, versionName: '售后分流优化', updateNote: '修流程4' });
  assert.equal(api.posts[0].init.method, 'POST');
});

test('publish：就绪不重复发布；草稿变化（70002）提示重新检查', async () => {
  const ready = publishApi({ status: 2 });
  const first = setup({ fetchImpl: ready.fetchImpl });
  const skipped = await first.tools.call('publish', { confirm: true });
  assert.equal(skipped.ok, false);
  assert.match(skipped.error, /就绪/);
  assert.equal(ready.posts.length, 0);

  const changed = publishApi({ releaseError: '接口返回 code 70002：草稿已变化' });
  const second = setup({ fetchImpl: changed.fetchImpl });
  const stale = await second.tools.call('publish', { confirm: true, versionName: '优化' });
  assert.equal(stale.ok, false);
  assert.match(stale.error, /70002/);

  const longName = await second.tools.call('publish', { confirm: true, versionName: '一'.repeat(21) });
  assert.equal(longName.ok, false);
  assert.match(longName.error, /版本名最多 20 个字/);
});

test('publish：版本名和更新内容没填时自动用默认值', async () => {
  const api = publishApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const check = await tools.call('publish', {});
  assert.equal(check.ok, true);
  assert.match(check.versionName, /^\d{1,2}月\d{1,2}日 \d{2}:\d{2} 发布$/);
  assert.match(check.updateNote, /^通过 huru 发布（\d{1,2}月\d{1,2}日 \d{2}:\d{2}），未填写更新说明$/);
  assert.deepEqual(check.usedDefaults, { versionName: true, updateNote: true });
  assert.ok([...check.versionName].length <= 20);
  assert.ok([...check.updateNote].length <= 100);
  assert.equal(api.posts.length, 0, '只检查不发布');

  const result = await tools.call('publish', { confirm: true });
  assert.equal(result.ok, true);
  assert.equal(result.published, true);
  assert.match(api.posts[0].init.body.versionName, /发布$/);
  assert.match(api.posts[0].init.body.updateNote, /未填写更新说明$/);
  assert.deepEqual(result.usedDefaults, { versionName: true, updateNote: true });
});

test('publish：只填一项时，另一项用默认值', async () => {
  const first = publishApi();
  const tools = setup({ fetchImpl: first.fetchImpl }).tools;
  const result = await tools.call('publish', { confirm: true, versionName: '只改完成条件' });
  assert.equal(result.ok, true);
  assert.equal(result.versionName, '只改完成条件');
  assert.match(result.updateNote, /未填写更新说明$/);
  assert.deepEqual(result.usedDefaults, { versionName: false, updateNote: true });

  const second = publishApi();
  const tools2 = setup({ fetchImpl: second.fetchImpl }).tools;
  const other = await tools2.call('publish', { confirm: true, updateNote: '补了红线' });
  assert.equal(other.updateNote, '补了红线');
  assert.match(other.versionName, / 发布$/);
  assert.deepEqual(other.usedDefaults, { versionName: true, updateNote: false });
});

test('status：带上页头显示的机器人名称（light 和完整模式都有）', async () => {
  const nameNode = { children: [], textContent: '九阳售后客服', parentElement: null };
  const idNode = { children: [], textContent: '机器人ID : 10303', parentElement: { previousElementSibling: nameNode } };
  const doc = {
    title: 'AgentBot',
    location: { href: 'https://b.163.com/deepvox/agentbot?id=10303' },
    getElementById: () => null,
    querySelectorAll: (sel) => (sel === 'div' ? [nameNode, idNode] : []),
  };
  global.PromptMcpFields = mcpFields;
  global.PromptKit = codec;
  global.PromptVariableCatalog = variableCatalog;
  global.PromptVariableCatalogClient = { createVariableCatalog: () => ({ list: async () => [] }) };
  const tools = createMcpTools({
    doc,
    fieldIo: { read: async () => ({ ok: false }), write: async () => ({ ok: false }) },
    fetchImpl: async () => ({ ok: true, json: async () => ({ data: [] }) }),
  });
  const light = await tools.call('status', { light: true });
  assert.equal(light.robotName, '九阳售后客服');
  const full = await tools.call('status', {});
  assert.equal(full.robotName, '九阳售后客服');
});

test('status：页面读不到机器人名称时，问 robot/detail 并缓存', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (url.indexOf('robot/detail') >= 0) return { ok: true, json: async () => ({ code: 0, data: { robotName: '九阳_V01', status: 2 } }) };
    return { ok: true, json: async () => ({ data: [] }) };
  };
  const doc = {
    title: 'AgentBot',
    location: { href: 'https://b.163.com/deepvox/agentbot?id=10312' },
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  global.PromptMcpFields = mcpFields;
  global.PromptKit = codec;
  global.PromptVariableCatalog = variableCatalog;
  global.PromptVariableCatalogClient = { createVariableCatalog: () => ({ list: async () => [] }) };
  const tools = createMcpTools({
    doc,
    fieldIo: { read: async () => ({ ok: false }), write: async () => ({ ok: false }) },
    fetchImpl,
  });
  const first = await tools.call('status', { light: true });
  assert.equal(first.robotName, '九阳_V01', '第一次调用就等名称，不用等下一轮轮询');
  const second = await tools.call('status', { light: true });
  assert.equal(second.robotName, '九阳_V01');
  const calls = urls.filter((url) => url.indexOf('robot/detail') >= 0);
  assert.equal(calls.length, 1, '同一个机器人只问一次');
  assert.match(calls[0], /robot\/detail\?id=10312/);
});

test('robot 与页面不符时拒绝，不落到这个页面的机器人上', async () => {
  const { tools } = setup();
  const wrong = await tools.call('status', { robot: '8888' });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /这个页面是机器人 10303，不是机器人 8888/);

  const right = await tools.call('status', { robot: '10303', light: true });
  assert.equal(right.ok, true);
  assert.equal(right.robotId, '10303');

  const write = await tools.call('write_global', { robot: '8888', fields: [{ key: '角色名称', text: 'x' }] });
  assert.equal(write.ok, false);
  assert.match(write.error, /不是机器人 8888/);
});

// ---- 语音识别：替换词、热词、ASR 模型 ----

function voiceConfig(overrides = {}) {
  return {
    asrModelId: 3,
    maxSentenceSilence: 8,
    disfluency: 0,
    speechNoiseThreshold: 0,
    speechNoiseThresholdSwitch: 0,
    hotwordTemplateId: null,
    customHotwords: [{ text: '豆浆机', weight: 4 }],
    zhiLingNoiseCleanSwitch: 1,
    zhiLingNoiseCleanThreshold: 4,
    zhiLingBianYinSwitch: 0,
    genderRecognitionSwitch: 1,
    ...overrides,
  };
}

function voiceApi(options = {}) {
  const state = {
    config: voiceConfig(options.config),
    models: options.models || [
      { id: 1, name: '智能语音模型-标准' },
      { id: 3, name: '智能语音模型-高精度', supportCustomHotwords: true },
    ],
    templates: [{ templateId: 't1', templateName: '家电' }],
    words: options.words || [{ id: 1, originalWord: '豆浆机', replacementWord: '豆浆机', matchMode: 1, matchModeName: '精确匹配', enableStatus: 1 }],
    nextId: 1000,
  };
  const posts = [];
  const ok = (data) => ({ ok: true, json: async () => ({ code: 0, data }) });
  const fetchImpl = async (url, init = {}) => {
    if (url.indexOf('/model/list') >= 0) return ok(state.models);
    if (url.indexOf('/hotword/template/list') >= 0) return ok(state.templates);
    if (url.indexOf('/config/query') >= 0) return ok(JSON.parse(JSON.stringify(state.config)));
    if (url.indexOf('/config/save') >= 0) {
      const body = JSON.parse(init.body);
      posts.push({ url, body });
      state.config = { ...state.config, ...body };
      return ok(null);
    }
    if (url.indexOf('/replace-word/list') >= 0) {
      const query = new URL(url, 'https://x').searchParams;
      const page = Number(query.get('page')) || 1;
      const pageSize = Math.min(Number(query.get('pageSize')) || 200, 100);
      return ok({ total: state.words.length, list: state.words.slice((page - 1) * pageSize, page * pageSize) });
    }
    const body = init.body ? JSON.parse(init.body) : {};
    posts.push({ url, body });
    const item = state.words.find((word) => word.id === body.id);
    if (url.indexOf('/replace-word/create') >= 0) {
      state.words.push({ id: state.nextId++, enableStatus: 1, matchModeName: '', ...body });
      return ok(null);
    }
    if (url.indexOf('/replace-word/update') >= 0) {
      Object.assign(item, body);
      return ok(null);
    }
    if (url.indexOf('/replace-word/status') >= 0) {
      item.enableStatus = body.enableStatus;
      return ok(null);
    }
    if (url.indexOf('/replace-word/delete') >= 0) {
      state.words = state.words.filter((word) => word.id !== body.id);
      return ok(null);
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, state };
}

test('voice asr_get：读出模型、热词模板和已配的热词', async () => {
  const api = voiceApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('voice', { action: 'asr_get' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.robotId, '10303');
  assert.equal(result.hotwordSupported, true);
  assert.equal(result.asrModelId, 3);
  assert.deepEqual(result.customHotwords, [{ text: '豆浆机', weight: 4 }]);
  assert.equal(result.models.length, 2);
  assert.equal(result.templates[0].templateName, '家电');
});

test('voice asr_save：热词整份替换，按页面规则拼出 3 号模型的 payload 并回读核对', async () => {
  const api = voiceApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const result = await tools.call('voice', {
    action: 'asr_save',
    customHotwords: [{ text: '豆浆机', weight: 50 }, '破壁机', { text: '豆浆机', weight: 1 }],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.verified, true);
  const body = api.posts[0].body;
  assert.equal(body.asrModelId, 3);
  assert.deepEqual(body.customHotwords, [{ text: '豆浆机', weight: 50 }, { text: '破壁机', weight: 4 }], '重复词按文本去重，字符串词按默认权重 4');
  assert.equal(body.zhiLingNoiseCleanSwitch, 1, '没点名的字段保持原样');
  assert.equal(body.genderRecognitionSwitch, 1);
  assert.equal('disfluency' in body, true);
  assert.deepEqual(api.state.config.customHotwords, body.customHotwords);
});

test('voice asr_save：热词不合规、模型不是 3 号或不支持热词时整批拒绝，不发请求', async () => {
  const api = voiceApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('voice', { action: 'asr_save', ...args });

  const tooLong = await call({ customHotwords: [{ text: '一二三四五六七八九十十一十二三四五' }] });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /最多 15 个字符/);

  const tooManySegments = await call({ customHotwords: [{ text: 'a b c d e f g h' }] });
  assert.match(tooManySegments.error, /最多 7 段/);

  const badWeight = await call({ customHotwords: [{ text: '豆浆机', weight: 6 }] });
  assert.match(badWeight.error, /权重必须是整数 1–5，或 50/);

  const superWords = await call({ customHotwords: Array.from({ length: 51 }, (_, i) => ({ text: `词${i}`, weight: 50 })) });
  assert.match(superWords.error, /最多 50 个/);

  const wrongModel = await call({ asrModelId: 1, customHotwords: [{ text: '豆浆机' }] });
  assert.match(wrongModel.error, /只能在 3 号 ASR 模型/);

  const nothing = await tools.call('voice', { action: 'asr_save' });
  assert.match(nothing.error, /至少要传/);

  assert.equal(api.posts.length, 0, '被拒绝的批次不发请求');

  const unsupported = voiceApi({ models: [{ id: 1, name: '标准' }, { id: 3, name: '高精度' }] });
  const rejected = await setup({ fetchImpl: unsupported.fetchImpl }).tools.call('voice', { action: 'asr_save', customHotwords: [{ text: '豆浆机' }] });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /不支持热词/);
  assert.equal(unsupported.posts.length, 0);
});

test('voice asr_save：换模型时带上热词；不碰热词时原样保留', async () => {
  const api = voiceApi({ config: { asrModelId: 1, customHotwords: [] } });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const onlyModel = await tools.call('voice', { action: 'asr_save', asrModelId: 1 });
  assert.equal(onlyModel.ok, true, JSON.stringify(onlyModel));
  assert.equal('customHotwords' in api.posts[0].body, false, '没有热词、模型也不支持时不发这个字段');
  assert.equal(api.posts[0].body.zhiLingNoiseCleanSwitch, 0, '1 号模型不带智聆开关');
  assert.equal(api.posts[0].body.genderRecognitionSwitch, 0);
  assert.equal('disfluency' in api.posts[0].body, false);

  const switched = await tools.call('voice', { action: 'asr_save', asrModelId: 3, customHotwords: [{ text: '豆浆机' }] });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.equal(api.posts[1].body.asrModelId, 3);

  const back = await tools.call('voice', { action: 'asr_save', asrModelId: 1 });
  assert.equal(back.ok, true, JSON.stringify(back));
  assert.deepEqual(api.posts[2].body.customHotwords, [{ text: '豆浆机', weight: 4 }], '已有热词在换模型时保留并照发');
});

test('voice replace_*：列表分页拉全，增删改查后回读核对', async () => {
  const words = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    originalWord: `词${i}`,
    replacementWord: `改${i}`,
    matchMode: 1,
    matchModeName: '精确匹配',
    enableStatus: i % 2,
  }));
  const api = voiceApi({ words });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('voice', args);

  const list = await call({ action: 'replace_list' });
  assert.equal(list.ok, true, JSON.stringify(list));
  assert.equal(list.total, 150);
  assert.equal(list.list.length, 150, '接口一页最多给 100 条时，第二页也拉回来了');
  assert.equal(list.enabled, 75);

  const created = await call({ action: 'replace_create', originalWord: ' 豆浆机 ', replacementWord: '破壁机', matchMode: 2 });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.verified, true);
  assert.equal(created.item.originalWord, '豆浆机', '首尾空格去掉');
  assert.equal(created.total, 151);

  const updated = await call({ action: 'replace_update', id: created.item.id, originalWord: '豆浆机', replacementWord: '破壁机', matchMode: 1 });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.item.replacementWord, '破壁机');

  const disabled = await call({ action: 'replace_status', id: created.item.id, enableStatus: 0 });
  assert.equal(disabled.ok, true, JSON.stringify(disabled));
  assert.equal(disabled.item.enableStatus, 0);

  const deleted = await call({ action: 'replace_delete', id: created.item.id });
  assert.equal(deleted.ok, true, JSON.stringify(deleted));
  assert.equal(deleted.total, 150);
});

test('voice replace_create：不合规或超过上限时拒绝，不发请求', async () => {
  const api = voiceApi({
    words: Array.from({ length: 200 }, (_, i) => ({ id: i + 1, originalWord: `词${i}`, replacementWord: `改${i}`, matchMode: 1, enableStatus: 1 })),
  });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('voice', { action: 'replace_create', ...args });

  assert.match((await call({ originalWord: '', replacementWord: 'x' })).error, /不能为空/);
  assert.match((await call({ originalWord: 'x'.repeat(51), replacementWord: 'y' })).error, /不能超过 50 个字符/);
  assert.match((await call({ originalWord: '一样', replacementWord: '一样' })).error, /不能相同/);
  assert.match((await call({ originalWord: 'a', replacementWord: 'b', matchMode: 3 })).error, /只能是 1（精确）或 2（模糊）/);
  assert.match((await call({ originalWord: 'a', replacementWord: 'b' })).error, /上限 200 条/);
  assert.equal(api.posts.length, 0);

  const missing = await tools.call('voice', { action: 'replace_update', originalWord: 'a', replacementWord: 'b' });
  assert.match(missing.error, /要传替换词 id/);
  const ghost = await tools.call('voice', { action: 'replace_delete', id: 9999 });
  assert.match(ghost.error, /没有 id 为 9999 的替换词/);
  assert.match((await tools.call('voice', { action: 'nope' })).error, /不认识的 action/);
  assert.equal(api.posts.length, 0);
});

// ---- 问答知识库：FAQ 分组和 FAQ ----

function faqApi(options = {}) {
  const state = {
    categories: options.categories || [
      { id: 1, name: '售前', parentId: -1 },
      { id: 2, name: '售后', parentId: -1 },
      { id: 11, name: '退换货', parentId: 2 },
    ],
    faqs: options.faqs || [
      { id: 101, standardQa: '怎么退货', categoryId: 11, status: 0, corpus: ['我要退货'], keywords: [], voiceText: '可以在订单页申请退货。', attributeClassifyId: 1, actionType: 0, targetId: null, allowInterrupt: null, interruptPercent: null, extraConfig: {} },
      { id: 102, standardQa: '转人工', categoryId: 2, status: 0, corpus: [], keywords: ['人工'], voiceText: '正在为您转接。', attributeClassifyId: 1, actionType: 3, targetId: 12345, allowInterrupt: null, interruptPercent: null, extraConfig: {} },
    ],
    nextCategoryId: 50,
    nextFaqId: 200,
  };
  const posts = [];
  const urls = [];
  const ok = (data) => ({ ok: true, json: async () => ({ code: 200, data }) });
  const fail = (code, message) => ({ ok: true, json: async () => ({ code, message }) });
  const fetchImpl = async (url, init = {}) => {
    urls.push(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.indexOf('/category/list') >= 0) return ok(state.categories);
    if (url.indexOf('/category/add') >= 0) {
      posts.push({ url, body });
      const item = { id: state.nextCategoryId++, name: body.name, parentId: body.parentId };
      state.categories.push(item);
      return ok(item);
    }
    if (url.indexOf('/category/edit') >= 0) {
      posts.push({ url, body });
      const item = state.categories.find((c) => c.id === body.id);
      if (item) item.name = body.name;
      return ok(null);
    }
    if (url.indexOf('/category/delete') >= 0) {
      posts.push({ url, body });
      if (state.faqs.some((f) => Number(f.categoryId) === Number(body.id))) return fail(1010, '该分类下可能存在知识');
      state.categories = state.categories.filter((c) => c.id !== body.id);
      return ok(null);
    }
    if (url.indexOf('/knowledge/list') >= 0) {
      const q = new URL(url, 'https://x').searchParams;
      const keyword = q.get('keyword') || '';
      const categoryId = q.get('categoryId');
      const status = q.get('status');
      const page = Number(q.get('page')) || 1;
      const pageSize = Math.min(Number(q.get('pageSize')) || 20, 100);
      let list = state.faqs.slice();
      if (keyword) list = list.filter((f) => String(f.standardQa).indexOf(keyword) >= 0);
      if (categoryId) list = list.filter((f) => Number(f.categoryId) === Number(categoryId));
      if (status !== null && status !== '') list = list.filter((f) => Number(f.status) === Number(status));
      return ok({ total: list.length, list: list.slice((page - 1) * pageSize, page * pageSize) });
    }
    if (url.indexOf('/knowledge/detail') >= 0) {
      const id = Number(new URL(url, 'https://x').searchParams.get('id'));
      const item = state.faqs.find((f) => Number(f.id) === id);
      if (!item) return fail(404, '知识不存在');
      return ok(JSON.parse(JSON.stringify(item)));
    }
    if (url.indexOf('/knowledge/checkRepeat') >= 0) {
      const dup = state.faqs.some((f) => f.standardQa === body.text && Number(f.id) !== Number(body.id));
      return ok(dup ? { success: 0, failInfo: ['标准问已存在'] } : { success: 1 });
    }
    if (url.indexOf('/knowledge/save') >= 0) {
      posts.push({ url, body });
      if (body.id === null || body.id === undefined) {
        const item = { ...body, id: state.nextFaqId++, status: 0 };
        state.faqs.push(item);
        return ok(item);
      }
      const item = state.faqs.find((f) => Number(f.id) === Number(body.id));
      if (!item) return fail(404, '知识不存在');
      Object.assign(item, body);
      return ok(item);
    }
    if (url.indexOf('/knowledge/batch') >= 0) {
      posts.push({ url, body });
      if (body.type === 3) state.faqs = state.faqs.filter((f) => !body.ids.includes(f.id));
      if (body.type === 0 || body.type === 1) {
        for (const id of body.ids) {
          const item = state.faqs.find((f) => f.id === id);
          if (item) item.status = body.type;
        }
      }
      return ok(null);
    }
    throw new Error(`没预料到的请求：${url}`);
  };
  return { fetchImpl, posts, urls, state };
}

test('faq category_*：分组树、建分组（一级和子分组）、改名、删除', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', args);

  const listed = await call({ action: 'category_list' });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.total, 3);
  const root = listed.tree.find((node) => node.id === 2);
  assert.equal(root.name, '售后');
  assert.deepEqual(root.children.map((node) => node.id), [11]);

  const rootCreated = await call({ action: 'category_create', name: '其他' });
  assert.equal(rootCreated.ok, true, JSON.stringify(rootCreated));
  assert.equal(rootCreated.verified, true);
  assert.equal(rootCreated.category.parentId, -1);
  assert.equal(api.posts[0].body.parentId, -1);

  const childCreated = await call({ action: 'category_create', name: '价保', parentId: 2 });
  assert.equal(childCreated.ok, true, JSON.stringify(childCreated));
  assert.equal(childCreated.category.parentId, 2);
  assert.equal(api.posts[1].body.parentId, 2);

  const renamed = await call({ action: 'category_update', id: childCreated.category.id, name: '保价' });
  assert.equal(renamed.ok, true, JSON.stringify(renamed));
  assert.equal(api.state.categories.find((c) => c.id === childCreated.category.id).name, '保价');

  const blocked = await call({ action: 'category_delete', id: 11 });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /该分类下可能存在知识/);

  const removed = await call({ action: 'category_delete', id: rootCreated.category.id });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.equal(api.state.categories.some((c) => c.id === rootCreated.category.id), false);
});

test('faq category_create：名称、父分组和层级校验', async () => {
  const chain = [
    { id: 1, name: '一级', parentId: -1 },
    { id: 2, name: '二级', parentId: 1 },
    { id: 3, name: '三级', parentId: 2 },
    { id: 4, name: '四级', parentId: 3 },
    { id: 5, name: '五级', parentId: 4 },
    { id: 6, name: '六级', parentId: 5 },
  ];
  const api = faqApi({ categories: chain, faqs: [] });
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', { action: 'category_create', ...args });

  assert.match((await call({ name: ' ' })).error, /要填 FAQ 分组名称/);
  assert.match((await call({ name: '字'.repeat(21) })).error, /最多 20 个字/);
  assert.match((await call({ name: '七级', parentId: 6 })).error, /最多支持 6 级/);
  assert.match((await call({ name: '孤儿', parentId: 999 })).error, /没有 id 为 999 的 FAQ 分组/);
  assert.equal(api.posts.length, 0, '被拒绝的不发请求');

  const sixth = await call({ name: '六级补充', parentId: 5 });
  assert.equal(sixth.ok, true, JSON.stringify(sixth));
});

test('faq list / get：按分组、关键字、状态筛选，看详情', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', args);

  const all = await call({ action: 'list' });
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.equal(all.total, 2);

  const byCategory = await call({ action: 'list', categoryId: 2 });
  assert.equal(byCategory.total, 1);
  assert.equal(byCategory.list[0].id, 102);

  const byKeyword = await call({ action: 'list', keyword: '退货' });
  assert.equal(byKeyword.total, 1);
  assert.equal(byKeyword.list[0].id, 101);

  const disabled = await call({ action: 'list', status: 1 });
  assert.equal(disabled.total, 0);

  const detail = await call({ action: 'get', id: 101 });
  assert.equal(detail.ok, true, JSON.stringify(detail));
  assert.equal(detail.faq.standardQa, '怎么退货');

  const missing = await call({ action: 'get', id: 999 });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /知识不存在/);

  assert.match((await call({ action: 'list', status: 3 })).error, /status 只能是 0（启用）或 1（停用）/);
  assert.match((await call({ action: 'list', pageSize: 0 })).error, /pageSize 要在 1 到 200 之间/);
});

test('faq create：按页面格式拼 body，查重，写完回读核对', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', { action: 'create', ...args });

  const created = await call({ categoryId: 2, standardQa: '营业时间', corpus: ['几点开门'], voiceText: '每天 9 点到 18 点。' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.verified, true);
  assert.equal(created.faq.standardQa, '营业时间');
  assert.equal(created.id, created.faq.id);
  const body = api.posts.find((item) => item.url.indexOf('/knowledge/save') >= 0).body;
  assert.deepEqual(body, {
    id: null,
    attributeClassifyId: 1,
    categoryId: 2,
    standardQa: '营业时间',
    corpus: ['几点开门'],
    voiceText: '每天 9 点到 18 点。',
    variableId: [],
    actionType: 0,
    targetId: null,
    keywords: [],
    allowInterrupt: null,
    interruptPercent: null,
    extraConfig: {},
  });

  const duplicate = await call({ categoryId: 2, standardQa: '怎么退货', keywords: ['退货'], voiceText: '话术' });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /标准问已存在/);

  const handoff = await call({
    categoryId: 2,
    standardQa: '投诉',
    keywords: ['投诉', '举报'],
    voiceText: '登记一下${13778}，马上为您转接。',
    actionType: '转接至客服',
    targetId: 12345,
    allowInterrupt: 1,
    interruptPercent: 30,
    attributeClassifyId: 2,
  });
  assert.equal(handoff.ok, true, JSON.stringify(handoff));
  const handoffBody = api.posts.filter((item) => item.url.indexOf('/knowledge/save') >= 0).at(-1).body;
  assert.equal(handoffBody.actionType, 3);
  assert.equal(handoffBody.targetId, 12345);
  assert.equal(handoffBody.attributeClassifyId, 2);
  assert.equal(handoffBody.allowInterrupt, 1);
  assert.equal(handoffBody.interruptPercent, 30);
  assert.deepEqual(handoffBody.variableId, [13778]);
  assert.deepEqual(handoffBody.keywords, ['投诉', '举报']);
});

test('faq create：不合规时整批拒绝，不发请求', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', { action: 'create', ...args });
  const base = { categoryId: 2, standardQa: '测试', corpus: ['语料'], voiceText: '话术' };

  assert.match((await call({ ...base, categoryId: undefined })).error, /categoryId（FAQ 所属分组 id）必填/);
  assert.match((await call({ ...base, categoryId: 99 })).error, /没有 id 为 99 的 FAQ 分组/);
  assert.match((await call({ ...base, standardQa: '字'.repeat(21) })).error, /标准问最多 20 个字符/);
  assert.match((await call({ ...base, corpus: [], keywords: [] })).error, /至少要填一个/);
  assert.match((await call({ ...base, voiceText: '' })).error, /voiceText（回复话术）不能为空/);
  assert.match((await call({ ...base, voiceText: '字'.repeat(301) })).error, /回复话术最多 300 个字符/);
  assert.match((await call({ ...base, corpus: ['语'.repeat(201)] })).error, /问法语料每条最多 200 个字符/);
  assert.match((await call({ ...base, actionType: 9 })).error, /actionType 只能是/);
  assert.match((await call({ ...base, actionType: '转接至客服' })).error, /要传 targetId/);
  assert.match((await call({ ...base, actionType: 4, targetId: 1, allowInterrupt: 1 })).error, /要传 interruptPercent/);
  assert.match((await call({ ...base, attributeClassifyId: 5 })).error, /attributeClassifyId 只能是 1/);
  assert.match((await call({ ...base, extraConfig: [] })).error, /extraConfig 要传对象/);
  assert.equal(api.posts.length, 0);
});

test('faq update：只传要改的字段，其余沿用原值；改标准问要查重；写完回读核对', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });
  const call = (args) => tools.call('faq', { action: 'update', ...args });

  const updated = await call({ id: 101, voiceText: '7 天无理由退货。' });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.verified, true);
  assert.equal(updated.faq.voiceText, '7 天无理由退货。');
  const body = api.posts.find((item) => item.url.indexOf('/knowledge/save') >= 0).body;
  assert.equal(body.id, 101);
  assert.equal(body.standardQa, '怎么退货', '没传的字段沿用原值');
  assert.deepEqual(body.corpus, ['我要退货']);
  assert.equal(body.categoryId, 11);

  const duplicate = await call({ id: 101, standardQa: '转人工' });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /标准问已存在/);

  const toHangup = await call({ id: 102, actionType: 0 });
  assert.equal(toHangup.ok, true, JSON.stringify(toHangup));
  const hangupBody = api.posts.filter((item) => item.url.indexOf('/knowledge/save') >= 0).at(-1).body;
  assert.equal(hangupBody.actionType, 0);
  assert.equal(hangupBody.targetId, null, '改成不需要转接对象的动作时清掉 targetId');

  const needTarget = await call({ id: 102, actionType: 7 });
  assert.equal(needTarget.ok, false);
  assert.match(needTarget.error, /要传 targetId/);
});

test('faq delete / set_status：删除和启停都回读核对', async () => {
  const api = faqApi();
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const disabled = await tools.call('faq', { action: 'set_status', id: 101, status: 1 });
  assert.equal(disabled.ok, true, JSON.stringify(disabled));
  assert.equal(disabled.verified, true);
  assert.equal(api.state.faqs.find((f) => f.id === 101).status, 1);
  assert.deepEqual(api.posts.find((item) => item.url.indexOf('/knowledge/batch') >= 0).body, { ids: [101], type: 1 });

  const enabled = await tools.call('faq', { action: 'set_status', id: 101, status: '启用' });
  assert.equal(enabled.ok, true, JSON.stringify(enabled));
  assert.equal(api.state.faqs.find((f) => f.id === 101).status, 0);

  const deleted = await tools.call('faq', { action: 'delete', id: 101 });
  assert.equal(deleted.ok, true, JSON.stringify(deleted));
  assert.equal(deleted.verified, true);
  assert.equal(api.state.faqs.some((f) => f.id === 101), false);
  assert.deepEqual(api.posts.filter((item) => item.url.indexOf('/knowledge/batch') >= 0).at(-1).body, { ids: [101], type: 3 });

  const missing = await tools.call('faq', { action: 'delete', id: 101 });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有 id 为 101 的 FAQ/);
  assert.match((await tools.call('faq', { action: 'nope' })).error, /不认识的 action/);
});

// ---- 场景的 FAQ 配置（只走接口） ----

test('read_scene：FAQ 配置字段，接口没给时按页面默认值显示', async () => {
  const withConfig = sceneApi({
    detail: sceneDetail({
      faqConfig: { enabled: true, categoryIds: [2, 11], answerStrategy: 'AUTO_REWRITE', scoreThreshold: 97, fallbackTopK: 7, fallbackMinScore: 70 },
    }),
  });
  const first = await setup({ fetchImpl: withConfig.fetchImpl }).tools.call('read_scene', { scene: '机型推荐' });
  const byId = Object.fromEntries(first.fields.map((field) => [field.id, field]));
  assert.equal(byId.faqConfig_enabled.text, '开');
  assert.equal(byId.faqConfig_categoryIds.text, '2, 11');
  assert.equal(byId.faqConfig_categoryIds.count, 2);
  assert.equal(byId.faqConfig_answerStrategy.text, '模型改写');
  assert.equal(byId.faqConfig_scoreThreshold.text, '97');
  assert.equal(byId.faqConfig_fallbackTopK.text, '7');
  assert.equal(byId.faqConfig_fallbackMinScore.text, '70');

  const plain = await setup({ fetchImpl: sceneApi().fetchImpl }).tools.call('read_scene', { scene: '机型推荐' });
  const defaults = Object.fromEntries(plain.fields.map((field) => [field.id, field]));
  assert.equal(defaults.faqConfig_enabled.text, '关');
  assert.equal(defaults.faqConfig_categoryIds.text, '');
  assert.equal(defaults.faqConfig_answerStrategy.text, '直接返回FAQ答案');
  assert.equal(defaults.faqConfig_scoreThreshold.text, '95');
  assert.equal(defaults.faqConfig_fallbackTopK.text, '5');
  assert.equal(defaults.faqConfig_fallbackMinScore.text, '60');
});

test('write_scene：启用 FAQ 知识库和选 FAQ 库，补默认值、校验并回读核对', async () => {
  const api = sceneApi({ detail: sceneDetail({ ragConfig: { enabled: true, topK: 10 } }) });
  const { tools } = setup({ fetchImpl: api.fetchImpl });

  const written = await tools.call('write_scene', {
    scene: '机型推荐',
    fields: [
      { key: '启用 FAQ 知识库', text: '开' },
      { key: 'FAQ 库', text: '2, 11' },
      { key: 'FAQ 命中置信度', text: '98' },
      { key: 'FAQ 命中时回复策略', text: '模型改写' },
    ],
  });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(written.verified, true);
  const body = api.posts[0].body;
  assert.deepEqual(body.faqConfig, {
    enabled: true,
    categoryIds: [2, 11],
    answerStrategy: 'AUTO_REWRITE',
    scoreThreshold: 98,
    fallbackTopK: 5,
    fallbackMinScore: 60,
  });
  assert.equal(body.ragConfig.enabled, false, '页面规则：启用 FAQ 时 RAG 关掉');
  assert.match(written.warning, /已同时关闭 RAG/);

  const second = sceneApi();
  const secondTools = setup({ fetchImpl: second.fetchImpl }).tools;
  const noCategory = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: '启用 FAQ 知识库', text: '开' }] });
  assert.equal(noCategory.ok, false);
  assert.match(noCategory.error, /至少选一个 FAQ 库/);
  assert.equal(second.posts.length, 0);

  const unknown = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: '启用 FAQ 知识库', text: '开' }, { key: 'FAQ 库', text: '2, 99' }] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /FAQ 库里没有这些 id：99/);
  assert.equal(second.posts.length, 0);

  const badId = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: 'FAQ 库', text: '二' }] });
  assert.match(badId.error, /要填正整数 id/);
  const badNumber = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: 'FAQ 命中置信度', text: '90' }] });
  assert.match(badNumber.error, /要在 95 到 100 之间/);
  const badSelect = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: 'FAQ 命中时回复策略', text: '随便' }] });
  assert.match(badSelect.error, /只能填 ORIGINAL（直接返回FAQ答案） 或 AUTO_REWRITE（模型改写）/);
  assert.equal(second.posts.length, 0);

  const off = await secondTools.call('write_scene', { scene: '机型推荐', fields: [{ key: '启用 FAQ 知识库', text: '关' }] });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.equal(second.posts[0].body.faqConfig.enabled, false);
});
