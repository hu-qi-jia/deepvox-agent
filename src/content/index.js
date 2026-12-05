// 隔离世界入口：展开按钮、弹窗、配置读取都在这里。
//
// 约定：
// - 页面状态的读写不直接做，通过 window.postMessage 交给 page-bridge.js（MAIN 世界）。
// - 纯函数（变量互转、计数）放 src/lib/，这里只做 UI 与流程。

(() => {
  'use strict';

  // manifest 的 matches 已经限定页面，这里再挡一次路径。
  if (!/^\/deepvox\/agentbot(\/|$)/.test(location.pathname)) return;

  const store = PromptConfig.getStore();
  const fieldIo = PromptFieldIo.createFieldIo(document); // 弹窗用它读写字段
  let current = PromptConfig.DEFAULT_CONFIG;

  const describe = (config) => `功能${config.enabled ? '开' : '关'}，字段 ${config.fields.length} 个`;

  // 展开按钮和弹窗初始化失败不应该连累配置读取和诊断，所以单独兜住。
  let buttons = null;
  let modal = null;
  try {
    buttons = PromptExpandButtons.createExpandButtons(document);
    modal = PromptModal.createModal(document, { fieldIo });
    document.addEventListener(PromptExpandButtons.EXPAND_EVENT, (event) => {
      if (modal) modal.open(event.detail.id);
    });
  } catch (error) {
    console.warn('[呼入机器人助手] 展开按钮或弹窗初始化失败：', error);
  }

  function applyConfig(next) {
    current = next;
    if (!buttons) return;
    try {
      buttons.setConfig(next);
    } catch (error) {
      console.warn('[呼入机器人助手] 展开按钮对齐失败：', error);
    }
  }

  // 配置页的诊断请求：同步回复。
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== PromptMessages.DIAGNOSE) return false;
    sendResponse({ ok: true, report: PromptFields.diagnose(document, current.fields) });
    return false;
  });

  (async () => {
    applyConfig(await store.load());
    if (buttons) {
      try {
        buttons.start();
      } catch (error) {
        console.warn('[呼入机器人助手] 展开按钮监听启动失败：', error);
      }
    }
    console.info(`[呼入机器人助手] 配置已加载：${describe(current)}`);

    store.onChange((next) => {
      applyConfig(next);
      console.info(`[呼入机器人助手] 配置已更新：${describe(next)}`);
    });
  })().catch((error) => {
    console.warn('[呼入机器人助手] 配置读取失败：', error);
  });
})();
