// 纯函数：变量标记 ↔ {{变量名}} 互转、字数计数。
//
// 页面里的真实格式（见 .agent/research/FINDINGS.md）：
// - 字段值是纯文本字符串，换行是 \n
// - 变量在值里是 \uFEFF${id}\uFEFF（两侧 U+FEFF 是编辑器加的保护字符）
// - 页面计数 = 值.replace(/\$\{-?\d+\}/g, "X").length
//
// 弹窗里给用户看的文本叫 display：
// - 变量显示成 {{变量名}}，不带保护字符
// - 写回页面时还原成带保护字符的标记，保持页面自己的格式不变
//
// 这个文件不碰 DOM、不碰 chrome.*，内容脚本和 node 测试共用。

(function (root) {
  'use strict';

  const GUARD = '\uFEFF';
  const TOKEN_RE = /\$\{-?\d+\}/g;
  const GUARDED_TOKEN_RE = /\uFEFF*(\$\{(-?\d+)\})\uFEFF*/g;
  const DISPLAY_VAR_RE = /\{\{([^{}\n]*)\}\}/g;

  const toText = (value) => (value === null || value === undefined ? '' : String(value));

  /**
   * 页面计数：每个变量标记按 1 个字计，保护字符各计 1 个字。
   * 实测对照：2847 字符、6 个变量的内容，页面显示 2805。
   */
  function countText(value) {
    return toText(value).replace(TOKEN_RE, 'X').length;
  }

  /** 值里出现的变量 id（去重，顺序保持首次出现）。 */
  function extractTokenIds(value) {
    const ids = [];
    for (const match of toText(value).matchAll(TOKEN_RE)) {
      const id = match[0].slice(2, -1);
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /**
   * 由变量清单建三张表。
   * @param vars [{ id, name }]，name 为空时用 id 顶上
   */
  function buildMaps(vars) {
    const nameById = {};
    const idByName = {};
    const ids = new Set();
    for (const item of Array.isArray(vars) ? vars : []) {
      if (!item) continue;
      const id = toText(item.id).trim();
      if (!/^-?\d+$/.test(id) || ids.has(id)) continue;
      const name = toText(item.name).trim() || id;
      ids.add(id);
      nameById[id] = name;
      if (!(name in idByName)) idByName[name] = id;
    }
    return { nameById, idByName, ids };
  }

  /** 字段值 → 弹窗里显示的文本。变量显示成 {{名称}}，保护字符全部去掉。 */
  function toDisplay(value, vars) {
    const { nameById } = buildMaps(vars);
    return toText(value)
      .replace(GUARDED_TOKEN_RE, (_match, _token, id) => `{{${nameById[id] || id}}}`)
      .replace(new RegExp(GUARD, 'g'), '');
  }

  /** 列出值里每个变量标记，以及它两侧的保护字符（可能为空）。 */
  function listTokens(value) {
    const out = [];
    for (const match of toText(value).matchAll(/(﻿*)(\$\{(-?\d+)\})(﻿*)/g)) {
      out.push({ id: match[3], pre: match[1], post: match[4] });
    }
    return out;
  }

  /**
   * 弹窗里的文本 → 字段值。
   * - {{名称}} 还原成变量标记；{{数字}} 在名称未知时按 id 还原
   * - 其他 {{xxx}} 保持原样（写入页面后是普通文本），并记进 unknown
   * @param originalValue 打开时读到的字段值。用来沿用原值里每个变量标记两侧的保护字符：
   *   页面自己产生的值里，有的标记两侧都有保护字符，有的一侧没有，有的两侧都没有。
   *   写回时保持原样，免得凭空多出看不见的字符、字数变多。
   *   原值里没有的变量（新加的）两侧都带保护字符。
   */
  function fromDisplay(text, vars, originalValue) {
    const { idByName, ids } = buildMaps(vars);
    const originals = listTokens(originalValue);
    const used = new Set();
    const unknown = [];
    const value = toText(text)
      .replace(new RegExp(GUARD, 'g'), '')
      .replace(DISPLAY_VAR_RE, (match, raw) => {
        const name = toText(raw).trim();
        const id = idByName[name] || (/^-?\d+$/.test(name) && ids.has(name) ? name : null);
        if (id === null) {
          if (!unknown.includes(name)) unknown.push(name);
          return match;
        }
        for (let i = 0; i < originals.length; i += 1) {
          if (used.has(i) || originals[i].id !== id) continue;
          used.add(i);
          return `${originals[i].pre}\${${id}}${originals[i].post}`;
        }
        return `${GUARD}\${${id}}${GUARD}`;
      });
    return { value, unknown };
  }

  const api = { countText, extractTokenIds, buildMaps, toDisplay, fromDisplay, listTokens };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptKit = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
