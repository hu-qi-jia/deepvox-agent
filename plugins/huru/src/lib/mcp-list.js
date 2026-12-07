// 纯函数：标签 / 列表类字段的文本格式、解析与校验。
//
// 页面上这些字段是「先输入、再点添加」的控件（见 .agent/research/FINDINGS.md 的
// 「标签 / 列表类字段」），接口里是普通数组：
// - list     字符串数组，一行一条：完成条件、场景红线、全局红线
// - groups   转人工条件组：[{ transferType, transferTargetId, conditions: 字符串[] }]
// - examples 意图调教示例：[{ input, intent, reason }]
//
// 版本文件里每个字段是一个 ## 小节，正文格式由这里定：
//
//   ## 场景红线
//   不得编造商务经理姓名或电话。
//   未匹配时不得编造处理方案。
//
//   ## 转人工条件
//   ### 条件组 1：默认全局
//   条件：用户明确表示需要转人工
//
//   ### 条件组 2：客服 张三（12345）
//   条件：用户投诉
//
//   ## 意图调教
//   ### 示例 1
//   用户输入：我想买豆浆机
//   命中场景：机型推荐
//   原因：表达购买意图
//
// 解析是严格的：看不懂的行直接报错，不猜。转接对象和命中场景先按「名字或 id」收下，
// 由内容脚本拿页面接口的清单换成 id（见 src/content/mcp-tools.js）。
//
// 不碰 DOM、不碰 chrome.*：内容脚本、MCP 服务器和 node 测试共用。

(function (root) {
  'use strict';

  /** 转人工方式：页面下拉框里的名字 ↔ 接口里的数字（2026-12-07 从页面脚本确认）。 */
  const TRANSFER_TYPES = Object.freeze(
    [
      { value: 0, label: '客服', needsTarget: true },
      { value: 1, label: '客服组', needsTarget: true },
      { value: 2, label: '默认路由', needsTarget: false },
      { value: 3, label: 'IVR', needsTarget: true },
      { value: 10, label: '默认全局', needsTarget: false },
    ].map((item) => Object.freeze(item)),
  );

  const LIST_KINDS = Object.freeze(['list', 'groups', 'examples']);

  const str = (value) => (value === null || value === undefined ? '' : String(value));

  function transferType(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return TRANSFER_TYPES.find((item) => item.value === number) || null;
  }

  function transferTypeByLabel(label) {
    return TRANSFER_TYPES.find((item) => item.label === str(label).trim()) || null;
  }

  function isListKind(kind) {
    return LIST_KINDS.indexOf(kind) >= 0;
  }

  // ---- list：一行一条 ----

  function listToText(items) {
    return (Array.isArray(items) ? items : []).map((item) => str(item)).join('\n');
  }

  /** 一行一条：去掉首尾空格，空行丢掉（页面不允许空条目）。 */
  function textToList(text) {
    return str(text)
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  // ---- groups：转人工条件组 ----

  /** 接口返回的组 → 统一形态；和页面自己的读取 / 保存规整一致。 */
  function normalizeGroups(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item === 'object')
      .map((item) => {
        const type = transferType(item.transferType) || transferType(10);
        const conditions = Array.isArray(item.conditions) ? item.conditions.map((entry) => str(entry)) : [];
        const target = type.needsTarget ? str(item.transferTargetId).trim() : '';
        return { transferType: type.value, transferTargetId: target || null, conditions };
      });
  }

  /**
   * @param nameOf (transferType, targetId) → 页面下拉框里显示的名字；读不到时返回空串
   */
  function groupsToText(groups, nameOf) {
    return normalizeGroups(groups)
      .map((group, index) => {
        const type = transferType(group.transferType);
        let head = `### 条件组 ${index + 1}：${type.label}`;
        if (group.transferTargetId !== null) {
          const name = typeof nameOf === 'function' ? str(nameOf(type.value, group.transferTargetId)).trim() : '';
          head += name ? ` ${name}（${group.transferTargetId}）` : ` ${group.transferTargetId}`;
        }
        return [head].concat(group.conditions.map((item) => `条件：${item}`)).join('\n');
      })
      .join('\n\n');
  }

  const clip = (text) => {
    const value = str(text);
    return value.length > 24 ? `${value.slice(0, 24)}…` : value;
  };

  /** 「客服 张三（12345）」→「客服」+ 名字 + id；「默认全局」后面不能带对象。 */
  function parseTransfer(rest) {
    const match = /^(客服组|客服|默认路由|默认全局|IVR)(?:\s+(.*))?$/.exec(rest);
    if (!match) {
      return { error: `的转人工方式「${clip(rest)}」不认识（客服 / 客服组 / 默认路由 / IVR / 默认全局）` };
    }
    const type = transferTypeByLabel(match[1]);
    const target = str(match[2]).trim();
    if (!type.needsTarget) {
      if (target) return { error: `「${type.label}」后面不需要写转接对象` };
      return { label: type.label, name: '', id: '' };
    }
    if (!target) return { error: `「${type.label}」后面要写转接对象（名称或 id）` };
    const withId = /^(.*?)[（(](\d+)[）)]\s*$/.exec(target);
    if (withId) return { label: type.label, name: withId[1].trim(), id: withId[2] };
    if (/^\d+$/.test(target)) return { label: type.label, name: '', id: target };
    return { label: type.label, name: target, id: '' };
  }

  /**
   * 正文 → 组。transferType 暂存成中文名，targetName / targetId 留给内容脚本解析。
   * @returns {{ groups: Array, error: string }}
   */
  function textToGroups(text) {
    const lines = str(text).replace(/\r\n/g, '\n').split('\n');
    const groups = [];
    let current = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const head = /^###\s*条件组\s*\d+\s*[：:]\s*(.*)$/.exec(line);
      if (head) {
        const parsed = parseTransfer(head[1].trim());
        if (parsed.error) return { groups: [], error: `转人工条件：第 ${i + 1} 行${parsed.error}` };
        current = { transferType: parsed.label, targetName: parsed.name, targetId: parsed.id, conditions: [] };
        groups.push(current);
        continue;
      }
      const condition = /^条件[：:]\s*(.*)$/.exec(line);
      if (condition) {
        if (!current) {
          return { groups: [], error: `转人工条件：第 ${i + 1} 行的「条件：」前面没有「### 条件组 N：方式」` };
        }
        current.conditions.push(condition[1].trim());
        continue;
      }
      return {
        groups: [],
        error: `转人工条件：第 ${i + 1} 行看不懂「${clip(line)}」。每组先写「### 条件组 N：方式」，每条条件写「条件：内容」`,
      };
    }
    return { groups, error: '' };
  }

  // ---- examples：意图调教示例 ----

  function normalizeExamples(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({ input: str(item.input), intent: str(item.intent), reason: str(item.reason) }));
  }

  /**
   * @param sceneNameOf (sceneId) → 场景名；场景被删或读不到时返回空串，正文里就写 id
   */
  function examplesToText(examples, sceneNameOf) {
    return normalizeExamples(examples)
      .map((item, index) => {
        const name = typeof sceneNameOf === 'function' ? str(sceneNameOf(item.intent)).trim() : '';
        return [
          `### 示例 ${index + 1}`,
          `用户输入：${item.input}`,
          `命中场景：${name || item.intent}`,
          `原因：${item.reason}`,
        ].join('\n');
      })
      .join('\n\n');
  }

  /**
   * 正文 → 示例。intent 暂存成「场景名或场景 id」，由内容脚本换成 sceneId。
   * @returns {{ examples: Array, error: string }}
   */
  function textToExamples(text) {
    const lines = str(text).replace(/\r\n/g, '\n').split('\n');
    const examples = [];
    let current = null;
    const set = (key, value) => {
      current[key] = value.trim();
    };
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (/^###\s*示例\s*\d+\s*$/.test(line)) {
        current = { input: '', intent: '', reason: '' };
        examples.push(current);
        continue;
      }
      const input = /^用户输入[：:]\s*(.*)$/.exec(line);
      const intent = /^命中场景[：:]\s*(.*)$/.exec(line);
      const reason = /^原因[：:]\s*(.*)$/.exec(line);
      if (!input && !intent && !reason) {
        return {
          examples: [],
          error: `意图调教：第 ${i + 1} 行看不懂「${clip(line)}」。每条示例先写「### 示例 N」，再写「用户输入：」「命中场景：」「原因：」`,
        };
      }
      if (!current) {
        return { examples: [], error: `意图调教：第 ${i + 1} 行前面没有「### 示例 N」` };
      }
      if (input) set('input', input[1]);
      else if (intent) set('intent', intent[1]);
      else set('reason', reason[1]);
    }
    return { examples, error: '' };
  }

  // ---- 校验：规则来自页面脚本（条数、每条字数），由插件在写入前拦 ----

  const sizeOf = (value, count) => (typeof count === 'function' ? count(value) : str(value).length);

  /** @param field { label, max, minItems, maxItems }；count 用来数字数（富文本按页面的规则数） */
  function checkList(field, items, count) {
    const list = Array.isArray(items) ? items : [];
    if (list.length < (field.minItems || 0)) return `${field.label}：至少写一条`;
    if (field.maxItems && list.length > field.maxItems) {
      return `${field.label}：最多 ${field.maxItems} 条，现在 ${list.length} 条`;
    }
    for (let i = 0; i < list.length; i += 1) {
      const size = sizeOf(list[i], count);
      if (field.max !== null && field.max !== undefined && size > field.max) {
        return `${field.label}：第 ${i + 1} 条 ${size}/${field.max} 超出上限`;
      }
    }
    return '';
  }

  /** @param field { label, max, maxGroups, minConditions, maxConditions }；groups 已换成 id */
  function checkGroups(field, groups, count) {
    const list = Array.isArray(groups) ? groups : [];
    if (field.maxGroups && list.length > field.maxGroups) {
      return `${field.label}：最多 ${field.maxGroups} 个条件组，现在 ${list.length} 个`;
    }
    for (let g = 0; g < list.length; g += 1) {
      const group = list[g];
      const name = `${field.label}：第 ${g + 1} 组`;
      const type = transferType(group.transferType);
      if (!type) return `${name}的转人工方式不认识`;
      if (type.needsTarget && !str(group.transferTargetId).trim()) {
        return `${name}选了「${type.label}」，但没有转接对象`;
      }
      const conditions = Array.isArray(group.conditions) ? group.conditions : [];
      if (conditions.length < (field.minConditions || 0)) return `${name}至少需要 1 条条件`;
      if (field.maxConditions && conditions.length > field.maxConditions) {
        return `${name}最多 ${field.maxConditions} 条条件，现在 ${conditions.length} 条`;
      }
      for (let c = 0; c < conditions.length; c += 1) {
        if (!str(conditions[c]).trim()) return `${name}第 ${c + 1} 条条件是空的`;
        const size = sizeOf(conditions[c], count);
        if (field.max !== null && field.max !== undefined && size > field.max) {
          return `${name}第 ${c + 1} 条 ${size}/${field.max} 超出上限`;
        }
      }
    }
    return '';
  }

  /** @param field { label, max, maxItems }；examples 的 intent 已换成 sceneId */
  function checkExamples(field, examples) {
    const list = Array.isArray(examples) ? examples : [];
    if (field.maxItems && list.length > field.maxItems) {
      return `${field.label}：最多 ${field.maxItems} 条示例，现在 ${list.length} 条`;
    }
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const name = `${field.label}：第 ${i + 1} 条示例`;
      if (!str(item.input).trim()) return `${name}缺少用户输入`;
      if (str(item.input).length > field.max) return `${name}用户输入 ${str(item.input).length}/${field.max} 超出上限`;
      if (!str(item.intent).trim()) return `${name}缺少命中场景`;
      if (!str(item.reason).trim()) return `${name}缺少原因（发布前检查要求填写）`;
      if (str(item.reason).length > field.max) return `${name}原因 ${str(item.reason).length}/${field.max} 超出上限`;
    }
    return '';
  }

  /** 回读核对用：两边都规整后再比（接口会省掉值为 null 的键）。 */
  function sameGroups(a, b) {
    return JSON.stringify(normalizeGroups(a)) === JSON.stringify(normalizeGroups(b));
  }

  const api = {
    TRANSFER_TYPES,
    LIST_KINDS,
    isListKind,
    transferType,
    transferTypeByLabel,
    listToText,
    textToList,
    normalizeGroups,
    groupsToText,
    textToGroups,
    normalizeExamples,
    examplesToText,
    textToExamples,
    checkList,
    checkGroups,
    checkExamples,
    sameGroups,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpList = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
