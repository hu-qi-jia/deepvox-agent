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
  assert.equal(max.promptConfig_operatorExamples, 500);
  assert.equal(max.promptConfig_operatorAntiExamples, 500);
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

const { GLOBAL_FIELDS, tableFor, resolveAny } = require('../src/lib/mcp-fields.js');

test('全局配置字段表覆盖 22 个单值文本字段', () => {
  assert.equal(GLOBAL_FIELDS.length, 22);
  const ids = GLOBAL_FIELDS.map((field) => field.id);
  assert.equal(new Set(ids).size, ids.length, '字段 id 重复');
  for (const id of [
    'roleAndStyle_name',
    'roleAndStyle_styleDesc',
    'greeting',
    'fallback_firstTokenTimeoutText',
    'fallback_handoffText',
    'fallback_hangupText',
    'silenceReminder_texts_0',
    'silenceReminder_exceedText',
    'silenceReminder_intelligentPrompt',
    'silenceReminder_exceedIntelligentPrompt',
    'satisfactionSurvey_inviteText',
    'roleAndStyle_dialoguePrinciples',
    'roleAndStyle_expressionConstraints',
    'roleAndStyle_emotionGuide',
    'roleAndStyle_completeTextPolicy',
    'roleAndStyle_bridge_strategy_fallbackText',
    'roleAndStyle_bridge_custom_normal_requirements',
    'roleAndStyle_bridge_custom_normal_style',
    'roleAndStyle_bridge_custom_normal_constraints',
    'roleAndStyle_bridge_custom_rich_requirements',
    'roleAndStyle_bridge_custom_rich_style',
    'roleAndStyle_bridge_custom_rich_constraints',
  ]) {
    assert.ok(ids.includes(id), `缺少字段 ${id}`);
  }
});

test('全局字段上限和页面一致，未校验长度的记为 null', () => {
  const max = Object.fromEntries(GLOBAL_FIELDS.map((field) => [field.id, field.max]));
  assert.equal(max.roleAndStyle_name, 30);
  assert.equal(max.roleAndStyle_styleDesc, 60);
  assert.equal(max.greeting, 500);
  assert.equal(max.fallback_firstTokenTimeoutText, 200);
  assert.equal(max.silenceReminder_texts_0, 40);
  assert.equal(max.satisfactionSurvey_inviteText, 500);
  assert.equal(max.roleAndStyle_dialoguePrinciples, 200);
  assert.equal(max.roleAndStyle_emotionGuide, 150);
  assert.equal(max.roleAndStyle_bridge_custom_normal_requirements, 1000);
  assert.equal(max.silenceReminder_intelligentPrompt, null);
});

test('同名标签按目标解析到各自的 id', () => {
  assert.equal(resolve('对话原则', 'scene').id, 'promptConfig_dialoguePrinciples');
  assert.equal(resolve('对话原则', 'global').id, 'roleAndStyle_dialoguePrinciples');
  assert.equal(resolve('完成话术策略', 'scene').id, 'completionConfig_completeTextPolicy');
  assert.equal(resolve('完成话术策略', 'global').id, 'roleAndStyle_completeTextPolicy');
  assert.equal(resolve('情绪基线', 'global').id, 'roleAndStyle_emotionGuide');
  assert.equal(resolve('情绪基线', 'scene'), null);
  assert.equal(resolve('开场白话术', 'scene'), null);
  assert.equal(resolve('开场白话术', 'global').id, 'greeting');
  assert.equal(tableFor('global'), GLOBAL_FIELDS);
  assert.equal(tableFor('scene'), FIELDS);
  assert.equal(tableFor(undefined), FIELDS);
});

test('resolveAny 两套表都能认，服务器早检查用', () => {
  assert.equal(resolveAny('开场白话术').id, 'greeting');
  assert.equal(resolveAny('场景知识').id, 'promptConfig_knowledge');
  assert.equal(resolveAny('不存在的'), null);
  assert.equal(labelOf('greeting', 'global'), '开场白话术');
});

const { resolveSceneApi, resolveGlobalApi, pathOf, SCENE_API_FIELDS, GLOBAL_API_FIELDS } = require('../src/lib/mcp-fields.js');

test('跨场景接口字段：列表类字段、场景配置和 FAQ 配置只走接口不走页面表单', () => {
  assert.deepEqual(
    SCENE_API_FIELDS.map((field) => [field.id, field.label, field.kind, field.max]),
    [
      ['completionConfig_criteria', '完成条件', 'list', 40],
      ['promptConfig_redLines', '场景红线', 'list', 30],
      ['completionConfig_handoffRuleGroups', '转人工条件', 'groups', 40],
      ['configMode', '配置模式', 'select', undefined],
      ['enabled', '场景启用', 'switch', undefined],
      ['completionConfig_transferType', '转人工方式', 'transfer', undefined],
      ['slotsConfig_slots', '采集变量', 'slots', undefined],
      ['faqConfig_enabled', '启用 FAQ 知识库', 'switch', undefined],
      ['faqConfig_categoryIds', 'FAQ 库', 'idList', undefined],
      ['faqConfig_answerStrategy', 'FAQ 命中时回复策略', 'select', undefined],
      ['faqConfig_scoreThreshold', 'FAQ 命中置信度', 'number', 100],
      ['faqConfig_fallbackTopK', '候选 FAQ 数量', 'number', 10],
      ['faqConfig_fallbackMinScore', '兜底候选最低置信度', 'number', 94],
    ],
  );
  assert.equal(resolveSceneApi('完成条件').id, 'completionConfig_criteria');
  assert.equal(resolveSceneApi('完成条件').id, 'completionConfig_criteria');
  assert.equal(resolveSceneApi('completionConfig_criteria').id, 'completionConfig_criteria');
  assert.equal(resolveSceneApi('场景红线').id, 'promptConfig_redLines');
  assert.equal(resolveSceneApi('转人工条件').id, 'completionConfig_handoffRuleGroups');
  assert.equal(resolveSceneApi('处理流程').id, 'promptConfig_processFlow');
  assert.equal(resolveSceneApi('配置模式').id, 'configMode');
  assert.equal(resolveSceneApi('场景启用').id, 'enabled');
  assert.equal(resolveSceneApi('转人工方式').id, 'completionConfig_transferType');
  assert.equal(resolveSceneApi('采集变量').id, 'slotsConfig_slots');
  assert.equal(pathOf('slotsConfig_slots').join('.'), 'slotsConfig.slots');
  assert.equal(resolveSceneApi('启用 FAQ 知识库').id, 'faqConfig_enabled');
  assert.equal(resolveSceneApi('FAQ 库').id, 'faqConfig_categoryIds');
  assert.equal(resolveSceneApi('FAQ 命中时回复策略').id, 'faqConfig_answerStrategy');
  assert.equal(resolveSceneApi('FAQ 命中置信度').id, 'faqConfig_scoreThreshold');
  assert.equal(resolveSceneApi('候选 FAQ 数量').id, 'faqConfig_fallbackTopK');
  assert.equal(resolveSceneApi('兜底候选最低置信度').id, 'faqConfig_fallbackMinScore');
  assert.deepEqual(resolveSceneApi('FAQ 命中时回复策略').options.map((item) => item.value), ['ORIGINAL', 'AUTO_REWRITE']);
  assert.equal(resolveSceneApi('FAQ 命中置信度').min, 95);
  assert.equal(resolveSceneApi('兜底候选最低置信度').min, 40);
  assert.equal(resolveSceneApi('候选 FAQ 数量').min, 1);
  assert.equal(pathOf('faqConfig_categoryIds').join('.'), 'faqConfig.categoryIds');
  assert.equal(pathOf('faqConfig_enabled').join('.'), 'faqConfig.enabled');
  assert.equal(resolve('启用 FAQ 知识库'), null, '页面表单表里没有 FAQ 配置');
  assert.equal(resolveSceneApi('全局红线'), null, '全局字段不属于场景接口');
  assert.equal(resolveSceneApi('不存在的'), null);
  assert.equal(resolve('完成条件'), null, '页面表单表里不应该有完成条件');
  assert.equal(resolve('场景红线'), null);
  assert.equal(resolve('采集变量'), null);
});

test('全局接口字段：全局红线、意图调教、数字、选择型、开关和固定承接组', () => {
  assert.deepEqual(
    GLOBAL_API_FIELDS.map((field) => [field.id, field.label, field.kind, field.max]),
    [
      ['roleAndStyle_globalRedLines', '全局红线', 'list', 30],
      ['intentExamples_examples', '意图调教', 'examples', 100],
      ['fallback_maxRounds', '兜底触发轮数', 'number', 10],
      ['silenceReminder_intervalSec', '沉默触发间隔（秒）', 'number', 60],
      ['silenceReminder_maxCount', '沉默最大提醒次数', 'number', 5],
      ['fallback_action', '兜底动作', 'select', undefined],
      ['silenceReminder_exceedAction', '沉默超限动作', 'select', undefined],
      ['silenceReminder_reminderMode', '沉默提醒方式', 'select', undefined],
      ['roleAndStyle_bridge_enabled', '启用承接语', 'switch', undefined],
      ['roleAndStyle_bridge_mode', '承接语模式', 'select', undefined],
      ['roleAndStyle_bridge_strategy_intelligentEnabled', '启用智能承接', 'switch', undefined],
      ['roleAndStyle_bridge_strategy_fixedGroups', '固定承接组', 'fixedGroups', undefined],
    ],
  );
  assert.equal(resolveGlobalApi('沉默提醒方式').id, 'silenceReminder_reminderMode');
  assert.equal(resolveGlobalApi('启用承接语').id, 'roleAndStyle_bridge_enabled');
  assert.equal(resolveGlobalApi('承接语模式').id, 'roleAndStyle_bridge_mode');
  assert.equal(resolveGlobalApi('启用智能承接').id, 'roleAndStyle_bridge_strategy_intelligentEnabled');
  assert.equal(resolveGlobalApi('固定承接组').id, 'roleAndStyle_bridge_strategy_fixedGroups');
  assert.equal(pathOf('roleAndStyle_bridge_strategy_fixedGroups').join('.'), 'roleAndStyle.bridge.strategy.fixedGroups');
  assert.equal(resolveGlobalApi('全局红线').id, 'roleAndStyle_globalRedLines');
  assert.equal(resolveGlobalApi('意图调教').id, 'intentExamples_examples');
  assert.equal(resolveGlobalApi('开场白话术').id, 'greeting');
  assert.equal(resolveGlobalApi('兜底触发轮数').id, 'fallback_maxRounds');
  assert.equal(resolveGlobalApi('沉默触发间隔（秒）').kind, 'number');
  assert.equal(resolveGlobalApi('沉默最大提醒次数').min, 1);
  assert.equal(resolveGlobalApi('完成条件'), null);
  assert.equal(resolveGlobalApi('不存在的'), null);
  assert.equal(resolveAny('全局红线').id, 'roleAndStyle_globalRedLines');
  assert.equal(resolveAny('意图调教').id, 'intentExamples_examples');
  assert.equal(resolveAny('转人工条件').id, 'completionConfig_handoffRuleGroups');
  assert.deepEqual(pathOf('fallback_maxRounds'), ['fallback', 'maxRounds']);
  assert.deepEqual(pathOf('silenceReminder_intervalSec'), ['silenceReminder', 'intervalSec']);
});

test('全局选择型字段：兜底动作和沉默超限动作只有两个选项', () => {
  const options = [
    { value: 'HANDOFF', label: '转接人工' },
    { value: 'HANGUP', label: '挂断通话' },
  ];
  assert.equal(resolveGlobalApi('兜底动作').id, 'fallback_action');
  assert.equal(resolveGlobalApi('fallback_action').kind, 'select');
  assert.equal(resolveGlobalApi('沉默超限动作').id, 'silenceReminder_exceedAction');
  assert.deepEqual(resolveGlobalApi('兜底动作').options, options);
  assert.deepEqual(resolveGlobalApi('沉默超限动作').options, options);
  assert.equal(resolveGlobalApi('兜底动作').options, resolveGlobalApi('沉默超限动作').options, '两个字段共用同一组选项');
  assert.deepEqual(pathOf('fallback_action'), ['fallback', 'action']);
  assert.deepEqual(pathOf('silenceReminder_exceedAction'), ['silenceReminder', 'exceedAction']);
  assert.equal(resolve('兜底动作', 'global'), null, '页面上是两张卡片，没有 id，不进页面表单表');
  assert.equal(resolveAny('兜底动作').id, 'fallback_action');
});

test('字段 id → 配置路径：按 _ 切开，纯数字的段是数组下标', () => {
  assert.deepEqual(pathOf('promptConfig_processFlow'), ['promptConfig', 'processFlow']);
  assert.deepEqual(pathOf('completionConfig_criteria'), ['completionConfig', 'criteria']);
  assert.deepEqual(pathOf('sceneName'), ['sceneName']);
  assert.deepEqual(pathOf('silenceReminder_texts_0'), ['silenceReminder', 'texts', 0]);
  assert.deepEqual(pathOf('roleAndStyle_bridge_custom_normal_style'), ['roleAndStyle', 'bridge', 'custom', 'normal', 'style']);
  assert.deepEqual(pathOf('intentExamples_examples'), ['intentExamples', 'examples']);
});
