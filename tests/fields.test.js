// 字段定位与诊断的单元测试。DOM 用最小假实现顶替，只验证判定逻辑和报告结构。

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  KNOWN_FIELDS,
  fieldLabel,
  classifyField,
  locateField,
  diagnose,
} = require('../src/lib/fields.js');

function fakeElement({ tagName = 'DIV', hasEditor = false, hasFormItem = true, visible = true } = {}) {
  const item = {
    getBoundingClientRect: () => (visible ? { width: 750, height: 260 } : { width: 0, height: 0 }),
  };
  return {
    tagName,
    querySelector: (selector) => (selector === '.ql-editor' && hasEditor ? { tagName: 'DIV' } : null),
    closest: (selector) => (selector === '.ant-form-item' && hasFormItem ? item : null),
  };
}

function fakeDoc(elements, href = 'https://b.163.com/deepvox/agentbot?id=10303') {
  return {
    location: { href },
    getElementById: (id) => elements[id] || null,
  };
}

const RICH_OK = { hasEditor: true };
const TEXTAREA_OK = { tagName: 'TEXTAREA' };

test('默认白名单里的两个字段类型与调研结论一致', () => {
  assert.equal(KNOWN_FIELDS.promptConfig_processFlow.kind, 'rich');
  assert.equal(KNOWN_FIELDS.promptConfig_knowledge.kind, 'textarea');
});

test('classifyField：元素不存在 → missing', () => {
  assert.deepEqual(classifyField({ exists: false }, 'rich'), {
    status: 'missing',
    kind: null,
    reason: '页面上找不到这个 id',
  });
  assert.equal(classifyField(null, null).status, 'missing');
});

test('classifyField：富文本编辑器可见 → ok', () => {
  assert.deepEqual(classifyField({ exists: true, hasEditor: true, hasFormItem: true, visible: true }, 'rich'), {
    status: 'ok',
    kind: 'rich',
    reason: '',
  });
});

test('classifyField：文本域可见 → ok', () => {
  assert.deepEqual(
    classifyField({ exists: true, tagName: 'TEXTAREA', hasEditor: false, hasFormItem: true, visible: true }, 'textarea'),
    { status: 'ok', kind: 'textarea', reason: '' },
  );
});

test('classifyField：面板未展开 → hidden', () => {
  const result = classifyField({ exists: true, hasEditor: true, hasFormItem: true, visible: false }, 'rich');
  assert.equal(result.status, 'hidden');
  assert.equal(result.kind, 'rich');
  assert.match(result.reason, /没有展开/);
});

test('classifyField：既不是编辑器也不是文本域 → changed', () => {
  const result = classifyField({ exists: true, tagName: 'DIV', hasEditor: false, hasFormItem: true, visible: true }, 'rich');
  assert.equal(result.status, 'changed');
  assert.equal(result.kind, null);
});

test('classifyField：没有表单项外壳 → changed', () => {
  const result = classifyField({ exists: true, hasEditor: true, hasFormItem: false, visible: true }, 'rich');
  assert.equal(result.status, 'changed');
  assert.equal(result.kind, 'rich');
  assert.match(result.reason, /ant-form-item/);
});

test('classifyField：预期文本域、实际富文本 → changed，并说明两者', () => {
  const result = classifyField({ exists: true, hasEditor: true, hasFormItem: true, visible: true }, 'textarea');
  assert.equal(result.status, 'changed');
  assert.match(result.reason, /预期是文本域/);
  assert.match(result.reason, /实际是富文本编辑器/);
});

test('classifyField：预期富文本、实际文本域 → changed', () => {
  const result = classifyField({ exists: true, tagName: 'TEXTAREA', hasEditor: false, hasFormItem: true, visible: true }, 'rich');
  assert.equal(result.status, 'changed');
});

test('classifyField：未知字段不做类型比对', () => {
  const result = classifyField({ exists: true, tagName: 'TEXTAREA', hasEditor: false, hasFormItem: true, visible: true }, null);
  assert.equal(result.status, 'ok');
});

test('fieldLabel：已知字段给中文名，未知字段给 id', () => {
  assert.equal(fieldLabel('promptConfig_processFlow'), '处理流程');
  assert.equal(fieldLabel('promptConfig_knowledge'), '场景知识');
  assert.equal(fieldLabel('some_unknown_id'), 'some_unknown_id');
});

test('locateField：已知字段带名称和所在面板，未知字段只带 id', () => {
  const doc = fakeDoc({
    promptConfig_processFlow: fakeElement(RICH_OK),
    some_unknown_id: fakeElement(TEXTAREA_OK),
  });

  const known = locateField(doc, 'promptConfig_processFlow');
  assert.equal(known.name, '处理流程');
  assert.equal(known.where, '基础配置');
  assert.equal(known.status, 'ok');
  assert.ok(known.element);
  assert.ok(known.formItem);

  const unknown = locateField(doc, 'some_unknown_id');
  assert.equal(unknown.name, 'some_unknown_id');
  assert.equal(unknown.where, '');
  assert.equal(unknown.status, 'ok');
});

test('diagnose：报告是纯数据，含页面地址和每个字段的状态', () => {
  const doc = fakeDoc({
    promptConfig_processFlow: fakeElement(RICH_OK),
    promptConfig_knowledge: fakeElement({ ...TEXTAREA_OK, visible: false }),
  });
  const report = diagnose(doc, ['promptConfig_processFlow', 'promptConfig_knowledge']);
  assert.deepEqual(report, {
    url: 'https://b.163.com/deepvox/agentbot?id=10303',
    fields: [
      { id: 'promptConfig_processFlow', name: '处理流程', status: 'ok', kind: 'rich', reason: '' },
      {
        id: 'promptConfig_knowledge',
        name: '场景知识',
        status: 'hidden',
        kind: 'textarea',
        reason: '字段所在的面板没有展开，展开后才会出现按钮',
      },
    ],
  });
});

test('diagnose：找不到的已知字段，原因是「先确认面板已展开」', () => {
  const report = diagnose(fakeDoc({}), ['promptConfig_knowledge']);
  assert.equal(report.fields[0].status, 'missing');
  assert.match(report.fields[0].reason, /高级配置 → 场景基线/);
  assert.match(report.fields[0].reason, /页面已改版/);
});

test('diagnose：找不到的未知字段，原因是「确认 id 或页面改版」', () => {
  const report = diagnose(fakeDoc({}), ['some_unknown_id']);
  assert.equal(report.fields[0].status, 'missing');
  assert.match(report.fields[0].reason, /字段 id 是否正确/);
});

test('diagnose：白名单为空或不是数组时，字段列表为空', () => {
  assert.deepEqual(diagnose(fakeDoc({}), []).fields, []);
  assert.deepEqual(diagnose(fakeDoc({}), undefined).fields, []);
});

test('diagnose：报告里不带 DOM 引用，可以直接序列化', () => {
  const doc = fakeDoc({ promptConfig_processFlow: fakeElement(RICH_OK) });
  const report = diagnose(doc, ['promptConfig_processFlow']);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});
