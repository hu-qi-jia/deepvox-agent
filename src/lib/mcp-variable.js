// 纯函数：变量（知识管理 → 变量）的新建 / 编辑校验和接口形态规整。
//
// 变量是账号级的：在知识管理里维护，所有机器人共用。接口在 /api/deepvox/console/variable/：
// - page   POST { pageNum, pageSize }            列表，返回 { total, list }
// - save   POST { enName, cnName, ... }          新建
// - edit   POST { id, enName, cnName, ... }      编辑
// - remove GET  ?id=                             删除
//
// 规则来自页面脚本（2026-12-11 抓取 app.*.js 里的变量表单）：
// - code（enName）：必填、只允许英文字母数字和部分符号、最多 20 字；编辑时不能改；系统预设变量不能改
// - 变量名称（cnName）：必填、最多 20 字
// - 描述（description）：最多 50 字
// - 变量类型（varType）：必填，字符（1）或数值（2）
// - 映射参数（mapFieldName）：最多 20 字，只能是英文、数字、特殊符号
// - 关联实体（relatedEntitySwitch）：开关；打开时必须选实体（entityId）
//
// 不碰 DOM、不碰 chrome.*：内容脚本、MCP 服务器和 node 测试共用。

(function (root) {
  'use strict';

  const VAR_TYPES = Object.freeze(
    [
      { value: 1, label: '字符' },
      { value: 2, label: '数值' },
    ].map((item) => Object.freeze(item)),
  );

  const CODE_PATTERN = /^[A-Za-z0-9!@#$%^&*_+\-=[\]{}|;:',./<>?`~]+$/;
  const MAP_PATTERN = /^[a-zA-Z0-9!@#$%^&*(),.?":{}|<>\[\]\\/;'\-_+=~]+$/;
  const LIMITS = Object.freeze({ code: 20, name: 20, description: 50, mapFieldName: 20 });

  const str = (value) => String(value === null || value === undefined ? '' : value);

  /** 变量类型：数字（1 / 2）或中文名（字符 / 数值）→ 选项；认不出来返回 null。 */
  function varType(value) {
    if (value === null || value === undefined || value === '') return null;
    const text = str(value).trim();
    const number = Number(text);
    return VAR_TYPES.find((item) => item.value === number) || VAR_TYPES.find((item) => item.label === text) || null;
  }

  /** 开关：true / false、1 / 0、是 / 否、开 / 关；认不出来返回 null。 */
  function switchValue(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'boolean') return value;
    const text = str(value).trim();
    if (/^(true|1|是|开)$/i.test(text)) return true;
    if (/^(false|0|否|关)$/i.test(text)) return false;
    return null;
  }

  /** 接口返回的变量 → 统一形态（列表、定位、回读核对都用它）。 */
  function normalizeItem(raw) {
    const item = raw && typeof raw === 'object' ? raw : {};
    const type = varType(item.varType);
    const has = (key) => item[key] !== undefined && item[key] !== null;
    return {
      id: has('id') ? item.id : null,
      code: str(has('enName') ? item.enName : item.code).trim(),
      name: str(has('cnName') ? item.cnName : item.name).trim(),
      description: str(item.description),
      varType: type ? type.value : has('varType') ? item.varType : null,
      varTypeLabel: type ? type.label : '',
      mapFieldName: str(item.mapFieldName),
      relatedEntitySwitch: item.relatedEntitySwitch === 1 || item.relatedEntitySwitch === true,
      entityId: has('entityId') ? item.entityId : null,
      presetType: has('presetType') ? item.presetType : null,
    };
  }

  /**
   * 输入 → 可以直接发给接口的变量。
   * current 给了就是编辑：没传的字段沿用现在的值，code 不能改。
   * 不合规返回 problems（调用方整批拒绝）。
   */
  function prepare(input, current) {
    const args = input && typeof input === 'object' ? input : {};
    const now = current ? normalizeItem(current) : null;
    const preset = !!now && now.presetType === 1;
    const problems = [];
    // 文本字段：传了空串算「给了」（可以清空描述、映射参数）；没传才算沿用现值。
    const present = (key) => args[key] !== undefined && args[key] !== null;
    // 选择型字段：空串等同没传。
    const given = (key) => present(key) && args[key] !== '';
    const pick = (key) => (present(key) ? str(args[key]).trim() : null);

    let code = pick('code');
    if (now) {
      if (code !== null && code !== now.code) {
        if (!code) problems.push('code 不能为空');
        else problems.push(preset ? '系统预设变量的 code 不能改' : '编辑时不能改 code（要换 code 请新建一个变量）');
      }
      code = now.code;
    } else if (!code) {
      problems.push('code 不能为空');
    }
    if (code && code.length > LIMITS.code) problems.push(`code 最多 ${LIMITS.code} 个字符，现在 ${code.length} 个`);
    if (code && !CODE_PATTERN.test(code)) problems.push("code 只能包含英文字母、数字和这些符号：!@#$%^&*_+=[]{}|;:',./<>?`~");

    let name = pick('name');
    if (name === null) name = now ? now.name : '';
    if (!name) problems.push('变量名称不能为空');
    else if (name.length > LIMITS.name) problems.push(`变量名称最多 ${LIMITS.name} 个字符，现在 ${name.length} 个`);

    let description = pick('description');
    if (description === null) description = now ? now.description : '';
    if (description.length > LIMITS.description) problems.push(`描述最多 ${LIMITS.description} 个字符，现在 ${description.length} 个`);

    let type = null;
    if (!given('varType')) {
      type = now ? varType(now.varType) : null;
      if (!type) problems.push('变量类型不能为空（字符 或 数值）');
    } else {
      type = varType(args.varType);
      if (!type) problems.push(`变量类型只能是 字符（1）或 数值（2），现在是「${str(args.varType)}」`);
      else if (preset && type.value !== now.varType) problems.push('系统预设变量的变量类型不能改');
    }

    let mapFieldName = pick('mapFieldName');
    if (mapFieldName === null) mapFieldName = now ? now.mapFieldName : '';
    if (mapFieldName) {
      if (mapFieldName.length > LIMITS.mapFieldName) problems.push(`映射参数最多 ${LIMITS.mapFieldName} 个字符，现在 ${mapFieldName.length} 个`);
      if (!MAP_PATTERN.test(mapFieldName)) problems.push('映射参数只能包含英文、数字和特殊符号');
    }

    let related = null;
    if (!given('relatedEntitySwitch')) {
      related = now ? now.relatedEntitySwitch : false;
    } else {
      related = switchValue(args.relatedEntitySwitch);
      if (related === null) problems.push(`关联实体只能是 开 或 关，现在是「${str(args.relatedEntitySwitch)}」`);
    }

    let entityId = given('entityId') ? args.entityId : now ? now.entityId : null;
    if (!related) {
      entityId = null;
    } else if (entityId === null || str(entityId).trim() === '') {
      problems.push('打开关联实体后必须选择实体（entityId）');
    }

    if (problems.length) return { variable: null, problems };
    const variable = {
      enName: code,
      cnName: name,
      description,
      varType: type.value,
      mapFieldName,
      relatedEntitySwitch: related ? 1 : 0,
      ...(related ? { entityId } : {}),
    };
    return { variable, problems: [] };
  }

  /** 两个变量（统一形态）在可写字段上是否一致；id 和 presetType 不参与比较。 */
  function sameVariable(a, b) {
    const left = normalizeItem(a);
    const right = normalizeItem(b);
    const keys = ['code', 'name', 'description', 'varType', 'mapFieldName', 'relatedEntitySwitch', 'entityId'];
    return keys.every((key) => String(left[key] === null ? '' : left[key]) === String(right[key] === null ? '' : right[key]));
  }

  const api = { VAR_TYPES, LIMITS, varType, switchValue, normalizeItem, prepare, sameVariable };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpVariable = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
