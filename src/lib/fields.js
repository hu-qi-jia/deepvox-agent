// 字段定位与诊断：按控件 id 在页面上找到字段，并判断它是否处于预期状态。
//
// 页面里的两类控件（见 .agent/research/FINDINGS.md）：
// - 富文本编辑器：id 在 Quill 容器上，编辑区是容器里的 .ql-editor
// - 文本域：id 直接在 <textarea> 上
// 两者外面都包着 .ant-form-item（标签行 + 控件区），按钮要挂在标签行上。
//
// 分两层：
// - classifyField(probe)：纯函数，把探测结果判成状态，node 测试直接用
// - locateField / diagnose：读 DOM 的薄层，探测后交给 classifyField
//
// T3 挂按钮时复用 locateField；配置页的诊断用 diagnose。

(function (root) {
  'use strict';

  /** 已知字段：名称、控件类型、所在面板。kind 是页面改版后判断「结构变了」的依据。 */
  const KNOWN_FIELDS = Object.freeze({
    promptConfig_processFlow: { name: '处理流程', kind: 'rich', where: '基础配置' },
    promptConfig_knowledge: { name: '场景知识', kind: 'textarea', where: '高级配置 → 场景基线' },
    entryIntentDesc: { name: '场景意图', kind: 'textarea', where: '基础配置' },
    completionGoalDesc: { name: '场景目标', kind: 'textarea', where: '基础配置' },
    promptConfig_roleExtension: { name: '场景职责', kind: 'rich', where: '高级配置 → 场景基线' },
    promptConfig_boundaryConditions: { name: '边界条件', kind: 'rich', where: '高级配置 → 场景基线' },
    promptConfig_dialoguePrinciples: { name: '对话原则', kind: 'rich', where: '高级配置' },
    promptConfig_expressionConstraints: { name: '表达约束', kind: 'rich', where: '高级配置' },
    promptConfig_emotionGuide: { name: '情绪安抚', kind: 'rich', where: '高级配置' },
    completionConfig_completeTextPolicy: { name: '完成话术策略', kind: 'rich', where: '高级配置' },
    promptConfig_systemPrompt: { name: '专家 Prompt', kind: 'textarea', where: '基础配置（专家模式）' },
    promptConfig_operatorExamples: { name: '正例', kind: 'textarea', where: '高级配置' },
    promptConfig_operatorAntiExamples: { name: '反例', kind: 'textarea', where: '高级配置' },
  });

  const KIND_LABEL = Object.freeze({ rich: '富文本编辑器', textarea: '文本域', input: '输入框' });

  /** 已知字段返回中文名，未知字段返回 id 本身。 */
  function fieldLabel(id) {
    const known = KNOWN_FIELDS[id];
    return known ? known.name : id;
  }

  /**
   * 纯函数：把探测结果判成状态。
   * @param probe {{ exists, tagName?, hasEditor?, hasFormItem?, visible? }}
   * @param expectedKind 已知字段的预期控件类型（'rich' | 'textarea'），未知字段传 null
   * @returns {{ status: 'ok'|'hidden'|'missing'|'changed', kind: 'rich'|'textarea'|null, reason: string }}
   */
  function classifyField(probe, expectedKind) {
    if (!probe || !probe.exists) {
      return { status: 'missing', kind: null, reason: '页面上找不到这个 id' };
    }

    const kind = probe.hasEditor
      ? 'rich'
      : probe.tagName === 'TEXTAREA'
        ? 'textarea'
        : probe.tagName === 'INPUT'
          ? 'input'
          : null;
    if (!kind) {
      return { status: 'changed', kind: null, reason: '找到了元素，但它既不是富文本编辑器，也不是文本域或输入框' };
    }
    if (!probe.hasFormItem) {
      return { status: 'changed', kind, reason: '找不到表单项外壳（.ant-form-item），页面结构可能变了' };
    }
    if (expectedKind && expectedKind !== kind) {
      return {
        status: 'changed',
        kind,
        reason: `预期是${KIND_LABEL[expectedKind]}，实际是${KIND_LABEL[kind]}`,
      };
    }
    if (!probe.visible) {
      return { status: 'hidden', kind, reason: '字段所在的面板没有展开，展开后才会出现按钮' };
    }
    return { status: 'ok', kind, reason: '' };
  }

  function probeElement(el) {
    const item = typeof el.closest === 'function' ? el.closest('.ant-form-item') : null;
    const rect = item && typeof item.getBoundingClientRect === 'function' ? item.getBoundingClientRect() : null;
    return {
      exists: true,
      tagName: el.tagName || null,
      hasEditor: typeof el.querySelector === 'function' && !!el.querySelector('.ql-editor'),
      hasFormItem: !!item,
      visible: !!rect && rect.width > 0 && rect.height > 0,
    };
  }

  /**
   * 在文档里定位一个字段。返回里带 element / formItem（T3 挂按钮、T4 读写要用），
   * 不要直接发给配置页——发给配置页用 diagnose。
   */
  function locateField(doc, id) {
    const el = doc.getElementById(id);
    const known = KNOWN_FIELDS[id] || null;
    const result = classifyField(el ? probeElement(el) : { exists: false }, known ? known.kind : null);
    return {
      id,
      name: known ? known.name : id,
      where: known ? known.where : '',
      status: result.status,
      kind: result.kind,
      reason: result.reason,
      element: el,
      formItem: el && typeof el.closest === 'function' ? el.closest('.ant-form-item') : null,
    };
  }

  /** 给「未找到」补一句可能的原因。 */
  function explainMissing(field) {
    if (field.status !== 'missing') return field.reason;
    if (field.where) {
      return `${field.reason}。先确认「${field.where}」面板已展开；如果已展开仍找不到，说明页面已改版或字段 id 不对`;
    }
    return `${field.reason}。请确认字段 id 是否正确，或页面是否已改版`;
  }

  /** 生成可以发给配置页的诊断报告（纯数据，不含 DOM 引用）。 */
  function diagnose(doc, ids) {
    const list = Array.isArray(ids) ? ids : [];
    return {
      url: doc.location ? doc.location.href : '',
      fields: list.map((id) => {
        const field = locateField(doc, id);
        return {
          id: field.id,
          name: field.name,
          status: field.status,
          kind: field.kind,
          reason: explainMissing(field),
        };
      }),
    };
  }

  const api = {
    KNOWN_FIELDS,
    KIND_LABEL,
    fieldLabel,
    classifyField,
    locateField,
    diagnose,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptFields = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
