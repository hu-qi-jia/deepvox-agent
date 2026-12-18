// 隔离世界入口：展开按钮、弹窗、配置读取都在这里。
//
// 约定：
// - 页面状态的读写不直接做，通过 window.postMessage 交给 page-bridge.js（MAIN 世界）。
// - 纯函数（变量互转、计数）放 src/lib/，这里只做 UI 与流程。
// - 脚本在所有 /deepvox 页面加载（见 lib/route-wait.js）：登录后往往先落在列表页，
//   再经页内路由进入 /deepvox/agentbot，等路径变成 agentbot 才开始初始化。

(() => {
  'use strict';

  function boot() {
    const store = PromptConfig.getStore();
    const fieldIo = PromptFieldIo.createFieldIo(document); // 弹窗用它读写字段
    let current = PromptConfig.DEFAULT_CONFIG;

    const describe = (config) => `字段 ${config.fields.length} 个`;

    // 展开按钮和弹窗初始化失败不应该连累配置读取和诊断，所以单独兜住。
    let buttons = null;
    let modal = null;
    try {
      buttons = PromptExpandButtons.createExpandButtons(document);
      // 一键结构化固定走模型（原来配置页的开关已删除）。
      modal = PromptModal.createModal(document, { fieldIo, getUseModel: () => true });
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

    // 预热机器人名称缓存：弹窗查状态时能直接显示名称，不用先闪一下机器人 ID。
    mcpTools.call('status', { light: true }).catch(() => {});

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
          if (!message) return;
          // 页面刚被后台刷新过：重新选中刷新前的那张卡片（场景或「全局配置」）。
          if (message.type === 'restore') {
            Promise.resolve()
              .then(() => mcpTools.call('restore', message))
              .catch(() => {});
            return;
          }
          if (message.type !== 'call' || typeof message.id !== 'string') return;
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
        console.info('[呼入机器人助手] 配置已更新：', describe(next));
      });
    })().catch((error) => {
      console.warn('[呼入机器人助手] 配置读取失败：', error);
    });
  }

  PromptRouteWait.whenAgentbot(boot);
})();
