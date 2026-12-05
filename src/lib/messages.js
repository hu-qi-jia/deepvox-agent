// 配置页、内容脚本、页面桥接之间的消息与协议常量。
//
// 约定：
// - 配置页 ↔ 内容脚本：chrome.tabs.sendMessage / chrome.runtime.onMessage，消息形如 { type }
// - 隔离世界 ↔ MAIN 世界：window.postMessage（跨世界可用、结构化克隆）
//   请求带 source = BRIDGE_SOURCE_ISOLATED、requestId、action = ACTION_WRITE_RICH，
//   响应带 source = BRIDGE_SOURCE_MAIN 和同一个 requestId
//
// 注意：MAIN 世界的 page-bridge.js 不能加载这个文件（Chrome 对同一脚本文件只注入一次），
// 所以它把下面三个常量抄了一份；tests/manifest.test.js 会核对两边一致。

(function (root) {
  'use strict';

  const api = {
    /** 配置页 → 内容脚本：请求当前页面的字段诊断报告 */
    DIAGNOSE: 'promptKit/diagnose',

    /** 配置页 / 内容脚本 → 后台：调用模型接口（purpose: 'ping' 测试连接，或带 messages） */
    MODEL_CHAT: 'promptKit/model-chat',

    BRIDGE_SOURCE_ISOLATED: 'prompt-kit:isolated',
    BRIDGE_SOURCE_MAIN: 'prompt-kit:main',
    /** 隔离世界 → MAIN 世界：把新值交给富文本字段的 onChange */
    ACTION_WRITE_RICH: 'write-rich',
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMessages = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
