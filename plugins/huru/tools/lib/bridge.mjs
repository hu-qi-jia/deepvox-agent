// 本地 WebSocket 服务：接扩展后台，把 MCP 工具调用转过去。
//
// - 只监听 127.0.0.1
// - 只接受 Origin 是 chrome-extension:// 的连接（网页脚本连不进来）
// - 没有扩展连上时，调用直接返回可读错误
// - 每 20 秒给扩展发一次 ping，让 MV3 服务线程保持唤醒
//
// 端口被占用时会切换成「代理」模式：不监听，把调用转给已经占着端口的那个实例
// （POST /rpc）。这样重启 Claude Code 后留下的孤儿服务器不会让新会话的工具消失。

import http from 'node:http';
import { WebSocketServer } from 'ws';

const HEARTBEAT_MS = 20000;
const CALL_TIMEOUT_MS = 25000;
const RPC_PATH = '/rpc';
const BODY_LIMIT = 2 * 1024 * 1024;

export function createBridge(options = {}) {
  const port = options.port;
  const log = options.log || (() => {});
  const heartbeatMs = options.heartbeatMs || HEARTBEAT_MS;
  const callTimeoutMs = options.callTimeoutMs || CALL_TIMEOUT_MS;

  const clients = new Set();
  const pending = new Map();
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

  async function callLocal(method, params = {}, options = {}) {
    const ws = pickClient();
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
      safeSend(ws, { type: 'call', id, method, params });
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
