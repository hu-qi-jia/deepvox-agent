// 配置页、内容脚本、页面桥接之间的消息与协议常量。各处都加载这个文件，避免各写各的字符串。
//
// 约定：
// - 配置页 ↔ 内容脚本：chrome.tabs.sendMessage / chrome.runtime.onMessage，消息形如 { type }
// - 隔离世界 ↔ MAIN 世界：window.postMessage（跨世界可用、结构化克隆），
//   请求带 source = BRIDGE_SOURCE_ISOLATED 和 requestId，响应带 source = BRIDGE_SOURCE_MAIN 和同一个 requestId

(function (root) {
  'use strict';

  const api = {
    /** 配置页 → 内容脚本：请求当前页面的字段诊断报告 */
    DIAGNOSE: 'promptKit/diagnose',

    BRIDGE_SOURCE_ISOLATED: 'prompt-kit:isolated',
    BRIDGE_SOURCE_MAIN: 'prompt-kit:main',
    ACTION_READ: 'read',
    ACTION_WRITE: 'write',
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMessages = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
