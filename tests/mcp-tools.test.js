// 内容脚本侧的 MCP 工具：场景识别、读全部字段、整批写入前的校验。

const test = require('node:test');
const assert = require('node:assert/strict');

const mcpFields = require('../src/lib/mcp-fields.js');
const codec = require('../src/lib/value-codec.js');
const variableCatalog = require('../src/lib/variable-catalog.js');
const { createMcpTools } = require('../src/content/mcp-tools.js');

const G = '﻿';

function fakeDoc(scene) {
  const span = { textContent: scene || '' };
  const card = {
    classList: { contains: (name) => name === 'bg-blue-50' },
    querySelector: () => span,
  };
  return {
    title: '呼入机器人-AgentBot',
    location: { href: 'https://b.163.com/deepvox/agentbot?id=10303' },
    defaultView: {},
    querySelectorAll: (selector) => (selector === '.border-blue-400' && scene ? [card] : []),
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
    doc: fakeDoc(options.scene === undefined ? '门店信息查询' : options.scene),
    fieldIo,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ data: [{ sceneId: 99, sceneName: '门店信息查询', enabled: 1 }] }),
    }),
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
