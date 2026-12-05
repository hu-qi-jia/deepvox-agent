// 配置页与内容脚本之间的消息类型。两边都加载这个文件，避免各写各的字符串。
//
// 约定：
// - 消息形如 { type: <下面的常量> }
// - 内容脚本用 sendResponse 同步回复；配置页用 chrome.tabs.sendMessage 发、await 收

(function (root) {
  'use strict';

  const api = {
    /** 配置页 → 内容脚本：请求当前页面的字段诊断报告 */
    DIAGNOSE: 'promptKit/diagnose',
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMessages = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
