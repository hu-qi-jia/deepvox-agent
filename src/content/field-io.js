// 隔离世界里的字段读写客户端：通过 window.postMessage 找 MAIN 世界的 page-bridge.js。
//
// 只做三件事：发请求、按 requestId 收响应、超时兜底。读到的值和写完的核对结果原样交给调用方。

(function (root) {
  'use strict';

  const { BRIDGE_SOURCE_ISOLATED, BRIDGE_SOURCE_MAIN, ACTION_READ, ACTION_WRITE } = PromptMessages;
  const TIMEOUT_MS = 6000;

  /**
   * @param win 可选，测试时注入假 window
   */
  function createFieldIo(win) {
    const target = win || window;
    const pending = new Map();
    let seq = 0;

    target.addEventListener('message', (event) => {
      if (event.source !== target) return;
      const data = event.data;
      if (!data || data.source !== BRIDGE_SOURCE_MAIN) return;
      const entry = pending.get(data.requestId);
      if (!entry) return;
      pending.delete(data.requestId);
      clearTimeout(entry.timer);
      const { source, requestId, ...result } = data;
      entry.resolve(result);
    });

    function request(action, payload) {
      return new Promise((resolve) => {
        seq += 1;
        const requestId = `pk-${Date.now()}-${seq}`;
        const timer = setTimeout(() => {
          pending.delete(requestId);
          resolve({ ok: false, error: '页面桥接没有响应，请刷新页面后重试' });
        }, TIMEOUT_MS);
        pending.set(requestId, { resolve, timer });
        target.postMessage({ source: BRIDGE_SOURCE_ISOLATED, requestId, action, ...payload }, '*');
      });
    }

    return {
      read: (id) => request(ACTION_READ, { id }),
      write: (id, value) => request(ACTION_WRITE, { id, value }),
    };
  }

  const api = { createFieldIo, TIMEOUT_MS };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptFieldIo = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
