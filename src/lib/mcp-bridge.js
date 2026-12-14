// 后台：把 Claude Code 的 MCP 调用接到页面。
//
// 链路：tools/mcp-server.mjs ←WebSocket(127.0.0.1)→ 这里 ←runtime 端口→ 内容脚本 → 页面字段。
//
// 为什么连在后台：扩展后台是 chrome-extension:// 源，连本地 WebSocket 不受页面 CSP 和混合内容限制；
// 内容脚本在页面里，连接会受页面自己的策略影响。
//
// 后台是 MV3 服务线程，空闲会被回收：WebSocket 上有消息往来时（服务器每 20 秒 ping 一次）
// 会被续命；万一被回收，alarms 定时把它叫醒并重连。
//
// 安全：不设令牌（只在本机运行）。MCP 服务器只监听 127.0.0.1，并且只接受
// Origin 是 chrome-extension:// 的连接，网页脚本连不进来。

(function (root) {
  'use strict';

  const ALARM_NAME = 'promptKit:mcp-bridge';
  const CALL_TIMEOUT_MS = 20000;
  const PAGE_STATUS_TIMEOUT_MS = 2500;
  const LONG_CALL_TIMEOUT_MS = 10 * 60 * 1000;
  const RECONNECT_MS = 3000;
  const READY_TIMEOUT_MS = 5000;
  const PORT_NAME = 'huru-tab';

  /**
   * @param env.chrome        chrome 对象
   * @param env.messages      PromptMessages
   * @param env.WebSocketImpl WebSocket 构造器（测试里传假的）
   */
  function createMcpBridge(env) {
    const chrome = env.chrome;
    const messages = env.messages;
    const WebSocketImpl = env.WebSocketImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    const setTimer = env.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = env.clearTimer || ((id) => clearTimeout(id));
    const endpoint = env.endpoint || `ws://127.0.0.1:${messages.MCP_PORT}`;

    const tabs = new Map(); // tabId -> { port, focused, url, at }
    const pending = new Map(); // 内容脚本请求 id -> { resolve, timer }
    const restores = new Map(); // tabId -> 刷新后要重新选中的卡片（场景名或「全局配置」）

    let socket = null;
    let retryTimer = null;
    let readyTimer = null;
    let seq = 0;
    let started = false;
    let state = { connected: false, error: '' };

    function snapshot() {
      const tab = pickTab();
      return { ...state, tabs: tabs.size, pageUrl: tab ? tab.url : '' };
    }

    function setState(connected, error) {
      state = { connected, error: error || '' };
    }

    // ---- 内容脚本端口 ----

    function onConnect(port) {
      const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
      if (!tabId) return;
      const item = {
        port,
        focused: false,
        url: (port.sender.tab && port.sender.tab.url) || '',
        at: Date.now(),
      };
      tabs.set(tabId, item);

      port.onMessage.addListener((message) => {
        if (!message) return;
        if (message.type === 'hello' || message.type === 'focus') {
          const entry = tabs.get(tabId);
          if (entry) {
            entry.focused = message.focused === true;
            entry.at = Date.now();
          }
          // 刚刷新过的页面：告诉它刷新前停在哪个卡片上，由它自己重新选中。
          if (message.type === 'hello' && restores.has(tabId)) {
            const restore = restores.get(tabId);
            restores.delete(tabId);
            try {
              port.postMessage({ type: 'restore', ...(restore || {}) });
            } catch (error) {
              // 页面已断开，下一次连接再说。
            }
          }
          return;
        }
        if (message.type !== 'result' || typeof message.id !== 'string') return;
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimer(entry.timer);
        if (message.ok === false) {
          entry.resolve({ ok: false, error: message.error || '页面没有返回结果' });
          return;
        }
        const { type, id, ...result } = message;
        entry.resolve({ ok: true, ...result });
      });

      port.onDisconnect.addListener(() => {
        if (tabs.get(tabId) && tabs.get(tabId).port === port) tabs.delete(tabId);
      });
    }

    /** 选一个页面：优先有焦点的，其次最近活跃的。 */
    function pickTab() {
      const list = [...tabs.entries()];
      if (!list.length) return null;
      const focused = list.filter(([, entry]) => entry.focused);
      const pool = focused.length ? focused : list;
      pool.sort((a, b) => b[1].at - a[1].at);
      return { tabId: pool[0][0], ...pool[0][1] };
    }

    function callPort(tabId, method, params, timeoutMs) {
      const entry = tabs.get(tabId);
      if (!entry) return Promise.resolve({ ok: false, error: '页面连接已断开，请刷新配置页后重试。' });
      seq += 1;
      const id = `c${Date.now()}-${seq}`;
      return new Promise((resolve) => {
        const timer = setTimer(() => {
          pending.delete(id);
          resolve({ ok: false, error: '页面没有响应，请刷新配置页后重试。' });
        }, timeoutMs || CALL_TIMEOUT_MS);
        pending.set(id, { resolve, timer });
        try {
          entry.port.postMessage({ type: 'call', id, method, params });
        } catch (error) {
          clearTimer(timer);
          pending.delete(id);
          resolve({ ok: false, error: '页面连接已断开，请刷新配置页后重试。' });
        }
      });
    }

    /** 测试用例可能跑多轮、每轮要等回复；按调用方给的 totalTimeoutMs 放宽等待。 */
    function callTimeoutFor(method, params) {
      if (method !== 'huru_test') return CALL_TIMEOUT_MS;
      const requested = Number((params && params.totalTimeoutMs) || 0);
      return Math.max(CALL_TIMEOUT_MS, Math.min(requested + 60000, LONG_CALL_TIMEOUT_MS));
    }

    /** 刷新配置页，并记下刷新后要重新选中的卡片。返回是否真的发起了刷新。 */
    function reloadTab(tabId, restore) {
      if (!chrome.tabs || typeof chrome.tabs.reload !== 'function') return false;
      try {
        chrome.tabs.reload(tabId);
      } catch (error) {
        return false;
      }
      restores.set(tabId, restore || null);
      return true;
    }

    /** 每个标签页现在停在哪个机器人上：现问页面，不记旧值。 */
    async function listTabs() {
      const list = await Promise.all(
        [...tabs.entries()].map(async ([tabId, entry]) => {
          const result = await callPort(tabId, 'status', { light: true }, PAGE_STATUS_TIMEOUT_MS);
          return {
            tabId,
            url: entry.url,
            focused: entry.focused,
            at: entry.at,
            robotId: result && result.ok !== false ? String(result.robotId || '') : '',
          };
        }),
      );
      return list;
    }

    /** tabId 给了就只找那个标签页（服务端按机器人 id 定位时用），否则按焦点选。 */
    async function route(method, params, tabId) {
      let tab = null;
      if (tabId !== undefined && tabId !== null) {
        const entry = tabs.get(tabId);
        if (!entry) return { ok: false, error: '目标页面连接已断开，请刷新配置页后重试。' };
        tab = { tabId, ...entry };
      } else {
        tab = pickTab();
      }
      if (!tab) {
        return { ok: false, error: '没有打开的配置页。请先在 Chrome 里打开 b.163.com/deepvox/agentbot 页面。' };
      }
      const result = await callPort(tab.tabId, method, params, callTimeoutFor(method, params));
      // 内容脚本要求刷新：先把结果送回服务端，再刷新页面，调用方不会因为页面重载拿不到结果。
      if (result && result.ok && result.reload === true) {
        const { reload, restore, ...rest } = result;
        return { ...rest, reloaded: reloadTab(tab.tabId, restore) };
      }
      return result;
    }

    // ---- WebSocket ----

    function send(payload) {
      if (!socket || socket.readyState !== 1) return false;
      try {
        socket.send(JSON.stringify(payload));
        return true;
      } catch (error) {
        return false;
      }
    }

    function closeSocket() {
      if (readyTimer) {
        clearTimer(readyTimer);
        readyTimer = null;
      }
      const old = socket;
      socket = null;
      if (!old) return;
      try {
        old.onclose = null;
        old.onmessage = null;
        old.close();
      } catch (error) {
        // 关不掉也不影响下一次连接。
      }
    }

    function scheduleReconnect() {
      if (retryTimer) return;
      retryTimer = setTimer(() => {
        retryTimer = null;
        connect();
      }, RECONNECT_MS);
    }

    function connect() {
      if (!WebSocketImpl) {
        setState(false, '当前环境不支持 WebSocket');
        return;
      }

      closeSocket();
      let ws;
      try {
        ws = new WebSocketImpl(endpoint);
      } catch (error) {
        setState(false, `连接 ${endpoint} 失败`);
        scheduleReconnect();
        return;
      }
      socket = ws;
      setState(false, '正在连接本地 MCP 服务器…');

      readyTimer = setTimer(() => {
        if (socket !== ws || state.connected) return;
        setState(false, '本地 MCP 服务器没有回应，确认 Claude Code 已经启动');
        try {
          ws.close();
        } catch (error) {
          // 忽略。
        }
      }, READY_TIMEOUT_MS);

      ws.onopen = () => {};

      ws.onmessage = (event) => {
        if (socket !== ws) return;
        handleMessage(event && event.data);
      };

      ws.onclose = () => {
        if (socket !== ws) return;
        socket = null;
        if (readyTimer) {
          clearTimer(readyTimer);
          readyTimer = null;
        }
        setState(false, '与本地 MCP 服务器断开，正在重连…');
        scheduleReconnect();
      };

      ws.onerror = () => {
        // 具体原因交给 onclose 处理。
      };
    }

    function handleMessage(raw) {
      let data;
      try {
        data = JSON.parse(raw);
      } catch (error) {
        return;
      }
      if (!data || typeof data.type !== 'string') return;

      if (data.type === 'ready') {
        if (readyTimer) {
          clearTimer(readyTimer);
          readyTimer = null;
        }
        setState(true, '');
        send({ type: 'hello', client: 'huru-extension', tabs: tabs.size });
        return;
      }
      if (data.type === 'ping') {
        send({ type: 'pong' });
        return;
      }
      if (data.type === 'locate') {
        listTabs().then(
          (list) => send({ type: 'located', id: data.id, tabs: list }),
          () => send({ type: 'located', id: data.id, tabs: [] }),
        );
        return;
      }
      if (data.type !== 'call' || typeof data.id === 'undefined') return;

      const method = typeof data.method === 'string' ? data.method : '';
      route(method, data.params || {}, data.tabId).then(
        (result) => send({ type: 'result', id: data.id, ...result }),
        (error) => send({ type: 'result', id: data.id, ok: false, error: error && error.message ? error.message : String(error) }),
      );
    }

    function ensureConnected() {
      if (socket && socket.readyState <= 1) return;
      connect();
    }

    /**
     * 配置页查连接状态：除了后台自己的状态，再问一次页面当前在哪（机器人、场景、地址）。
     * 页面地址可能在后台连上之后又变了（比如跳到了机器人列表页），所以现问，不记旧值。
     */
    async function liveSnapshot() {
      const base = snapshot();
      const tab = pickTab();
      if (!tab) return { ...base, page: null };
      const result = await callPort(tab.tabId, 'status', { light: true }, PAGE_STATUS_TIMEOUT_MS);
      if (!result || result.ok === false) return { ...base, page: null };
      return {
        ...base,
        page: {
          url: (result.page && result.page.url) || '',
          robotId: result.robotId || '',
          robotName: result.robotName || '',
          scene: result.sceneName || '',
        },
      };
    }

    /** 配置页查连接状态。 */
    function onRuntimeMessage(message, sender, sendResponse) {
      if (!message) return false;
      if (message.type === messages.OVERVIEW) {
        // 弹窗要机器人概况：转给页面读，只读，不改配置。
        route('overview', {}).then(sendResponse, (error) => {
          sendResponse({ ok: false, error: error && error.message ? error.message : String(error) });
        });
        return true;
      }
      if (message.type !== messages.MCP_STATUS) return false;
      liveSnapshot().then(sendResponse, () => sendResponse(snapshot()));
      return true;
    }

    function start() {
      if (started) return;
      started = true;
      chrome.runtime.onConnect.addListener(onConnect);
      chrome.runtime.onMessage.addListener(onRuntimeMessage);

      if (chrome.alarms) {
        chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
        chrome.alarms.onAlarm.addListener((alarm) => {
          if (alarm && alarm.name === ALARM_NAME) ensureConnected();
        });
      }

      connect();
    }

    return { start, connect, snapshot, route, ensureConnected };
  }

  const api = { createMcpBridge, ALARM_NAME, PORT_NAME };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpBridge = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
