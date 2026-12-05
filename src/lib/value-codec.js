// 纯函数：变量标记 ↔ {{变量名}} 互转、字数计数。
//
// 页面里的真实格式（见 .agent/research/FINDINGS.md）：
// - 字段值是纯文本字符串，换行是 \n
// - 变量在值里是 \uFEFF${id}\uFEFF（两侧 U+FEFF 是编辑器加的保护字符）
// - 页面计数 = 值.replace(/\$\{-?\d+\}/g, "X").length
//
// 这个文件不碰 DOM、不碰 chrome.*，内容脚本和 node 测试共用。
// 待实现：
// - TODO(T4)：toDisplay(value, nameById) / fromDisplay(text, idByName) / countText(value)

(function (root) {
  'use strict';

  const api = {};

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptKit = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
