// 模型接口的纯函数：拼请求、读响应、把失败翻译成能看懂的话。
// 不发请求、不碰 chrome，node 测试直接用。
//
// 接口约定：OpenAI 兼容的 chat completions，即 POST {接口地址}/chat/completions。
// DeepSeek 的接口地址填 https://api.deepseek.com 或 https://api.deepseek.com/v1 都可以。
//
// API Key 是敏感信息：它只会出现在 buildChatRequest 生成的请求头里，
// 其余任何要显示给使用者或写进日志的文字都要先过 redact()。

(function (root) {
  'use strict';

  const CHAT_PATH = '/chat/completions';
  /** 结构化一次可能要几十秒；超过这个时间就放弃，避免弹窗一直转圈。 */
  const DEFAULT_TIMEOUT_MS = 120000;

  function parseBaseUrl(baseUrl) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim()) return null;
    let url;
    try {
      url = new URL(baseUrl.trim());
    } catch (error) {
      return null;
    }
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  }

  /** 接口地址 → 实际的请求地址。尾部斜杠去掉；已经写到 /chat/completions 的不再追加。 */
  function chatEndpoint(baseUrl) {
    const base = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
    if (!base) return '';
    return base.endsWith(CHAT_PATH) ? base : base + CHAT_PATH;
  }

  /** 接口地址 → 申请主机权限用的匹配模式，例如 https://api.deepseek.com/* */
  function originPattern(baseUrl) {
    const url = parseBaseUrl(baseUrl);
    return url ? `${url.protocol}//${url.host}/*` : '';
  }

  function hostOf(baseUrl) {
    const url = parseBaseUrl(baseUrl);
    return url ? url.host : '';
  }

  /** 返回缺了什么（空数组表示配置完整）。 */
  function validateModel(model) {
    const src = model && typeof model === 'object' ? model : {};
    const problems = [];
    if (!src.baseUrl || !String(src.baseUrl).trim()) problems.push('缺少接口地址');
    else if (!parseBaseUrl(src.baseUrl)) problems.push('接口地址不是 http(s) 链接');
    if (!src.apiKey || !String(src.apiKey).trim()) problems.push('缺少 API Key');
    if (!src.model || !String(src.model).trim()) problems.push('缺少模型名');
    return problems;
  }

  /** 测试连接用的最小请求，让模型只回一个 OK。 */
  function pingMessages() {
    return [{ role: 'user', content: '请只回复 OK，不要输出别的内容。' }];
  }

  /**
   * 思考强度：low / medium / high 用 reasoning_effort；off 按 DeepSeek 的写法关掉思考。
   * 不认识的写法按最低档走。
   */
  function thinkingFields(effort) {
    if (effort === 'off') return { thinking: { type: 'disabled' }, reasoning_effort: 'none' };
    if (effort === 'medium' || effort === 'high') return { reasoning_effort: effort };
    return { reasoning_effort: 'low' };
  }

  /**
   * @returns {{url: string, init: object}} 交给 fetch 的参数
   * @throws {Error} 配置不完整或没有消息时（消息里不含 API Key）
   */
  function buildChatRequest(model, messages) {
    const problems = validateModel(model);
    if (problems.length) throw new Error(problems.join('；'));
    if (!Array.isArray(messages) || messages.length === 0) throw new Error('没有可发送的消息');

    return {
      url: chatEndpoint(model.baseUrl),
      init: {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${String(model.apiKey).trim()}`,
        },
        body: JSON.stringify({
          model: String(model.model).trim(),
          messages,
          stream: false,
          temperature: 0,
          ...thinkingFields(model.effort),
        }),
      },
    };
  }

  /** 从 chat completions 的响应体里取出模型回复的文字。 */
  function parseChatResponse(json) {
    const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
    const content = choice && choice.message ? choice.message.content : null;
    if (typeof content !== 'string' || !content.trim()) {
      return { ok: false, error: '模型没有返回内容，请重试' };
    }
    return { ok: true, text: content };
  }

  /**
   * 把接口返回的错误码翻译成使用者能看懂的话。
   * @param bodyText 响应体原文；能解析出服务商的错误说明就附在后面
   */
  function describeHttpError(status, bodyText) {
    let detail = '';
    try {
      const json = JSON.parse(bodyText);
      const error = json && json.error;
      detail = (error && (error.message || error.code)) || (json && json.message) || '';
    } catch (error) {
      detail = '';
    }
    detail = String(detail).trim().slice(0, 200);

    let base;
    if (status === 401 || status === 403) base = 'API Key 无效或没有权限';
    else if (status === 404) base = '接口地址不存在';
    else if (status === 429) base = '请求太频繁或额度不足';
    else if (status >= 500) base = '模型服务出错';
    else base = '请求被拒绝';

    return `${base}（HTTP ${status}）${detail ? `：${detail}` : ''}`;
  }

  /** 把 fetch 抛出的异常翻译成使用者能看懂的话。 */
  function describeFailure(error) {
    const name = error && error.name ? String(error.name) : '';
    const message = error && error.message ? String(error.message) : '';
    if (name === 'AbortError') return '请求超时，模型没有在限定时间内返回';
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
      return '网络请求失败，请检查接口地址和网络';
    }
    return `请求失败：${message || '未知错误'}`;
  }

  /**
   * 抹掉文字里的密钥：先按原文精确替换（apiKey 非空时），再去掉 sk- 开头的串。
   * 服务商的错误说明里有时会回显密钥，错误信息显示到界面上之前必须过这一道。
   */
  function redact(text, apiKey) {
    let out = String(text === null || text === undefined ? '' : text);
    const key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (key) out = out.split(key).join('***');
    return out.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***');
  }

  const api = {
    CHAT_PATH,
    DEFAULT_TIMEOUT_MS,
    chatEndpoint,
    thinkingFields,
    originPattern,
    hostOf,
    validateModel,
    pingMessages,
    buildChatRequest,
    parseChatResponse,
    describeHttpError,
    describeFailure,
    redact,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptModelClient = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
