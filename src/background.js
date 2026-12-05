// 后台服务线程：替配置页和弹窗调用模型接口。
//
// 为什么放这里：配置页和内容脚本直接请求模型接口会受 CORS 限制；扩展后台在拿到
// 对应域名的主机权限后可以跨域请求。API Key 只在后台读取和发送，不回传给内容脚本，
// 也不写进任何日志。
//
// 处理的消息（见 lib/messages.js）：
//   { type: MODEL_CHAT, purpose: 'ping' }            测试连接
//   { type: MODEL_CHAT, messages: [...] }             发送指定消息（v2 的结构化用）
// 一律回 { ok: true, text } 或 { ok: false, error }，error 是可以直接显示的中文。

// importScripts 的相对路径按后台脚本自己的地址（chrome-extension://<id>/src/background.js）解析，
// 所以这里要写 ./lib/…；写成 ../lib/… 会指到扩展根目录下的 lib/，那里没有文件。
if (typeof importScripts === 'function') {
  importScripts('./lib/config.js', './lib/messages.js', './lib/model-client.js', './lib/mcp-bridge.js');
}

(function (root) {
  'use strict';

  /**
   * @param env.chrome      真实的 chrome 对象（测试里传假的）
   * @param env.fetchImpl   fetch 实现（测试里传假的）
   * @param env.config      PromptConfig
   * @param env.client      PromptModelClient
   * @param env.messages    PromptMessages
   * @param env.timeoutMs   可选，覆盖默认超时
   */
  function createModelService(env) {
    const { chrome, fetchImpl, config, client, messages } = env;
    const timeoutMs = env.timeoutMs || client.DEFAULT_TIMEOUT_MS;
    const setTimer = env.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = env.clearTimer || ((id) => clearTimeout(id));
    const store = config.createConfigStore(chrome.storage.local);

    async function callModel(model, list) {
      const problems = client.validateModel(model);
      if (problems.length) return { ok: false, error: `模型未配置好：${problems.join('；')}` };

      const origin = client.originPattern(model.baseUrl);
      let granted = false;
      try {
        granted = await chrome.permissions.contains({ origins: [origin] });
      } catch (error) {
        granted = false;
      }
      if (!granted) {
        return {
          ok: false,
          error: `还没有获得访问 ${client.hostOf(model.baseUrl)} 的权限，请回到配置页点「保存并授权」`,
        };
      }

      const request = client.buildChatRequest(model, list);
      const controller = new AbortController();
      const timer = setTimer(() => controller.abort(), timeoutMs);

      let response;
      try {
        response = await fetchImpl(request.url, { ...request.init, signal: controller.signal });
      } catch (error) {
        return { ok: false, error: client.describeFailure(error) };
      } finally {
        clearTimer(timer);
      }

      const body = await response.text().catch(() => '');
      if (!response.ok) {
        return { ok: false, error: client.describeHttpError(response.status, body) };
      }

      let json;
      try {
        json = JSON.parse(body);
      } catch (error) {
        return { ok: false, error: '接口返回的不是 JSON，请确认接口地址是 OpenAI 兼容接口' };
      }
      return client.parseChatResponse(json);
    }

    /** 所有对外返回的文字都过一遍 redact，密钥不会漏到界面上。 */
    async function chat(list) {
      const { model } = await store.load();
      try {
        const result = await callModel(model, list);
        if (result.ok) return result;
        return { ok: false, error: client.redact(result.error, model.apiKey) };
      } catch (error) {
        const text = error && error.message ? error.message : String(error);
        return { ok: false, error: client.redact(text, model.apiKey) };
      }
    }

    function handle(message) {
      if (message.purpose === 'ping') return chat(client.pingMessages());
      return chat(message.messages);
    }

    function listen() {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (!message || message.type !== messages.MODEL_CHAT) return false;
        handle(message).then(sendResponse, (error) => {
          sendResponse({ ok: false, error: client.redact(error && error.message ? error.message : String(error)) });
        });
        return true;
      });
    }

    return { chat, listen };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createModelService };
  } else {
    createModelService({
      chrome,
      fetchImpl: (...args) => fetch(...args),
      config: PromptConfig,
      client: PromptModelClient,
      messages: PromptMessages,
    }).listen();

    // Claude Code → MCP 服务器 → 本地 WebSocket → 这里 → 内容脚本。
    PromptMcpBridge.createMcpBridge({
      chrome,
      messages: PromptMessages,
      WebSocketImpl: typeof WebSocket === 'function' ? WebSocket : null,
    }).start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
