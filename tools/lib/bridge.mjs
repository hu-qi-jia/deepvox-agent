// 本地 WebSocket 服务：接扩展后台，把 MCP 工具调用转过去。
//
// - 只监听 127.0.0.1
// - 只接受 Origin 是 chrome-extension:// 的连接（网页脚本连不进来）
// - 没有扩展连上时，调用直接返回可读错误
// - 每 20 秒给扩展发一次 ping，让 MV3 服务线程保持唤醒

import { WebSocketServer } from 'ws';

const HEARTBEAT_MS = 20000;
const CALL_TIMEOUT_MS = 25000;

export function createBridge(options = {}) {
  const port = options.port;
  const log = options.log || (() => {});
  const heartbeatMs = options.heartbeatMs || HEARTBEAT_MS;
  const callTimeoutMs = options.callTimeoutMs || CALL_TIMEOUT_MS;

  const clients = new Set();
  const pending = new Map();
  let seq = 0;
  let heartbeat = null;

  const wss = new WebSocketServer({ host: '127.0.0.1', port });

  function decline(ws, origin) {
    log(`拒绝连接：Origin=${origin || '(空)'}`);
    try {
      ws.close(1008, 'origin not allowed');
    } catch (error) {
      // 忽略。
    }
  }

  wss.on('connection', (ws, req) => {
    const origin = String((req.headers && req.headers.origin) || '');
    if (!origin.startsWith('chrome-extension://')) {
      decline(ws, origin);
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

  wss.on('error', (error) => {
    log(`WebSocket 服务出错：${error && error.message ? error.message : error}`);
    if (typeof options.onError === 'function') options.onError(error);
  });

  heartbeat = setInterval(() => {
    for (const ws of clients) safeSend(ws, { type: 'ping' });
  }, heartbeatMs);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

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

  function status() {
    return { connected: clients.size > 0, clients: clients.size, port };
  }

  function call(method, params = {}) {
    const ws = pickClient();
    if (!ws) {
      return Promise.reject(new Error('扩展没有连上。请确认扩展已加载，并打开着 b.163.com 的配置页。'));
    }
    seq += 1;
    const id = `m${seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('扩展没有响应，请刷新配置页后重试。'));
      }, callTimeoutMs);
      pending.set(id, { resolve, reject, timer });
      safeSend(ws, { type: 'call', id, method, params });
    });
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
    return new Promise((resolve) => wss.close(() => resolve()));
  }

  return { port, call, status, close, server: wss };
}
