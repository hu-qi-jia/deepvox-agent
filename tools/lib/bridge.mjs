// 本地 WebSocket 服务：接扩展后台，把 MCP 工具调用转过去。
//
// - 只监听 127.0.0.1
// - 只接受 Origin 是 chrome-extension:// 的连接（网页脚本连不进来）
// - 没有扩展连上时，调用直接返回可读错误
// - 每 20 秒给扩展发一次 ping，让 MV3 服务线程保持唤醒
//
// 端口被占用时会切换成「代理」模式：不监听，把调用转给已经占着端口的那个实例
// （POST /rpc）。这样重启 Claude Code 后留下的孤儿服务器不会让新会话的工具消失。
//
// 多个 Chrome 账号的扩展会同时连上来：params.robot 给了就按机器人 id 找到那个账号的标签页，
// 只把调用发给它；不给而多个账号都开着配置页时直接拒绝，避免写到别的账号上。

import http from 'node:http';
import { WebSocketServer } from 'ws';

const HEARTBEAT_MS = 20000;
const CALL_TIMEOUT_MS = 25000;
const LOCATE_TIMEOUT_MS = 4000;
const LEGACY_RETRY_MS = 30000;
const RPC_PATH = '/rpc';
const BODY_LIMIT = 2 * 1024 * 1024;
// 只给服务器自己用的方法名：列出所有连着的配置页（经 /rpc 也能转发给占着端口的实例）。
const CONNECTIONS_METHOD = '__connections';

export function createBridge(options = {}) {
  const port = options.port;
  const log = options.log || (() => {});
  const heartbeatMs = options.heartbeatMs || HEARTBEAT_MS;
  const callTimeoutMs = options.callTimeoutMs || CALL_TIMEOUT_MS;
  const locateTimeoutMs = options.locateTimeoutMs || LOCATE_TIMEOUT_MS;
  const legacyRetryMs = options.legacyRetryMs || LEGACY_RETRY_MS;

  const clients = new Set();
  const pending = new Map();
  const locates = new Map(); // 定位请求 id -> 收到一个扩展的答复
  const legacy = new WeakMap(); // 定位时没应答的扩展连接 -> 上次问它的时间
  let seq = 0;
  let heartbeat = null;
  let mode = 'server';

  function safeSend(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (error) {
      // 连接已断，close 事件会清理。
    }
  }

  function pickClient() {
    for (const ws of clients) {
      if (ws.readyState === 1) return ws;
    }
    return null;
  }

  function describeTabs(tabs) {
    const ids = [...new Set(tabs.map((tab) => tab.robotId).filter(Boolean))];
    return ids.length ? `已打开的机器人：${ids.join('、')}` : '没有打开配置页';
  }

  /**
   * 问每个连着的扩展：它开着哪些配置页、分别停在哪个机器人上。
   * 一次没应答的扩展先记下来，半分钟内不再问它（多半是没重载的旧版），免得每次都等超时；
   * 过了半分钟再问一次——上一次可能只是页面忙，答上就恢复。
   */
  function locateAll() {
    return new Promise((resolve, reject) => {
      const ready = [...clients].filter((ws) => ws.readyState === 1);
      if (!ready.length) {
        reject(new Error('扩展没有连上。请确认扩展已加载，并打开着 b.163.com 的配置页。'));
        return;
      }
      const now = Date.now();
      const targets = ready.filter((ws) => {
        const askedAt = legacy.get(ws);
        return askedAt === undefined || now - askedAt > legacyRetryMs;
      });
      seq += 1;
      const id = `l${seq}`;
      const replies = [];
      let timer = null;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        locates.delete(id);
        const answered = new Set(replies.map((reply) => reply.ws));
        for (const ws of targets) {
          if (answered.has(ws)) legacy.delete(ws);
          else legacy.set(ws, Date.now());
        }
        resolve({
          tabs: replies.flatMap((reply) => reply.tabs.map((tab) => ({ ...tab, client: reply.ws }))),
          unresponsive: ready.length - answered.size,
        });
      };
      if (!targets.length) {
        finish();
        return;
      }
      timer = setTimeout(finish, locateTimeoutMs);
      locates.set(id, (ws, tabs) => {
        replies.push({ ws, tabs: Array.isArray(tabs) ? tabs : [] });
        if (replies.length >= targets.length) finish();
      });
      for (const ws of targets) safeSend(ws, { type: 'locate', id });
    });
  }

  async function callLocal(method, params = {}, options = {}) {
    if (method === CONNECTIONS_METHOD) {
      const { tabs, unresponsive } = await locateAll();
      return {
        tabs: tabs.map(({ robotId, url, focused, client }) => ({ robotId, url, focused, profile: [...clients].indexOf(client) + 1 })),
        unresponsive,
      };
    }
    const robot = params && params.robot ? String(params.robot) : '';
    let ws = null;
    let tabId;
    if (robot || clients.size > 1) {
      const { tabs, unresponsive } = await locateAll();
      const stale = unresponsive ? `另有 ${unresponsive} 个扩展没有应答（可能没重载新版）。` : '';
      if (robot) {
        const matches = tabs.filter((tab) => String(tab.robotId) === robot);
        if (!matches.length) throw new Error(`没有打开机器人 ${robot} 的配置页。${describeTabs(tabs)}。${stale}`);
        if (new Set(matches.map((tab) => tab.client)).size > 1) {
          throw new Error(`机器人 ${robot} 在多个 Chrome 账号里都开着，请只留一个。`);
        }
        // 同一个账号里开了多个标签页：优先有焦点的，其次最近活跃的。
        matches.sort((a, b) => Number(b.focused) - Number(a.focused) || Number(b.at || 0) - Number(a.at || 0));
        ws = matches[0].client;
        tabId = matches[0].tabId;
      } else {
        const owners = new Set(tabs.map((tab) => tab.client));
        if (owners.size > 1) throw new Error(`连着多个 Chrome 账号（${describeTabs(tabs)}），请用 robot 指定机器人 id。`);
        if (tabs.length) ws = tabs[0].client;
      }
    }
    if (!ws) ws = pickClient();
    if (!ws) throw new Error('扩展没有连上。请确认扩展已加载，并打开着 b.163.com 的配置页。');
    seq += 1;
    const id = `m${seq}`;
    const timeoutMs = Number(options.timeoutMs) || callTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('扩展没有响应，请刷新配置页后重试。'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      safeSend(ws, tabId === undefined ? { type: 'call', id, method, params } : { type: 'call', id, method, params, tabId });
    });
  }

  async function callProxy(method, params = {}, options = {}) {
    const timeoutMs = Number(options.timeoutMs) || callTimeoutMs;
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${port}${RPC_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params, timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new Error(`代理到已有服务器失败：${error && error.message ? error.message : String(error)}`);
    }
    if (!response.ok) throw new Error(`代理到已有服务器失败：HTTP ${response.status}`);
    const json = await response.json();
    if (!json || json.ok === false) throw new Error((json && json.error) || '已有服务器没有返回结果');
    return json.result;
  }

  function call(method, params = {}, options = {}) {
    return mode === 'proxy' ? callProxy(method, params, options) : callLocal(method, params, options);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          reject(new Error('请求体过大'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function reply(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  }

  const httpServer = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || String(req.url || '').split('?')[0] !== RPC_PATH) {
      reply(res, 404, { ok: false, error: 'not found' });
      return;
    }
    // 浏览器页面会带 Origin；只允许扩展来源（本机进程不带 Origin）。
    const origin = String(req.headers.origin || '');
    if (origin && !origin.startsWith('chrome-extension://')) {
      reply(res, 403, { ok: false, error: 'origin not allowed' });
      return;
    }
    let message;
    try {
      message = JSON.parse(await readBody(req));
    } catch (error) {
      reply(res, 400, { ok: false, error: '请求体不是 JSON' });
      return;
    }
    if (!message || typeof message.method !== 'string') {
      reply(res, 400, { ok: false, error: '缺少 method' });
      return;
    }
    try {
      const timeoutMs = Number(message.timeoutMs) || callTimeoutMs;
      const result = await callLocal(message.method, message.params || {}, { timeoutMs });
      reply(res, 200, { ok: true, result });
    } catch (error) {
      reply(res, 200, { ok: false, error: error && error.message ? error.message : String(error) });
    }
  });

  const wss = new WebSocketServer({ server: httpServer });

  wss.on('connection', (ws, req) => {
    const origin = String((req.headers && req.headers.origin) || '');
    if (!origin.startsWith('chrome-extension://')) {
      log(`拒绝连接：Origin=${origin || '(空)'}`);
      try {
        ws.close(1008, 'origin not allowed');
      } catch (error) {
        // 忽略。
      }
      return;
    }

    clients.add(ws);
    log(`扩展已连接（${clients.size} 个）`);
    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(String(raw));
      } catch (error) {
        return;
      }
      if (!data || typeof data.type !== 'string') return;
      if (data.type === 'ping') {
        safeSend(ws, { type: 'pong' });
        return;
      }
      if (data.type === 'located') {
        const locate = locates.get(data.id);
        if (locate) locate(ws, data.tabs);
        return;
      }
      if (data.type !== 'result' || typeof data.id !== 'string') return;
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.ok === false) entry.reject(new Error(data.error || '扩展没有返回结果'));
      else entry.resolve(data);
    });
    ws.on('close', () => {
      clients.delete(ws);
      log(`扩展断开（剩余 ${clients.size} 个）`);
    });
    ws.on('error', () => {});

    safeSend(ws, { type: 'ready' });
  });

  function handleListenError(error) {
    if (error && error.code === 'EADDRINUSE') {
      if (mode !== 'proxy') {
        mode = 'proxy';
        log(`端口 ${port} 已被占用，改为代理到已有服务器`);
        if (typeof options.onProxy === 'function') options.onProxy();
      }
      return;
    }
    log(`本地服务出错：${error && error.message ? error.message : error}`);
    if (typeof options.onError === 'function') options.onError(error);
  }

  // ws 会把底层 http 服务的 error 再发一遍到 WebSocketServer 上，两个都要接。
  httpServer.on('error', handleListenError);
  wss.on('error', handleListenError);

  httpServer.listen(port, '127.0.0.1', () => {
    heartbeat = setInterval(() => {
      for (const ws of clients) safeSend(ws, { type: 'ping' });
    }, heartbeatMs);
    if (heartbeat && typeof heartbeat.unref === 'function') heartbeat.unref();
  });

  function status() {
    if (mode === 'proxy') return { connected: true, proxied: true, port };
    return { connected: clients.size > 0, clients: clients.size, port };
  }

  function close() {
    if (heartbeat) clearInterval(heartbeat);
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('本地服务已关闭'));
    }
    pending.clear();
    for (const ws of clients) {
      try {
        ws.close();
      } catch (error) {
        // 忽略。
      }
    }
    clients.clear();
    return new Promise((resolve) => {
      try {
        wss.close(() => {});
      } catch (error) {
        // 忽略。
      }
      if (mode === 'proxy' || !httpServer.listening) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
    });
  }

  return { port, call, status, close, server: wss, mode: () => mode };
}
