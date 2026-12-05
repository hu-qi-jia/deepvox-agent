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
    modal = PromptModal.createModal(document, { fieldIo, getUseModel: () => current.useModel });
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

  // ---- Claude Code（MCP）直连 ----
  // 内容脚本长驻页面，它主动连后台端口；后台被回收后这里会重连，不依赖页面刷新。
  const mcpTools = PromptMcpTools.createMcpTools({ doc: document, fieldIo });

  function connectMcp() {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.connect !== 'function') return;
    let port = null;
    let retryTimer = null;

    function schedule() {
      if (retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, 1500);
    }

    function hello(target, focused) {
      try {
        target.postMessage({ type: 'hello', focused });
      } catch (error) {
        // 断开时由 onDisconnect 重连。
      }
    }

    function connect() {
      let next;
      try {
        next = chrome.runtime.connect({ name: 'huru-tab' });
      } catch (error) {
        schedule();
        return;
      }
      port = next;
      hello(next, document.hasFocus());

      next.onMessage.addListener((message) => {
        if (!message || message.type !== 'call' || typeof message.id !== 'string') return;
        Promise.resolve()
          .then(() => mcpTools.call(message.method, message.params || {}))
          .then(
            (result) => ({ ok: true, ...result }),
            (error) => ({ ok: false, error: error && error.message ? error.message : String(error) }),
          )
          .then((response) => {
            try {
              next.postMessage({ type: 'result', id: message.id, ...response });
            } catch (error) {
              // 页面已关闭或端口断开，后台会超时并提示。
            }
          });
      });

      next.onDisconnect.addListener(() => {
        if (port !== next) return;
        port = null;
        schedule();
      });
    }

    window.addEventListener('focus', () => port && hello(port, true));
    window.addEventListener('blur', () => port && hello(port, false));
    connect();
  }

  try {
    connectMcp();
  } catch (error) {
    console.warn('[呼入机器人助手] MCP 通道初始化失败：', error);
  }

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
