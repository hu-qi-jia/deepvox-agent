// Claude Code 直写用的字段表：场景表单里所有「单值文本」字段。
//
// 不含列表类控件（完成条件、场景红线、采集变量、意图调教、关联工具）——
// 那些是「一行一条、可增删」的结构，不是整段文本。
//
// 上限来自页面自己的表单规则（2026-12-05 从页面脚本确认）：
// knowledge / systemPrompt 20000，processFlow 4000，boundaryConditions 500，
// entryIntentDesc / completionGoalDesc 500，dialoguePrinciples / expressionConstraints 200，
// emotionGuide 150，completeTextPolicy 120，sceneName 20，roleExtension / 正例 / 反例 50。
//
// 不碰 DOM、不碰 chrome.*：内容脚本、MCP 服务器和 node 测试共用。

(function (root) {
  'use strict';

  const FIELDS = Object.freeze(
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
      { id: 'promptConfig_operatorExamples', label: '正例', kind: 'textarea', max: 50 },
      { id: 'promptConfig_operatorAntiExamples', label: '反例', kind: 'textarea', max: 50 },
    ].map((item) => Object.freeze(item)),
  );

  const byId = new Map(FIELDS.map((field) => [field.id, field]));
  const normalize = (text) => String(text === null || text === undefined ? '' : text).replace(/\s+/g, '').toLowerCase();
  const byLabel = new Map(FIELDS.map((field) => [normalize(field.label), field]));

  /** 字段 id 或中文名 → 字段定义；认不出来返回 null。「专家 Prompt」的空格不敏感。 */
  function resolve(input) {
    const key = String(input === null || input === undefined ? '' : input).trim();
    if (!key) return null;
    if (byId.has(key)) return byId.get(key);
    return byLabel.get(normalize(key)) || null;
  }

  function labelOf(id) {
    const field = byId.get(id);
    return field ? field.label : id;
  }

  const api = { FIELDS, resolve, labelOf, normalize };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpFields = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
