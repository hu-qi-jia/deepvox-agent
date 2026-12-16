// Claude Code 直写用的字段表：两套「单值文本」字段。
//
// - 场景字段（scene）：选中某个场景时表单里的字段
// - 全局字段（global）：选中「全局配置」卡片时表单里的字段
//
// 都不含列表类控件（完成条件、场景红线、转人工条件、全局红线、意图调教）和选择型控件——
// 那些不是「整段文本」。列表类字段只走接口，定义在下面的 SCENE_API_FIELDS /
// GLOBAL_API_FIELDS 里；全局另有三个数字输入框和两个卡片选择也只走接口。
//
// 场景字段的上限来自页面自己的表单规则（2026-12-05 从页面脚本确认）：
// knowledge / systemPrompt 20000，processFlow 4000，boundaryConditions 500，
// entryIntentDesc / completionGoalDesc 500，dialoguePrinciples / expressionConstraints 200，
// emotionGuide 150，completeTextPolicy 120，sceneName 20，roleExtension 50。
// 正例 / 反例是长文本，平台现存门店正例 466 字、反例 432 字，接口接受 471 / 468 字，
// 按 500 校验（页面表单本身不拦这两个字段）。
//
// 全局字段的上限同样来自页面脚本和 DOM 的 maxlength（2026-12-05 实测）：
// roleAndStyle.name 30，styleDesc 60，greeting 500，firstTokenTimeoutText 200，
// handoffText / hangupText 60，沉默提醒话术 40，沉默超限话术 60，满意度评价话术 500，
// 全局覆盖的四个富文本与场景版一致（200 / 200 / 150 / 120）；
// 智能承接的生成要求 / 表达风格 / 内容约束没有 maxlength，页面规则是 1000。
// 两个「智能提示词」页面不校验长度，max 记为 null（不拦）。
//
// 不碰 DOM、不碰 chrome.*：内容脚本、MCP 服务器和 node 测试共用。

(function (root) {
  'use strict';

  // 配置模式（页面上的「普通 / 专家」开关；页面脚本 js/23.*.chunk.js，2026-12-11 确认）。
  const CONFIG_MODES = Object.freeze([
    Object.freeze({ value: 'STANDARD', label: '普通' }),
    Object.freeze({ value: 'EXPERT', label: '专家' }),
  ]);
  // FAQ 命中时的回复策略（页面脚本，2026-12-16 确认）。
  const FAQ_ANSWER_STRATEGIES = Object.freeze([
    Object.freeze({ value: 'ORIGINAL', label: '直接返回FAQ答案' }),
    Object.freeze({ value: 'AUTO_REWRITE', label: '模型改写' }),
  ]);

  const SCENE_FIELDS = Object.freeze(
    [
      { id: 'sceneName', label: '场景名称', kind: 'input', max: 20 },
      { id: 'entryIntentDesc', label: '场景意图', kind: 'textarea', max: 500 },
      { id: 'completionGoalDesc', label: '场景目标', kind: 'textarea', max: 500 },
      { id: 'promptConfig_processFlow', label: '处理流程', kind: 'rich', max: 4000 },
      { id: 'promptConfig_systemPrompt', label: '专家 Prompt', kind: 'textarea', max: 20000 },
      { id: 'promptConfig_roleExtension', label: '场景职责', kind: 'rich', max: 50 },
      { id: 'promptConfig_boundaryConditions', label: '边界条件', kind: 'rich', max: 500 },
      { id: 'promptConfig_knowledge', label: '场景知识', kind: 'textarea', max: 20000 },
      { id: 'promptConfig_dialoguePrinciples', label: '对话原则', kind: 'rich', max: 200 },
      { id: 'promptConfig_expressionConstraints', label: '表达约束', kind: 'rich', max: 200 },
      { id: 'promptConfig_emotionGuide', label: '情绪安抚', kind: 'rich', max: 150 },
      { id: 'completionConfig_completeTextPolicy', label: '完成话术策略', kind: 'rich', max: 120 },
      { id: 'promptConfig_operatorExamples', label: '正例', kind: 'textarea', max: 500 },
      { id: 'promptConfig_operatorAntiExamples', label: '反例', kind: 'textarea', max: 500 },
    ].map((item) => Object.freeze(item)),
  );

  // 只存在于接口里、页面上是列表控件的字段：跨场景读写用，不参与当前页面表单写入。
  // 规则来自页面脚本（2026-12-07，见 .agent/research/FINDINGS.md 的「标签 / 列表类字段」）：
  // - 完成条件：至少 1 条，页面最多给 6 条，每条 ≤ 40 字
  // - 场景红线 / 全局红线：最多 6 条，每条 ≤ 30 字，可以 0 条
  // - 转人工条件：最多 5 组，每组 1 ~ 10 条，每条 ≤ 40 字
  // - 意图调教：最多 10 条，用户输入 / 原因各 ≤ 100 字
  // max 是「每条」的上限；文本格式和校验在 src/lib/mcp-list.js。
  const SCENE_API_FIELDS = Object.freeze(
    [
      { id: 'completionConfig_criteria', label: '完成条件', kind: 'list', max: 40, minItems: 1, maxItems: 6 },
      { id: 'promptConfig_redLines', label: '场景红线', kind: 'list', max: 30, minItems: 0, maxItems: 6 },
      { id: 'completionConfig_handoffRuleGroups', label: '转人工条件', kind: 'groups', max: 40, maxGroups: 5, minConditions: 1, maxConditions: 10 },
      // 配置模式（页面上的「普通 / 专家」开关）、场景启用、场景级转人工方式、采集变量（页面脚本，2026-12-11 确认）。
      { id: 'configMode', label: '配置模式', kind: 'select', options: CONFIG_MODES },
      { id: 'enabled', label: '场景启用', kind: 'switch' },
      { id: 'completionConfig_transferType', label: '转人工方式', kind: 'transfer' },
      { id: 'slotsConfig_slots', label: '采集变量', kind: 'slots' },
      // FAQ 知识库（页面「关联知识 → FAQ知识库」，页面脚本 js/23.*.chunk.js，2026-12-16 确认）：
      // 开关、选中的 FAQ 库 id、命中后的回复策略、命中置信度 95~100、候选 FAQ 数量 1~10、兜底候选最低置信度 40~94。
      { id: 'faqConfig_enabled', label: '启用 FAQ 知识库', kind: 'switch' },
      { id: 'faqConfig_categoryIds', label: 'FAQ 库', kind: 'idList' },
      { id: 'faqConfig_answerStrategy', label: 'FAQ 命中时回复策略', kind: 'select', options: FAQ_ANSWER_STRATEGIES },
      { id: 'faqConfig_scoreThreshold', label: 'FAQ 命中置信度', kind: 'number', min: 95, max: 100 },
      { id: 'faqConfig_fallbackTopK', label: '候选 FAQ 数量', kind: 'number', min: 1, max: 10 },
      { id: 'faqConfig_fallbackMinScore', label: '兜底候选最低置信度', kind: 'number', min: 40, max: 94 },
    ].map((item) => Object.freeze(item)),
  );

  // 页面上的两张卡片选择（不是下拉框，也没有 id）：HANDOFF 转接人工 / HANGUP 挂断通话。
  // 选项来自页面脚本 js/23.*.chunk.js（2026-12-11 确认）。
  const ACTION_OPTIONS = Object.freeze([
    Object.freeze({ value: 'HANDOFF', label: '转接人工' }),
    Object.freeze({ value: 'HANGUP', label: '挂断通话' }),
  ]);

  // 沉默提醒方式（单选）和承接语模式（页面脚本 js/23.*.chunk.js，2026-12-11 确认）。
  const REMINDER_MODES = Object.freeze([
    Object.freeze({ value: 'FIXED', label: '固定话术' }),
    Object.freeze({ value: 'INTELLIGENT', label: '智能生成' }),
  ]);
  const BRIDGE_MODES = Object.freeze([
    Object.freeze({ value: 'SYSTEM', label: '系统默认' }),
    Object.freeze({ value: 'CUSTOM', label: '自定义' }),
  ]);

  const GLOBAL_API_FIELDS = Object.freeze(
    [
      { id: 'roleAndStyle_globalRedLines', label: '全局红线', kind: 'list', max: 30, minItems: 0, maxItems: 6 },
      { id: 'intentExamples_examples', label: '意图调教', kind: 'examples', max: 100, maxItems: 10 },
      // 页面上的三个数字输入框（InputNumber）；范围来自页面脚本 js/23.*.chunk.js（2026-12-11 确认）。
      { id: 'fallback_maxRounds', label: '兜底触发轮数', kind: 'number', min: 1, max: 10 },
      { id: 'silenceReminder_intervalSec', label: '沉默触发间隔（秒）', kind: 'number', min: 1, max: 60 },
      { id: 'silenceReminder_maxCount', label: '沉默最大提醒次数', kind: 'number', min: 1, max: 5 },
      { id: 'fallback_action', label: '兜底动作', kind: 'select', options: ACTION_OPTIONS },
      { id: 'silenceReminder_exceedAction', label: '沉默超限动作', kind: 'select', options: ACTION_OPTIONS },
      { id: 'silenceReminder_reminderMode', label: '沉默提醒方式', kind: 'select', options: REMINDER_MODES },
      // 承接语：开关、模式、智能承接开关、固定承接组（组 ID / 组名 / 用途 / 话术列表）。
      { id: 'roleAndStyle_bridge_enabled', label: '启用承接语', kind: 'switch' },
      { id: 'roleAndStyle_bridge_mode', label: '承接语模式', kind: 'select', options: BRIDGE_MODES },
      { id: 'roleAndStyle_bridge_strategy_intelligentEnabled', label: '启用智能承接', kind: 'switch' },
      { id: 'roleAndStyle_bridge_strategy_fixedGroups', label: '固定承接组', kind: 'fixedGroups' },
    ].map((item) => Object.freeze(item)),
  );

  const GLOBAL_FIELDS = Object.freeze(
    [
      { id: 'roleAndStyle_name', label: '角色名称', kind: 'input', max: 30 },
      { id: 'roleAndStyle_styleDesc', label: '话术风格', kind: 'textarea', max: 60 },
      { id: 'greeting', label: '开场白话术', kind: 'textarea', max: 500 },
      { id: 'fallback_firstTokenTimeoutText', label: '模型异常兜底话术', kind: 'textarea', max: 200 },
      { id: 'fallback_handoffText', label: '转人工话术', kind: 'input', max: 60 },
      { id: 'fallback_hangupText', label: '挂断话术', kind: 'input', max: 60 },
      { id: 'silenceReminder_texts_0', label: '沉默提醒话术', kind: 'input', max: 40 },
      { id: 'silenceReminder_exceedText', label: '沉默超限话术', kind: 'input', max: 60 },
      { id: 'silenceReminder_intelligentPrompt', label: '沉默提醒智能提示词', kind: 'textarea', max: null },
      { id: 'silenceReminder_exceedIntelligentPrompt', label: '沉默超时智能提示词', kind: 'textarea', max: null },
      { id: 'satisfactionSurvey_inviteText', label: '满意度评价话术', kind: 'textarea', max: 500 },
      { id: 'roleAndStyle_dialoguePrinciples', label: '对话原则', kind: 'rich', max: 200 },
      { id: 'roleAndStyle_expressionConstraints', label: '表达约束', kind: 'rich', max: 200 },
      { id: 'roleAndStyle_emotionGuide', label: '情绪基线', kind: 'rich', max: 150 },
      { id: 'roleAndStyle_completeTextPolicy', label: '完成话术策略', kind: 'rich', max: 120 },
      { id: 'roleAndStyle_bridge_strategy_fallbackText', label: '兜底承接语', kind: 'input', max: 20 },
      { id: 'roleAndStyle_bridge_custom_normal_requirements', label: '生成要求（常规）', kind: 'textarea', max: 1000 },
      { id: 'roleAndStyle_bridge_custom_normal_style', label: '表达风格（常规）', kind: 'textarea', max: 1000 },
      { id: 'roleAndStyle_bridge_custom_normal_constraints', label: '内容约束（常规）', kind: 'textarea', max: 1000 },
      { id: 'roleAndStyle_bridge_custom_rich_requirements', label: '生成要求（富文本）', kind: 'textarea', max: 1000 },
      { id: 'roleAndStyle_bridge_custom_rich_style', label: '表达风格（富文本）', kind: 'textarea', max: 1000 },
      { id: 'roleAndStyle_bridge_custom_rich_constraints', label: '内容约束（富文本）', kind: 'textarea', max: 1000 },
    ].map((item) => Object.freeze(item)),
  );

  const normalize = (text) => String(text === null || text === undefined ? '' : text).replace(/\s+/g, '').toLowerCase();

  function indexOf(fields) {
    const byId = new Map();
    const byLabel = new Map();
    for (const field of fields) {
      byId.set(field.id, field);
      byLabel.set(normalize(field.label), field);
    }
    return { byId, byLabel };
  }

  const INDEXES = Object.freeze({
    scene: Object.freeze(indexOf(SCENE_FIELDS)),
    global: Object.freeze(indexOf(GLOBAL_FIELDS)),
    sceneApi: Object.freeze(indexOf(SCENE_API_FIELDS)),
    globalApi: Object.freeze(indexOf(GLOBAL_API_FIELDS)),
  });

  /**
   * 字段 id → 配置对象里的路径：按 _ 切开，纯数字的段当数组下标。
   * promptConfig_processFlow → ['promptConfig','processFlow']；
   * silenceReminder_texts_0 → ['silenceReminder','texts',0]。
   */
  function pathOf(id) {
    return String(id === null || id === undefined ? '' : id)
      .split('_')
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  }

  /** 当前目标对应的字段表：'scene'（默认）或 'global'。 */
  function tableFor(target) {
    return target === 'global' ? GLOBAL_FIELDS : SCENE_FIELDS;
  }

  /** 字段 id 或中文名 → 字段定义；认不出来返回 null。「专家 Prompt」的空格不敏感。 */
  function resolve(input, target) {
    const key = String(input === null || input === undefined ? '' : input).trim();
    if (!key) return null;
    const index = INDEXES[target === 'global' ? 'global' : 'scene'];
    return index.byId.get(key) || index.byLabel.get(normalize(key)) || null;
  }

  /** 不区分目标，两套表里任一个认出来就算数（服务器只用它做「字段名不认识」的早检查）。 */
  function resolveAny(input) {
    return resolve(input, 'scene') || resolve(input, 'global') || resolveSceneApi(input) || resolveGlobalApi(input);
  }

  /** 跨场景接口用的字段：14 个文本字段 + 列表类（完成条件、场景红线、转人工条件）。 */
  function resolveSceneApi(input) {
    const key = String(input === null || input === undefined ? '' : input).trim();
    if (!key) return null;
    return INDEXES.scene.byId.get(key) || INDEXES.scene.byLabel.get(normalize(key)) || INDEXES.sceneApi.byId.get(key) || INDEXES.sceneApi.byLabel.get(normalize(key)) || null;
  }

  /** 全局配置接口用的字段：22 个文本字段 + 列表类（全局红线、意图调教）+ 三个数字 + 两个选择。 */
  function resolveGlobalApi(input) {
    const key = String(input === null || input === undefined ? '' : input).trim();
    if (!key) return null;
    return INDEXES.global.byId.get(key) || INDEXES.global.byLabel.get(normalize(key)) || INDEXES.globalApi.byId.get(key) || INDEXES.globalApi.byLabel.get(normalize(key)) || null;
  }

  function labelOf(id, target) {
    const fields = tableFor(target);
    for (const field of fields) if (field.id === id) return field.label;
    return id;
  }

  const api = {
    SCENE_FIELDS,
    SCENE_API_FIELDS,
    GLOBAL_FIELDS,
    GLOBAL_API_FIELDS,
    FIELDS: SCENE_FIELDS,
    tableFor,
    resolve,
    resolveAny,
    resolveSceneApi,
    resolveGlobalApi,
    pathOf,
    labelOf,
    normalize,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpFields = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
