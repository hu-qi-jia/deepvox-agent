// 字段表：中文名 / id 解析、字段清单与上限。

const test = require('node:test');
const assert = require('node:assert/strict');

const { FIELDS, resolve, labelOf } = require('../src/lib/mcp-fields.js');

test('字段表覆盖场景表单里的 14 个单值文本字段', () => {
  assert.equal(FIELDS.length, 14);
  const ids = FIELDS.map((field) => field.id);
  for (const id of [
    'sceneName',
    'entryIntentDesc',
    'completionGoalDesc',
    'promptConfig_processFlow',
    'promptConfig_systemPrompt',
    'promptConfig_roleExtension',
    'promptConfig_boundaryConditions',
    'promptConfig_knowledge',
    'promptConfig_dialoguePrinciples',
    'promptConfig_expressionConstraints',
    'promptConfig_emotionGuide',
    'completionConfig_completeTextPolicy',
    'promptConfig_operatorExamples',
    'promptConfig_operatorAntiExamples',
  ]) {
    assert.ok(ids.includes(id), `缺少字段 ${id}`);
  }
  assert.equal(new Set(ids).size, ids.length, '字段 id 重复');
});

test('上限和页面表单规则一致', () => {
  const max = Object.fromEntries(FIELDS.map((field) => [field.id, field.max]));
  assert.equal(max.promptConfig_processFlow, 4000);
  assert.equal(max.promptConfig_knowledge, 20000);
  assert.equal(max.promptConfig_systemPrompt, 20000);
  assert.equal(max.sceneName, 20);
  assert.equal(max.promptConfig_roleExtension, 50);
  assert.equal(max.promptConfig_boundaryConditions, 500);
  assert.equal(max.promptConfig_dialoguePrinciples, 200);
  assert.equal(max.promptConfig_emotionGuide, 150);
  assert.equal(max.completionConfig_completeTextPolicy, 120);
});

test('中文名和 id 都能解析，空格不敏感', () => {
  assert.equal(resolve('处理流程').id, 'promptConfig_processFlow');
  assert.equal(resolve('场景知识').id, 'promptConfig_knowledge');
  assert.equal(resolve(' 专家 Prompt ').id, 'promptConfig_systemPrompt');
  assert.equal(resolve('专家Prompt').id, 'promptConfig_systemPrompt');
  assert.equal(resolve('promptConfig_knowledge').id, 'promptConfig_knowledge');
  assert.equal(resolve('不存在的字段'), null);
  assert.equal(resolve(''), null);
});

test('字段名回查', () => {
  assert.equal(labelOf('promptConfig_processFlow'), '处理流程');
  assert.equal(labelOf('sceneName'), '场景名称');
  assert.equal(labelOf('unknown'), 'unknown');
});
