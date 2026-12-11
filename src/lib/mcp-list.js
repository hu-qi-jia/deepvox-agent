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

  const LIST_KINDS = Object.freeze(['list', 'groups', 'examples', 'fixedGroups', 'transfer', 'slots', 'switch', 'select', 'number']);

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

  // ---- fixedGroups：固定承接组（全局配置 → 承接语）----
  //
  //   ## 固定承接组
  //   ### 承接组 1：general 通用对话承接
  //   用途：用户补充或说明情况，需要短暂等待正式答复。
  //   话术：您说的情况我了解了。
  //   话术：请稍等一下。
  //
  // 组 ID 自己起（字母、数字、下划线、连字符），不能重复；通用对话承接组的 ID 固定是 general。

  const GENERAL_GROUP_ID = 'general';
  const FIXED_GROUP_LIMITS = Object.freeze({ maxGroups: 255, name: 20, phrase: 20 });

  /** 接口返回的固定承接组 → 统一形态。 */
  function normalizeFixedGroups(raw) {
    return (Array.isArray(raw) ? raw : [])
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        groupId: str(item.groupId).trim(),
        name: str(item.name).trim(),
        purpose: str(item.purpose),
        phrases: (Array.isArray(item.phrases) ? item.phrases : []).map((phrase) => str(phrase)),
      }));
  }

  function fixedGroupsToText(groups) {
    return normalizeFixedGroups(groups)
      .map((group, index) =>
        [`### 承接组 ${index + 1}：${group.groupId} ${group.name}`.replace(/\s+$/, ''), `用途：${group.purpose}`]
          .concat(group.phrases.map((phrase) => `话术：${phrase}`))
          .join('\n'),
      )
      .join('\n\n');
  }

  /**
   * 正文 → 固定承接组。解析是严格的：看不懂的行直接报错，不猜。
   * @returns {{ groups: Array, error: string }}
   */
  function textToFixedGroups(text) {
    const lines = str(text).replace(/\r\n/g, '\n').split('\n');
    const groups = [];
    let current = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const head = /^###\s*承接组\s*\d+\s*[：:]\s*(.*)$/.exec(line);
      if (head) {
        const parts = /^(\S+)\s*(.*)$/.exec(head[1].trim());
        if (!parts) return { groups: [], error: `固定承接组：第 ${i + 1} 行要写成「### 承接组 N：组ID 组名称」` };
        current = { groupId: parts[1], name: parts[2].trim(), purpose: '', phrases: [] };
        groups.push(current);
        continue;
      }
      const purpose = /^用途[：:]\s*(.*)$/.exec(line);
      const phrase = /^话术[：:]\s*(.*)$/.exec(line);
      if (!purpose && !phrase) {
        return {
          groups: [],
          error: `固定承接组：第 ${i + 1} 行看不懂「${clip(line)}」。每组先写「### 承接组 N：组ID 组名称」，再写「用途：」「话术：」`,
        };
      }
      if (!current) return { groups: [], error: `固定承接组：第 ${i + 1} 行前面没有「### 承接组 N：组ID 组名称」` };
      if (purpose) current.purpose = purpose[1].trim();
      else current.phrases.push(phrase[1].trim());
    }
    return { groups, error: '' };
  }

  // ---- switch：开关（启用承接语、启用智能承接、场景启用）----

  /** 开 / 关、是 / 否、true / false、1 / 0 → 布尔；认不出来返回 null。 */
  function switchValue(value) {
    if (typeof value === 'boolean') return value;
    if (value === null || value === undefined) return null;
    const text = str(value).trim();
    if (/^(true|1|是|开|启用)$/i.test(text)) return true;
    if (/^(false|0|否|关|停用)$/i.test(text)) return false;
    return null;
  }

  // ---- transfer：单个转人工方式（场景级）----
  // 正文就一行，写法和条件组头部一样：客服 张三（12345）/ 客服组 售后组 / IVR 总部 / 默认路由 / 默认全局。

  /** @param nameOf (transferType, targetId) → 页面下拉框里显示的名字；读不到时只写 id */
  function transferToText(type, targetId, nameOf) {
    const info = transferType(type) || transferType(10);
    if (!info.needsTarget) return info.label;
    const id = str(targetId).trim();
    if (!id) return info.label;
    const name = typeof nameOf === 'function' ? str(nameOf(info.value, id)).trim() : '';
    return name ? `${info.label} ${name}（${id}）` : `${info.label} ${id}`;
  }

  // ---- slots：采集变量（场景配置 → 高级配置 → 变量采集）----
  //
  //   ## 采集变量
  //   ### 采集变量 1：设备名称（13778）
  //   是否必填：是
  //   分段采集：否
  //   提取说明：说明 AI 应如何从用户表达中识别该变量
  //   收集策略：什么情况下需要主动追问
  //   正例：我家的豆浆机
  //   反例：豆浆机坏了
  //
  // 绑定变量先按「名称或 id」收下，由内容脚本拿变量清单换成 id。

  const SLOT_LIMITS = Object.freeze({ extractDesc: 200, collectDesc: 300, example: 50 });

  /** 接口返回的采集变量 → 统一形态。 */
  function normalizeSlots(raw) {
    return (Array.isArray(raw) ? raw : [])
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        variableId: item.variableId === null || item.variableId === undefined ? '' : String(item.variableId).trim(),
        required: item.required === true || item.required === 1,
        collectMode: item.collectMode === true || item.collectMode === 1,
        extractDesc: str(item.extractDesc),
        collectDesc: str(item.collectDesc),
        positiveExamples: (Array.isArray(item.positiveExamples) ? item.positiveExamples : []).map((entry) => str(entry)),
        negativeExamples: (Array.isArray(item.negativeExamples) ? item.negativeExamples : []).map((entry) => str(entry)),
      }));
  }

  /** @param nameOf (variableId) → 变量名；读不到就只写 id */
  function slotsToText(slots, nameOf) {
    return normalizeSlots(slots)
      .map((slot, index) => {
        const id = slot.variableId;
        const name = id && typeof nameOf === 'function' ? str(nameOf(id)).trim() : '';
        const lines = [
          `### 采集变量 ${index + 1}：${name ? `${name}（${id}）` : id}`,
          `是否必填：${slot.required ? '是' : '否'}`,
          `分段采集：${slot.collectMode ? '是' : '否'}`,
        ];
        if (slot.extractDesc) lines.push(`提取说明：${slot.extractDesc}`);
        if (slot.collectDesc) lines.push(`收集策略：${slot.collectDesc}`);
        slot.positiveExamples.forEach((entry) => lines.push(`正例：${entry}`));
        slot.negativeExamples.forEach((entry) => lines.push(`反例：${entry}`));
        return lines.join('\n');
      })
      .join('\n\n');
  }

  /**
   * 正文 → 采集变量。解析是严格的：看不懂的行直接报错，不猜。
   * @returns {{ slots: Array, error: string }}
   */
  function textToSlots(text) {
    const lines = str(text).replace(/\r\n/g, '\n').split('\n');
    const slots = [];
    let current = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const head = /^###\s*采集变量\s*\d+\s*[：:]\s*(.*)$/.exec(line);
      if (head) {
        const rest = head[1].trim();
        if (!rest) return { slots: [], error: `采集变量：第 ${i + 1} 行要写成「### 采集变量 N：变量名称或 id」` };
        const withId = /^(.*?)[（(](\d+)[）)]\s*$/.exec(rest);
        current = {
          variableRef: withId ? withId[1].trim() : rest,
          variableId: withId ? withId[2] : /^\d+$/.test(rest) ? rest : '',
          required: false,
          collectMode: false,
          extractDesc: '',
          collectDesc: '',
          positiveExamples: [],
          negativeExamples: [],
        };
        slots.push(current);
        continue;
      }
      const required = /^是否必填[：:]\s*(.*)$/.exec(line);
      const collect = /^分段采集[：:]\s*(.*)$/.exec(line);
      const extract = /^提取说明[：:]\s*(.*)$/.exec(line);
      const strategy = /^收集策略[：:]\s*(.*)$/.exec(line);
      const positive = /^正例[：:]\s*(.*)$/.exec(line);
      const negative = /^反例[：:]\s*(.*)$/.exec(line);
      if (!required && !collect && !extract && !strategy && !positive && !negative) {
        return {
          slots: [],
          error: `采集变量：第 ${i + 1} 行看不懂「${clip(line)}」。每项先写「### 采集变量 N：变量名称或 id」，再写「是否必填：」「分段采集：」「提取说明：」「收集策略：」「正例：」「反例：」`,
        };
      }
      if (!current) return { slots: [], error: `采集变量：第 ${i + 1} 行前面没有「### 采集变量 N：变量名称或 id」` };
      if (required || collect) {
        const value = switchValue((required || collect)[1]);
        if (value === null) return { slots: [], error: `采集变量：第 ${i + 1} 行只能填 是 或 否` };
        if (required) current.required = value;
        else current.collectMode = value;
      } else if (extract) current.extractDesc = extract[1].trim();
      else if (strategy) current.collectDesc = strategy[1].trim();
      else if (positive) current.positiveExamples.push(positive[1].trim());
      else current.negativeExamples.push(negative[1].trim());
    }
    return { slots, error: '' };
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

  /**
   * 固定承接组按页面规则校验（2026-12-11 从页面脚本确认）：
   * 1 ~ 255 组；组 ID 非空不重复；必须且只能有一个 general 组；组名非空、≤ 20 字、不重复；
   * 用途说明非空；话术至少 1 条，每条非空、≤ 20 字。
   */
  function checkFixedGroups(field, groups) {
    const label = (field && field.label) || '固定承接组';
    const list = Array.isArray(groups) ? groups : [];
    if (list.length < 1) return `${label}：至少保留一个固定承接组`;
    if (list.length > FIXED_GROUP_LIMITS.maxGroups) {
      return `${label}：最多 ${FIXED_GROUP_LIMITS.maxGroups} 个固定承接组，现在 ${list.length} 个`;
    }
    const ids = new Set();
    const names = new Set();
    let general = 0;
    for (let g = 0; g < list.length; g += 1) {
      const group = list[g];
      const name = `${label}：第 ${g + 1} 组`;
      const id = str(group.groupId).trim();
      if (!id) return `${name}的组 ID 是空的`;
      if (ids.has(id)) return `${name}的组 ID「${id}」重复了`;
      ids.add(id);
      if (id === GENERAL_GROUP_ID) general += 1;
      const groupName = str(group.name).trim();
      if (!groupName) return `${name}缺少组名称`;
      if (groupName.length > FIXED_GROUP_LIMITS.name) {
        return `${name}的组名称最多 ${FIXED_GROUP_LIMITS.name} 个字符，现在 ${groupName.length} 个`;
      }
      if (names.has(groupName)) return `${name}的组名称「${groupName}」重复了`;
      names.add(groupName);
      if (!str(group.purpose).trim()) return `${name}缺少用途说明`;
      const phrases = Array.isArray(group.phrases) ? group.phrases : [];
      if (phrases.length < 1) return `${name}至少保留一条固定话术`;
      for (let p = 0; p < phrases.length; p += 1) {
        const phrase = str(phrases[p]);
        if (!phrase.trim()) return `${name}第 ${p + 1} 条固定话术是空的`;
        if (phrase.length > FIXED_GROUP_LIMITS.phrase) {
          return `${name}第 ${p + 1} 条固定话术最多 ${FIXED_GROUP_LIMITS.phrase} 个字符，现在 ${phrase.length} 个`;
        }
      }
    }
    if (general !== 1) return `${label}：必须保留唯一一个组 ID 为 general 的通用对话承接组（现在 ${general} 个）`;
    return '';
  }

  /**
   * 采集变量按页面规则校验（2026-12-11 从页面脚本确认）：绑定变量必填；
   * 提取说明 ≤ 200 字、收集策略 ≤ 300 字、正例 / 反例每条非空且 ≤ 50 字。
   */
  function checkSlots(field, slots) {
    const label = (field && field.label) || '采集变量';
    const list = Array.isArray(slots) ? slots : [];
    for (let i = 0; i < list.length; i += 1) {
      const slot = list[i];
      const name = `${label}：第 ${i + 1} 项`;
      if (!str(slot.variableId).trim()) return `${name}没有绑定变量`;
      if (str(slot.extractDesc).length > SLOT_LIMITS.extractDesc) {
        return `${name}的提取说明最多 ${SLOT_LIMITS.extractDesc} 个字符，现在 ${str(slot.extractDesc).length} 个`;
      }
      if (str(slot.collectDesc).length > SLOT_LIMITS.collectDesc) {
        return `${name}的收集策略最多 ${SLOT_LIMITS.collectDesc} 个字符，现在 ${str(slot.collectDesc).length} 个`;
      }
      for (const key of ['positiveExamples', 'negativeExamples']) {
        const examples = Array.isArray(slot[key]) ? slot[key] : [];
        const kind = key === 'positiveExamples' ? '正例' : '反例';
        for (let j = 0; j < examples.length; j += 1) {
          const example = str(examples[j]);
          if (!example.trim()) return `${name}第 ${j + 1} 条${kind}是空的`;
          if (example.length > SLOT_LIMITS.example) {
            return `${name}第 ${j + 1} 条${kind}最多 ${SLOT_LIMITS.example} 个字符，现在 ${example.length} 个`;
          }
        }
      }
    }
    return '';
  }

  /** 回读核对用：两边都规整后再比（接口会省掉值为 null 的键）。 */
  function sameGroups(a, b) {
    return JSON.stringify(normalizeGroups(a)) === JSON.stringify(normalizeGroups(b));
  }

  function sameFixedGroups(a, b) {
    return JSON.stringify(normalizeFixedGroups(a)) === JSON.stringify(normalizeFixedGroups(b));
  }

  function sameSlots(a, b) {
    return JSON.stringify(normalizeSlots(a)) === JSON.stringify(normalizeSlots(b));
  }

  /** 转接对象：接口可能省略这个键，也可能是 null，两者都算「没有」。 */
  function sameTransferTarget(actual, expected) {
    const left = str(actual).trim();
    const right = str(expected).trim();
    return left === right;
  }

  const api = {
    TRANSFER_TYPES,
    LIST_KINDS,
    isListKind,
    transferType,
    transferTypeByLabel,
    parseTransfer,
    transferToText,
    listToText,
    textToList,
    normalizeGroups,
    groupsToText,
    textToGroups,
    normalizeExamples,
    examplesToText,
    textToExamples,
    normalizeFixedGroups,
    fixedGroupsToText,
    textToFixedGroups,
    normalizeSlots,
    slotsToText,
    textToSlots,
    switchValue,
    checkList,
    checkGroups,
    checkExamples,
    checkFixedGroups,
    checkSlots,
    sameGroups,
    sameFixedGroups,
    sameSlots,
    sameTransferTarget,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpList = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
