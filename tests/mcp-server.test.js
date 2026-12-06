// MCP 服务器的端到端：真进程 + 假扩展（WebSocket）+ stdio 协议 + 版本文件。

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

const root = path.join(__dirname, '..');
const serverFile = path.join(root, 'tools', 'mcp-server.mjs');

function startChild(port, home) {
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, HURU_HOME: home, HURU_MCP_PORT: String(port) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const waiters = [];
  const buffered = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) {
        const message = JSON.parse(line);
        const waiter = waiters.shift();
        if (waiter) waiter(message);
        else buffered.push(message);
      }
      index = buffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => {});

  return {
    child,
    next() {
      if (buffered.length) return Promise.resolve(buffered.shift());
      return new Promise((resolve) => waiters.push(resolve));
    },
    write(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    async call(id, name, args) {
      this.write({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args || {} } });
      const reply = await this.next();
      assert.equal(reply.id, id);
      return JSON.parse(reply.result.content[0].text);
    },
    stop() {
      try {
        child.kill();
      } catch (error) {
        // 忽略。
      }
    },
  };
}

async function connectExtension(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'chrome-extension://fake-extension' });
  const received = [];
  ws.on('message', (raw) => received.push(JSON.parse(String(raw))));
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, received };
}

async function connectWithRetry(port, exited) {
  const deadline = Date.now() + 5000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (exited()) throw new Error('服务器进程已退出');
    try {
      return await connectExtension(port);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError || new Error('连接服务器超时');
}

function pageFields() {
  return [
    { id: 'sceneName', label: '场景名称', kind: 'input', available: true, hidden: false, text: '门店信息查询', count: 6, max: 20 },
    { id: 'promptConfig_processFlow', label: '处理流程', kind: 'rich', available: true, hidden: false, text: '### 步骤1\n进入条件：x\n', count: 13, max: 4000 },
    { id: 'promptConfig_knowledge', label: '场景知识', kind: 'textarea', available: true, hidden: true, text: '', count: 0, max: 20000 },
    { id: 'promptConfig_roleExtension', label: '场景职责', kind: 'rich', available: true, hidden: true, text: '', count: 0, max: 50 },
  ];
}

function responder(method, params) {
  if (method === 'status' || method === 'read_all') {
    return {
      ok: true,
      robotId: '10303',
      sceneName: '门店信息查询',
      sceneId: 99,
      scenes: [{ sceneId: 99, sceneName: '门店信息查询', enabled: true }],
      page: { url: 'https://b.163.com/deepvox/agentbot?id=10303', title: 'AgentBot' },
      fields: pageFields(),
    };
  }
  if (method === 'scan_fields') {
    return {
      ok: true,
      robotId: '10303',
      sceneName: '门店信息查询',
      page: { url: 'https://b.163.com/deepvox/agentbot?id=10303', title: 'AgentBot' },
      fields: [
        { id: 'greeting', tag: 'textarea', kind: 'textarea', label: '开场白话术', maxLength: 1000, visible: true, length: 2 },
      ],
    };
  }
  if (method === 'read_scene') {
    return {
      ok: true,
      robotId: '10303',
      sceneName: params.scene,
      sceneId: 's9',
      structure: ['sceneName', 'rowVersion'],
      rowVersion: 3,
      fields: [
        { id: 'sceneName', label: '场景名称', kind: 'input', available: true, hidden: false, text: params.scene, count: 4, max: 20 },
        { id: 'completionConfig_criteria', label: '完成条件', kind: 'list', available: true, hidden: false, text: '', count: 0, max: null },
      ],
    };
  }
  if (method === 'write_scene') {
    const snapshot = (rowVersion) => ({
      robotId: '10303',
      sceneName: params.scene,
      sceneId: 's9',
      rowVersion,
      fields: [
        { id: 'sceneName', label: '场景名称', kind: 'input', available: true, hidden: false, text: params.scene, count: 4, max: 20 },
        { id: 'completionConfig_criteria', label: '完成条件', kind: 'list', available: true, hidden: false, text: '', count: 0, max: null },
      ],
    });
    return {
      ok: true,
      written: true,
      verified: true,
      robotId: '10303',
      sceneName: params.scene,
      sceneId: 's9',
      rowVersion: 3,
      rowVersionAfter: 4,
      fields: (params.fields || []).map((item) => ({ id: item.key, label: item.key, count: item.text.length, max: 4000 })),
      before: snapshot(3),
      after: snapshot(4),
    };
  }
  if (method === 'write_fields') {
    return {
      ok: true,
      results: (params.fields || []).map((item) => ({ id: item.key, label: item.key, count: 1, max: 4000 })),
    };
  }
  if (method === 'save_page') {
    return { ok: true, label: '保存' };
  }
  return { ok: false, error: `假扩展不认识 ${method}` };
}

async function startServer() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-mcp-e2e-'));
  let lastError = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const port = 49000 + Math.floor(Math.random() * 800);
    const server = startChild(port, home);
    try {
      const extension = await connectWithRetry(port, () => server.child.exitCode !== null);
      // 等服务端把 ready 发出来，再开始用工具。
      await new Promise((resolve) => setTimeout(resolve, 150));
      extension.ws.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type !== 'call') return;
        const result = responder(message.method, message.params || {});
        extension.ws.send(JSON.stringify({ type: 'result', id: message.id, ...result }));
      });
      return { server, extension, home, port };
    } catch (error) {
      lastError = error;
      server.stop();
    }
  }
  throw lastError || new Error('启动 MCP 服务器失败');
}

test('MCP 服务器：初始化、状态、拉取、推送、版本文件', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  server.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  const init = await server.next();
  assert.equal(init.result.protocolVersion, '2025-06-18');

  server.write({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const list = await server.next();
  const names = list.result.tools.map((tool) => tool.name);
  assert.deepEqual(names, ['huru_status', 'huru_scan', 'huru_pull', 'huru_push']);

  const status = await server.call(3, 'huru_status');
  assert.equal(status.connected, true);
  assert.equal(status.scene, '门店信息查询');
  assert.equal(status.fields.length, 4);
  assert.equal(status.fields.find((field) => field.field === '处理流程').count, 13);

  const pulled = await server.call(4, 'huru_pull', { note: '第一次拉取' });
  assert.equal(pulled.ok, true);
  assert.equal(pulled.unchanged, false);
  assert.ok(fs.existsSync(pulled.path), '没有生成版本文件');
  const firstDoc = fs.readFileSync(pulled.path, 'utf8');
  assert.match(firstDoc, /note: 第一次拉取/);
  assert.match(firstDoc, /## 处理流程/);

  const pulledAgain = await server.call(5, 'huru_pull', {});
  assert.equal(pulledAgain.unchanged, true);
  assert.equal(pulledAgain.path, pulled.path);

  const pushed = await server.call(6, 'huru_push', {
    fields: { 处理流程: '### 步骤1\n进入条件：y' },
    note: '改了进入条件',
  });
  assert.equal(pushed.ok, true);
  assert.ok(pushed.version, '推送后没有存版本');
  assert.notEqual(pushed.version, pulled.path);
  assert.match(fs.readFileSync(pushed.version, 'utf8'), /note: 改了进入条件/);

  const latest = fs.readdirSync(path.dirname(pushed.version)).sort().pop();
  assert.equal(path.basename(pushed.version), latest);

  server.write({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'huru_status', arguments: {} } });
  const finalStatus = await server.next();
  assert.equal(finalStatus.result.content[0].type, 'text');

  const scanned = await server.call(8, 'huru_scan', {});
  assert.equal(scanned.ok, true);
  assert.equal(scanned.fields[0].id, 'greeting');

  const other = await server.call(9, 'huru_pull', { scene: '另一个场景' });
  assert.equal(other.ok, true);
  assert.equal(other.scene, '另一个场景');
  assert.equal(other.rowVersion, 3);
  assert.ok(fs.existsSync(other.path), '没有生成版本文件');
  assert.match(other.path, /另一个场景/);
});

test('MCP 服务器：推送文件时校验机器人 / 场景', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const { buildDoc } = await import('../tools/lib/version-doc.mjs');
  const wrongScene = path.join(home, 'wrong.md');
  fs.writeFileSync(
    wrongScene,
    buildDoc({
      robot: '10303',
      scene: '另一个场景',
      sceneId: 1,
      time: 't',
      kind: 'pull',
      note: '',
      fields: [{ label: '处理流程', text: 'x' }],
    }),
    'utf8',
  );

  const rejected = await server.call(1, 'huru_push', { file: wrongScene });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /另一个场景/);

  const rightScene = path.join(home, 'right.md');
  fs.writeFileSync(
    rightScene,
    buildDoc({
      robot: '10303',
      scene: '门店信息查询',
      sceneId: 99,
      time: 't',
      kind: 'pull',
      note: '从文件推送',
      fields: [{ label: '处理流程', text: '### 新内容' }],
    }),
    'utf8',
  );

  const accepted = await server.call(2, 'huru_push', { file: rightScene });
  assert.equal(accepted.ok, true);
  assert.ok(accepted.version);
  assert.match(fs.readFileSync(accepted.version, 'utf8'), /note: 从文件推送/);
});

test('MCP 服务器：写当前页面后默认自动保存，save:false 只改表单', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const auto = await server.call(1, 'huru_push', { fields: { 处理流程: '自动保存' } });
  assert.equal(auto.ok, true, JSON.stringify(auto));
  assert.equal(auto.saved, true);
  assert.match(auto.note, /自动保存/);

  const manual = await server.call(2, 'huru_push', { fields: { 处理流程: '只改表单' }, save: false });
  assert.equal(manual.ok, true, JSON.stringify(manual));
  assert.equal(manual.saved, false);
  assert.match(manual.note, /点「保存」/);
});

test('MCP 服务器：跨场景写入先读后写，前后各存一版快照', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const pushed = await server.call(1, 'huru_push', {
    scene: '另一个场景',
    fields: { 处理流程: '新的流程内容' },
    note: '跨场景测试',
  });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.scene, '另一个场景');
  assert.equal(pushed.verified, true);
  assert.equal(pushed.rowVersionAfter, 4);
  assert.ok(pushed.beforeVersion, '没有写入前快照');
  assert.ok(pushed.version, '没有写入后快照');
  const beforeDoc = fs.readFileSync(pushed.beforeVersion, 'utf8');
  assert.match(beforeDoc, /kind: pull/);
  assert.match(beforeDoc, /写入前快照 · 跨场景测试/);
  const afterDoc = fs.readFileSync(pushed.version, 'utf8');
  assert.match(afterDoc, /kind: push/);
  assert.match(afterDoc, /跨场景测试/);
});

test('MCP 服务器：跨场景写文件时校验场景名', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const { buildDoc } = await import('../tools/lib/version-doc.mjs');
  const file = path.join(home, 'scene.md');
  fs.writeFileSync(
    file,
    buildDoc({
      robot: '10303',
      scene: '另一个场景',
      sceneId: 's9',
      time: 't',
      kind: 'pull',
      note: '',
      fields: [{ label: '处理流程', text: 'x' }],
    }),
    'utf8',
  );

  const rejected = await server.call(1, 'huru_push', { scene: '不同的场景', file });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /另一个场景/);

  const accepted = await server.call(2, 'huru_push', { scene: '另一个场景', file });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.scene, '另一个场景');
});

test('MCP 服务器：文件正文里的 ## 标题不会被当成未知字段', async (t) => {
  const { server, extension, home } = await startServer();
  t.after(() => {
    server.stop();
    try {
      extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  const { buildDoc } = await import('../tools/lib/version-doc.mjs');
  const file = path.join(home, 'heading.md');
  fs.writeFileSync(
    file,
    buildDoc({
      robot: '10303',
      scene: '门店信息查询',
      sceneId: 99,
      time: 't',
      kind: 'pull',
      note: '',
      fields: [{ label: '场景知识', text: '## 场景说明\n- 正文\n\n## 处理流程话术\n\n### [S01]\n话术' }],
    }),
    'utf8',
  );

  const pushed = await server.call(1, 'huru_push', { file });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
});

test('MCP 服务器：非扩展来源的连接会被拒绝', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-mcp-origin-'));
  let server = null;
  let ws = null;
  let opened = false;

  for (let attempt = 0; attempt < 6 && !opened; attempt += 1) {
    const port = 49900 + Math.floor(Math.random() * 90);
    server = startChild(port, home);
    await new Promise((resolve) => setTimeout(resolve, 300));
    ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://evil.example' });
    // 走到 open 说明服务器起来了；起不来会直接 error。
    opened = await new Promise((resolve) => {
      ws.once('open', () => resolve(true));
      ws.once('error', () => resolve(false));
    });
    if (!opened) {
      ws.close();
      ws = null;
      server.stop();
      server = null;
    }
  }

  t.after(() => {
    if (server) server.stop();
    if (ws) {
      try {
        ws.close();
      } catch (error) {
        // 忽略。
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  assert.ok(server, '服务器没有启动');
  const outcome = await new Promise((resolve) => {
    ws.once('close', (code) => resolve({ closed: true, code }));
    setTimeout(() => resolve({ closed: false, code: 0 }), 1500);
  });
  assert.equal(outcome.closed, true, '网页来源的连接不应该保持');
});

test('MCP 服务器：端口被占用时代理到已有实例', async (t) => {
  const homeA = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-proxy-a-'));
  const homeB = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-proxy-b-'));
  const port = 49000 + Math.floor(Math.random() * 800);
  const a = startChild(port, homeA);
  let extension = null;
  try {
    extension = await connectWithRetry(port, () => a.child.exitCode !== null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    extension.ws.on('message', (raw) => {
      const message = JSON.parse(String(raw));
      if (message.type !== 'call') return;
      const result = responder(message.method, message.params || {});
      extension.ws.send(JSON.stringify({ type: 'result', id: message.id, ...result }));
    });
    a.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    await a.next();

    const b = startChild(port, homeB);
    try {
      await new Promise((resolve) => setTimeout(resolve, 700));
      b.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
      const init = await b.next();
      assert.equal(init.result.protocolVersion, '2025-06-18');
      const status = await b.call(2, 'huru_status');
      assert.equal(status.connected, true, JSON.stringify(status));
      assert.equal(status.scene, '门店信息查询');
    } finally {
      b.stop();
    }
  } finally {
    a.stop();
    if (extension) {
      try {
        extension.ws.close();
      } catch (error) {
        // 忽略。
      }
    }
    fs.rmSync(homeA, { recursive: true, force: true });
    fs.rmSync(homeB, { recursive: true, force: true });
  }
});
