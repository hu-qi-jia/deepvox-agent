// MCP 服务器的端到端：真进程 + 假扩展（WebSocket）+ stdio 协议 + 版本文件。

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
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
  try {
    await new Promise((resolve, reject) => {
      // 端口被别人占着时，对方可能接受连接却不应答握手；没有超时就会一直卡住。
      const timer = setTimeout(() => reject(new Error('WebSocket 握手超时')), 2000);
      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  } catch (error) {
    ws.on('error', () => {});
    ws.terminate();
    throw error;
  }
  return { ws, received };
}

/** 让系统分配一个当前空闲的端口：随机端口可能撞上别的进程正在听的端口（实测撞过 svchost）。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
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

function globalFields() {
  return [
    { id: 'roleAndStyle_name', label: '角色名称', kind: 'input', available: true, hidden: false, text: '小助手', count: 3, max: 30 },
    { id: 'roleAndStyle_globalRedLines', label: '全局红线', kind: 'list', available: true, hidden: false, text: '不得承诺退款。', count: 1, max: 30 },
    {
      id: 'intentExamples_examples',
      label: '意图调教',
      kind: 'examples',
      available: true,
      hidden: false,
      text: '### 示例 1\n用户输入：我想买豆浆机\n命中场景：门店信息查询\n原因：购买意图',
      count: 1,
      max: 100,
    },
  ];
}

function responder(method, params) {
  if (method === 'status' || method === 'read_all') {
    return {
      ok: true,
      robotId: '10303',
      sceneName: '门店信息查询',
      sceneId: 99,
      target: 'scene',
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
        {
          id: 'completionConfig_criteria',
          label: '完成条件',
          kind: 'list',
          available: true,
          hidden: false,
          text: '用户没有其他问题',
          count: 1,
          max: 40,
        },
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
  if (method === 'read_global') {
    return {
      ok: true,
      robotId: '10303',
      sceneName: '全局配置',
      sceneId: null,
      target: 'global',
      structure: ['roleAndStyle', 'intentExamples'],
      rowVersion: 5,
      fields: globalFields(),
    };
  }
  if (method === 'write_global') {
    const snapshot = (rowVersion) => ({
      robotId: '10303',
      sceneName: '全局配置',
      sceneId: null,
      target: 'global',
      rowVersion,
      fields: globalFields(),
    });
    return {
      ok: true,
      written: true,
      verified: true,
      robotId: '10303',
      sceneName: '全局配置',
      sceneId: null,
      target: 'global',
      rowVersion: 5,
      rowVersionAfter: 6,
      fields: (params.fields || []).map((item) => ({ id: item.key, label: item.key, count: 1, max: 30 })),
      before: snapshot(5),
      after: snapshot(6),
    };
  }
  if (method === 'save_page') {
    return { ok: true, label: '保存' };
  }
  if (method === 'create_scene') {
    return { ok: true, created: true, verified: true, robotId: '10303', sceneName: params.scene, sceneId: 's-new' };
  }
  if (method === 'delete_scene') {
    return { ok: true, deleted: true, verified: true, robotId: '10303', sceneName: params.scene, sceneId: 's9' };
  }
  if (method === 'reload_page') {
    return { ok: true, reload: true, restore: params };
  }
  if (method === 'publish') {
    const base = { robotId: '10303', status: 3, statusText: '有更新', draftRevision: 12, versionName: params.versionName || '', updateNote: params.updateNote || '' };
    if (params.confirm !== true) {
      return { ok: true, dryRun: true, published: false, ...base, problems: params.versionName === '要检查' ? ['全局配置：角色名称未填写'] : [] };
    }
    return {
      ok: true,
      published: true,
      ...base,
      after: { status: 2, statusText: '就绪', version: { versionNo: 13, versionName: params.versionName || '', publishedAt: 1 } },
    };
  }
  if (method === 'huru_variable') {
    const variable = {
      id: 7,
      code: 'device_name',
      name: '设备名称',
      description: '',
      varType: 1,
      varTypeLabel: '字符',
      mapFieldName: '',
      relatedEntitySwitch: false,
      entityId: null,
      presetType: 2,
    };
    if (params.action === 'list') return { ok: true, robotId: '10303', total: 1, variables: [variable] };
    if (params.action === 'create') {
      return { ok: true, robotId: '10303', created: true, verified: true, variable: { ...variable, id: 8, code: params.code, name: params.name } };
    }
    if (params.action === 'update') {
      return { ok: true, robotId: '10303', updated: true, verified: true, before: variable, variable: { ...variable, name: params.name } };
    }
    if (params.action === 'delete') return { ok: true, robotId: '10303', deleted: true, verified: true, before: variable };
    return { ok: false, error: '假扩展不认识这个 action' };
  }
  if (method === 'voice') {
    return { ok: true, robotId: '10303', action: params.action, received: params };
  }
  if (method === 'faq') {
    return { ok: true, robotId: '10303', action: params.action, received: params };
  }
  return { ok: false, error: `假扩展不认识 ${method}` };
}

async function startServer(options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-mcp-e2e-'));
  let lastError = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const port = await freePort();
    const server = startChild(port, home);
    try {
      const extension = await connectWithRetry(port, () => server.child.exitCode !== null);
      // 等服务端把 ready 发出来，再开始用工具。
      await new Promise((resolve) => setTimeout(resolve, 150));
      const calls = [];
      extension.ws.on('message', (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type === 'locate') {
          const tabs = [{ tabId: 1, robotId: '10303', url: 'https://b.163.com/deepvox/agentbot?id=10303', focused: true, at: Date.now() }];
          extension.ws.send(JSON.stringify({ type: 'located', id: message.id, tabs }));
          return;
        }
        if (message.type !== 'call') return;
        calls.push({ method: message.method, params: message.params || {} });
        let result = responder(message.method, message.params || {});
        if (options.reloadFails && message.method === 'reload_page') result = { ok: false, error: '页面没有响应' };
        if (options.pageTarget === 'global' && (message.method === 'status' || message.method === 'read_all')) {
          result = { ...result, target: 'global', sceneName: '全局配置', sceneId: null };
        }
        extension.ws.send(JSON.stringify({ type: 'result', id: message.id, ...result }));
      });
      return { server, extension, home, port, calls };
    } catch (error) {
      lastError = error;
      server.stop();
    }
  }
  throw lastError || new Error('启动 MCP 服务器失败');
}

test('MCP 服务器：端口被不会应答的监听占用时，握手超时不卡死', async () => {
  const blackHole = net.createServer(() => {});
  await new Promise((resolve) => blackHole.listen(0, '127.0.0.1', resolve));
  const started = Date.now();
  await assert.rejects(() => connectExtension(blackHole.address().port), /握手超时/);
  assert.ok(Date.now() - started < 4000);
  blackHole.close();
});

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
  assert.deepEqual(names, ['huru_status', 'huru_scan', 'huru_pull', 'huru_push', 'huru_create_scene', 'huru_delete_scene', 'huru_mode', 'huru_test', 'huru_davinci', 'huru_publish', 'huru_variable', 'huru_voice', 'huru_faq']);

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
  assert.match(firstDoc, /## 完成条件\n\n用户没有其他问题/, '当前页面的快照并进了接口读到的列表类字段');
  assert.equal(pulled.fields.length, 5);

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

test('MCP 服务器：写当前页面后默认自动保存并刷新，save:false 只改表单不刷新', async (t) => {
  const { server, extension, home, calls } = await startServer();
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
  assert.equal(auto.refreshed, true);
  assert.match(auto.note, /页面已自动刷新/);
  // 刷新排在保存和回读之后，停在当前场景上。
  const order = calls.map((call) => call.method);
  assert.ok(order.indexOf('reload_page') > order.indexOf('save_page'), '应该先保存再刷新');
  assert.ok(order.indexOf('reload_page') > order.indexOf('read_all'), '应该先回读存版本再刷新');
  assert.deepEqual(calls.find((call) => call.method === 'reload_page').params, { target: 'scene', sceneName: '门店信息查询' });

  const manual = await server.call(2, 'huru_push', { fields: { 处理流程: '只改表单' }, save: false });
  assert.equal(manual.ok, true, JSON.stringify(manual));
  assert.equal(manual.saved, false);
  assert.match(manual.note, /点「保存」/);
  assert.equal(manual.refreshed, undefined, 'save: false 不应该刷新');
  assert.equal(calls.filter((call) => call.method === 'reload_page').length, 1, 'save: false 不应该再刷新一次');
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
    const port = await freePort();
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
  const port = await freePort();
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

function cleanup(t, started) {
  t.after(() => {
    started.server.stop();
    try {
      started.extension.ws.close();
    } catch (error) {
      // 忽略。
    }
    fs.rmSync(started.home, { recursive: true, force: true });
  });
}

test('MCP 服务器：读全局配置走接口，快照存到「全局配置」目录', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const pulled = await server.call(1, 'huru_pull', { target: 'global' });
  assert.equal(pulled.ok, true, JSON.stringify(pulled));
  assert.equal(pulled.target, 'global');
  assert.equal(pulled.scene, '全局配置');
  assert.equal(pulled.rowVersion, 5);
  assert.ok(calls.some((call) => call.method === 'read_global'));
  assert.equal(calls.some((call) => call.method === 'read_all'), false, '不读页面表单');
  assert.match(pulled.path, /全局配置/);
  const doc = fs.readFileSync(pulled.path, 'utf8');
  assert.match(doc, /## 全局红线\n\n不得承诺退款。/);
  assert.match(doc, /## 意图调教/);
  assert.match(doc, /命中场景：门店信息查询/);
});

test('MCP 服务器：写全局配置走接口，前后各存一版快照', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const pushed = await server.call(1, 'huru_push', {
    target: 'global',
    fields: { 全局红线: '不得承诺退款。\n不得虚构政策。' },
    note: '加一条红线',
  });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.target, 'global');
  assert.equal(pushed.scene, '全局配置');
  assert.equal(pushed.verified, true);
  assert.equal(pushed.rowVersionAfter, 6);
  assert.ok(pushed.beforeVersion, '没有写入前快照');
  assert.ok(pushed.version, '没有写入后快照');
  assert.match(fs.readFileSync(pushed.beforeVersion, 'utf8'), /kind: pull/);
  assert.match(fs.readFileSync(pushed.version, 'utf8'), /kind: push/);
  assert.match(pushed.version, /全局配置/);
  const write = calls.find((call) => call.method === 'write_global');
  assert.deepEqual(write.params.fields, [{ key: '全局红线', text: '不得承诺退款。\n不得虚构政策。' }]);
  assert.equal(calls.some((call) => call.method === 'write_fields'), false);
});

test('MCP 服务器：当前页面带列表类字段时整批改走接口，写完自动刷新', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const pushed = await server.call(1, 'huru_push', { fields: { 完成条件: '已确认用户没有其他问题' } });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.currentPage, true);
  assert.equal(pushed.refreshed, true);
  assert.match(pushed.note, /页面已自动刷新/);
  const write = calls.find((call) => call.method === 'write_scene');
  assert.equal(write.params.scene, '门店信息查询');
  assert.deepEqual(write.params.fields, [{ key: '完成条件', text: '已确认用户没有其他问题' }]);
  assert.equal(calls.some((call) => call.method === 'write_fields'), false, '没有写页面表单');
  assert.equal(calls.some((call) => call.method === 'save_page'), false, '没有点页面保存');
  assert.deepEqual(calls.find((call) => call.method === 'reload_page').params, { target: 'scene', sceneName: '门店信息查询' });
});

test('MCP 服务器：当前页面是全局配置时一律走接口，不写页面表单', async (t) => {
  const started = await startServer({ pageTarget: 'global' });
  cleanup(t, started);
  const { server, calls } = started;

  const pushed = await server.call(1, 'huru_push', { fields: { 沉默提醒话术: '您好，还在吗', 兜底触发轮数: '3' } });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.currentPage, true);
  assert.equal(pushed.refreshed, true);
  const write = calls.find((call) => call.method === 'write_global');
  assert.deepEqual(write.params.fields, [
    { key: '沉默提醒话术', text: '您好，还在吗' },
    { key: '兜底触发轮数', text: '3' },
  ]);
  assert.equal(calls.some((call) => call.method === 'write_fields'), false, '没有写页面表单');
  assert.equal(calls.some((call) => call.method === 'save_page'), false, '没有点页面保存');
  assert.deepEqual(calls.find((call) => call.method === 'reload_page').params, { target: 'global', sceneName: '' });
});

test('MCP 服务器：refresh: false 时不刷新，只提示手动刷新', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const pushed = await server.call(1, 'huru_push', { scene: '另一个场景', fields: { 处理流程: '不刷新' }, refresh: false });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.refreshed, false);
  assert.match(pushed.note, /请手动刷新页面/);
  assert.equal(calls.some((call) => call.method === 'reload_page'), false, 'refresh: false 不应该刷新');
});

test('MCP 服务器：刷新失败时写入仍然算成功，并提示手动刷新', async (t) => {
  const started = await startServer({ reloadFails: true });
  cleanup(t, started);
  const { server } = started;

  const pushed = await server.call(1, 'huru_push', { scene: '另一个场景', fields: { 处理流程: '刷新失败' } });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.refreshed, false);
  assert.match(pushed.note, /自动刷新没有成功/);
});

test('MCP 服务器：全局快照按全局写；全局文件和场景文件不会互相写错', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, home, calls } = started;

  const { buildDoc } = await import('../tools/lib/version-doc.mjs');
  const globalFile = path.join(home, 'global.md');
  fs.writeFileSync(
    globalFile,
    buildDoc({
      robot: '10303',
      scene: '全局配置',
      sceneId: '',
      time: 't',
      kind: 'pull',
      note: '',
      fields: [{ label: '全局红线', text: '不得承诺退款。' }],
    }),
    'utf8',
  );
  const sceneFile = path.join(home, 'scene.md');
  fs.writeFileSync(
    sceneFile,
    buildDoc({
      robot: '10303',
      scene: '门店信息查询',
      sceneId: 99,
      time: 't',
      kind: 'pull',
      note: '',
      fields: [{ label: '处理流程', text: 'x' }],
    }),
    'utf8',
  );

  const asGlobal = await server.call(1, 'huru_push', { file: globalFile });
  assert.equal(asGlobal.ok, true, JSON.stringify(asGlobal));
  assert.equal(asGlobal.target, 'global');
  assert.ok(calls.some((call) => call.method === 'write_global'));

  const withScene = await server.call(2, 'huru_push', { scene: '门店信息查询', file: globalFile });
  assert.equal(withScene.ok, false);
  assert.match(withScene.error, /全局配置的快照/);

  const toGlobal = await server.call(3, 'huru_push', { target: 'global', file: sceneFile });
  assert.equal(toGlobal.ok, false);
  assert.match(toGlobal.error, /不能写全局配置/);

  const badTarget = await server.call(4, 'huru_push', { target: 'robot', fields: { 处理流程: 'x' } });
  assert.equal(badTarget.ok, false);
  assert.match(badTarget.error, /不认识的 target/);
});

test('MCP 服务器：新建和删除场景走接口；删除要先确认并自动备份', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const created = await server.call(1, 'huru_create_scene', { scene: '测试3' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.scene, '测试3');
  assert.equal(created.sceneId, 's-new');
  assert.equal(created.refreshed, true);
  assert.ok(calls.some((call) => call.method === 'create_scene' && call.params.scene === '测试3'));
  assert.deepEqual(calls.find((call) => call.method === 'reload_page').params, { target: 'scene', sceneName: '测试3' });

  const noName = await server.call(2, 'huru_create_scene', {});
  assert.equal(noName.ok, false);
  assert.match(noName.error, /要指定场景名称/);

  const unconfirmed = await server.call(3, 'huru_delete_scene', { scene: '另一个场景' });
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.error, /confirm: true/);
  assert.equal(calls.some((call) => call.method === 'delete_scene'), false, '没确认就不应该调接口');

  const deleted = await server.call(4, 'huru_delete_scene', { scene: '另一个场景', confirm: true });
  assert.equal(deleted.ok, true, JSON.stringify(deleted));
  assert.equal(deleted.refreshed, true);
  assert.ok(deleted.backup && fs.existsSync(deleted.backup), '删除前应该存一版备份');
  assert.match(fs.readFileSync(deleted.backup, 'utf8'), /删除前备份/);
  assert.ok(calls.some((call) => call.method === 'delete_scene' && call.params.scene === '另一个场景'));
  // 页面停在「门店信息查询」上，不是被删的那个：刷新后还停在原处。
  assert.deepEqual(calls.filter((call) => call.method === 'reload_page').pop().params, { target: 'scene', sceneName: '门店信息查询' });
});

test('MCP 服务器：读取开关切到 local 后只读本地快照，不碰页面', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, home, calls } = started;

  const live = await server.call(1, 'huru_pull', { scene: '另一个场景' });
  assert.equal(live.ok, true, JSON.stringify(live));

  const before = await server.call(2, 'huru_mode', {});
  assert.equal(before.readMode, 'live');

  const switched = await server.call(3, 'huru_mode', { read: 'local' });
  assert.equal(switched.ok, true, JSON.stringify(switched));
  assert.equal(switched.readMode, 'local');
  assert.ok(fs.existsSync(path.join(home, 'config.json')), '开关应该写进 .huru/config.json');

  const status = await server.call(4, 'huru_status');
  assert.equal(status.readMode, 'local');
  assert.match(status.rule, /本地模式/);

  const callCount = calls.length;
  const local = await server.call(5, 'huru_pull', { scene: '另一个场景', includeText: true });
  assert.equal(local.ok, true, JSON.stringify(local));
  assert.equal(local.source, 'local');
  assert.equal(local.path, live.path);
  assert.equal(calls.length, callCount, '本地模式不应该调用扩展');
  assert.match(local.content, /## 场景名称/);

  const missing = await server.call(6, 'huru_pull', { scene: '没有快照的场景' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /本地没有「没有快照的场景」的快照/);

  const pushed = await server.call(7, 'huru_push', { scene: '另一个场景', fields: { 处理流程: 'x' } });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  assert.equal(pushed.readMode, 'local');
  assert.match(pushed.note, /本地模式/);

  const bad = await server.call(8, 'huru_mode', { read: 'sometimes' });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /只能是/);

  const back = await server.call(9, 'huru_mode', { read: 'live' });
  assert.equal(back.readMode, 'live');
  const after = await server.call(10, 'huru_status');
  assert.equal(after.readMode, 'live');
});

test('MCP 服务器：huru_pull 传 fields 只把指定字段写进快照，推送时也只写这些', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const partial = await server.call(1, 'huru_pull', { fields: ['处理流程'] });
  assert.equal(partial.ok, true, JSON.stringify(partial));
  assert.equal(partial.fields.length, 1);
  const doc = fs.readFileSync(partial.path, 'utf8');
  assert.match(doc, /^fields: 处理流程$/m);
  assert.match(doc, /## 处理流程/);
  assert.doesNotMatch(doc, /## 场景名称/);
  assert.doesNotMatch(doc, /## 完成条件/);

  // 同样的字段再拉一次：内容没变，不新建
  const again = await server.call(2, 'huru_pull', { fields: ['处理流程'] });
  assert.equal(again.unchanged, true);
  assert.equal(again.path, partial.path);

  // 换一组字段：范围不同，要新建
  const other = await server.call(3, 'huru_pull', { fields: ['场景名称', '完成条件'] });
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.notEqual(other.path, partial.path);
  const otherDoc = fs.readFileSync(other.path, 'utf8');
  assert.match(otherDoc, /^fields: 场景名称、完成条件$/m);
  assert.match(otherDoc, /## 场景名称/);
  assert.match(otherDoc, /## 完成条件/);
  assert.doesNotMatch(otherDoc, /## 处理流程/);

  // 不认识的字段名直接报错
  const unknown = await server.call(4, 'huru_pull', { fields: ['不存在的字段'] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /不认识的字段：不存在的字段/);

  // 全量拉取：和按字段的版本覆盖范围不同，要新建，而且不带 fields 行
  const full = await server.call(5, 'huru_pull', {});
  assert.equal(full.ok, true, JSON.stringify(full));
  assert.equal(full.unchanged, false);
  assert.doesNotMatch(fs.readFileSync(full.path, 'utf8'), /^fields:/m);

  // 按字段的快照推回去：只写文件里有的字段
  const pushed = await server.call(6, 'huru_push', { file: partial.path });
  assert.equal(pushed.ok, true, JSON.stringify(pushed));
  const write = calls.find((call) => call.method === 'write_fields');
  assert.deepEqual(write.params.fields.map((item) => item.key), ['处理流程']);
});

test('MCP 服务器：本地模式按字段拉取，从最新全量快照里摘出指定字段', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const live = await server.call(1, 'huru_pull', { scene: '另一个场景' });
  assert.equal(live.ok, true, JSON.stringify(live));
  await server.call(2, 'huru_mode', { read: 'local' });

  const callCount = calls.length;
  const partial = await server.call(3, 'huru_pull', { scene: '另一个场景', fields: ['场景名称'] });
  assert.equal(partial.ok, true, JSON.stringify(partial));
  assert.equal(partial.source, 'local');
  assert.equal(calls.length, callCount, '本地模式不应该调用扩展');
  const doc = fs.readFileSync(partial.path, 'utf8');
  assert.match(doc, /^fields: 场景名称$/m);
  assert.match(doc, /## 场景名称/);
  assert.doesNotMatch(doc, /## 完成条件/);

  // 再摘一次：从全量快照里摘，不会因为上一版是小快照而丢字段
  const other = await server.call(4, 'huru_pull', { scene: '另一个场景', fields: ['完成条件'] });
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.match(fs.readFileSync(other.path, 'utf8'), /## 完成条件/);

  const unknown = await server.call(5, 'huru_pull', { scene: '另一个场景', fields: ['不存在的字段'] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /不认识的字段/);
});

test('MCP 服务器：变量管理——列表、新建、编辑存快照、删除要先确认，写完刷新', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const listed = await server.call(1, 'huru_variable', { action: 'list' });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.variables.length, 1);
  assert.equal(listed.variables[0].code, 'device_name');
  assert.equal(calls.some((call) => call.method === 'reload_page'), false, '只读不刷新');

  const created = await server.call(2, 'huru_variable', { action: 'create', code: 'device_model', name: '设备型号', varType: '字符' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.variable.code, 'device_model');
  assert.equal(created.refreshed, true);
  // 页面停在「门店信息查询」上：刷新后还停在那里。
  assert.deepEqual(calls.find((call) => call.method === 'reload_page').params, { target: 'scene', sceneName: '门店信息查询' });

  const updated = await server.call(3, 'huru_variable', { action: 'update', code: 'device_name', name: '设备名称（新）' });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.ok(updated.backup && fs.existsSync(updated.backup), '编辑前应该存一版变量快照');
  const backup = fs.readFileSync(updated.backup, 'utf8');
  assert.match(backup, /scene: 变量/);
  assert.match(backup, /编辑前备份/);
  assert.match(backup, /## code\n\ndevice_name/);
  assert.match(backup, /## 变量名称\n\n设备名称\n/);

  const unconfirmed = await server.call(4, 'huru_variable', { action: 'delete', code: 'device_name' });
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.error, /confirm: true/);
  assert.equal(calls.some((call) => call.method === 'huru_variable' && call.params.action === 'delete'), false, '没确认就不应该调接口');

  const deleted = await server.call(5, 'huru_variable', { action: 'delete', code: 'device_name', confirm: true });
  assert.equal(deleted.ok, true, JSON.stringify(deleted));
  assert.match(fs.readFileSync(deleted.backup, 'utf8'), /删除前备份/);
  assert.equal(deleted.refreshed, true);

  const unknown = await server.call(6, 'huru_variable', { action: 'rename' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /action 只能是 list、create、update 或 delete/);
});

test('MCP 服务器：发布——不带 confirm 只检查，带 confirm 才发布并刷新', async (t) => {
  const started = await startServer();
  cleanup(t, started);
  const { server, calls } = started;

  const check = await server.call(1, 'huru_publish', { versionName: '要检查', updateNote: '说明' });
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.equal(check.published, false);
  assert.deepEqual(check.problems, ['全局配置：角色名称未填写']);
  assert.equal(check.draftRevision, 12);
  assert.equal(check.statusText, '有更新');
  assert.match(check.note, /未发布/);
  assert.equal(calls.some((call) => call.method === 'reload_page'), false, '只检查不刷新');

  const fetched = calls.find((call) => call.method === 'publish');
  assert.equal(fetched.params.confirm, undefined, '没确认就不传 confirm');

  const published = await server.call(2, 'huru_publish', { versionName: '售后分流优化', updateNote: '修流程4', confirm: true });
  assert.equal(published.ok, true, JSON.stringify(published));
  assert.equal(published.published, true);
  assert.equal(published.after.statusText, '就绪');
  assert.equal(published.after.version.versionNo, 13);
  assert.equal(published.after.version.versionName, '售后分流优化');
  assert.equal(published.refreshed, true);
  assert.ok(calls.some((call) => call.method === 'publish' && call.params.confirm === true));

  const tooLong = await server.call(3, 'huru_publish', { versionName: '一'.repeat(21), confirm: true });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /版本名最多 20 个字/);

  const noteLong = await server.call(4, 'huru_publish', { updateNote: '说'.repeat(101), confirm: true });
  assert.equal(noteLong.ok, false);
  assert.match(noteLong.error, /更新内容最多 100 个字/);
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 第二个 Chrome 账号里的假扩展：机器人 8888。 */
function secondResponder(method, params) {
  const robotId = '8888';
  if (method === 'status' || method === 'read_all') {
    return {
      ok: true,
      robotId,
      sceneName: '售后服务咨询',
      sceneId: 7,
      target: 'scene',
      scenes: [],
      page: { url: `https://b.163.com/deepvox/agentbot?id=${robotId}`, title: 'AgentBot' },
      fields: pageFields(),
    };
  }
  if (method === 'read_global') {
    return { ok: true, robotId, sceneName: '全局配置', sceneId: null, target: 'global', structure: [], rowVersion: 1, fields: globalFields() };
  }
  if (method === 'write_global') {
    return { ok: true, written: true, verified: true, robotId, fields: [], before: null, after: null };
  }
  if (method === 'reload_page') return { ok: true, reload: true, restore: params };
  return { ok: false, error: `第二个假扩展不认识 ${method}` };
}

test('MCP 服务器：两个 Chrome 账号各开一个机器人，按 robot 路由', async (t) => {
  const { server, extension, home, port, calls } = await startServer();
  const second = await connectExtension(port);
  const secondCalls = [];
  second.ws.on('message', (raw) => {
    const message = JSON.parse(String(raw));
    if (message.type === 'locate') {
      const tabs = [{ tabId: 2, robotId: '8888', url: 'https://b.163.com/deepvox/agentbot?id=8888', focused: false, at: Date.now() }];
      second.ws.send(JSON.stringify({ type: 'located', id: message.id, tabs }));
      return;
    }
    if (message.type !== 'call') return;
    secondCalls.push({ method: message.method, params: message.params || {}, tabId: message.tabId });
    second.ws.send(JSON.stringify({ type: 'result', id: message.id, ...secondResponder(message.method, message.params || {}) }));
  });
  t.after(() => {
    server.stop();
    extension.ws.close();
    second.ws.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await delay(150);

  const status = await server.call(1, 'huru_status');
  assert.equal(status.ok, true);
  assert.deepEqual(
    Object.fromEntries(status.connections.map((item) => [item.robotId, item.profile])),
    { 10303: 1, 8888: 2 },
  );
  assert.match(status.note, /连着多个 Chrome 账号/);
  assert.equal(status.robotId, undefined, '没指定 robot 时不替用户挑一个');

  const blocked = await server.call(2, 'huru_scan');
  assert.equal(blocked.connected, false);
  assert.match(blocked.error, /连着多个 Chrome 账号/);

  const secondStatus = await server.call(3, 'huru_status', { robot: '8888' });
  assert.equal(secondStatus.robotId, '8888');
  assert.deepEqual(secondCalls.at(-1), { method: 'status', params: { robot: '8888' }, tabId: 2 });
  assert.equal(
    calls.some((item) => item.method === 'status' && item.params.robot === '8888'),
    false,
    '没有发给第一个账号',
  );

  const missing = await server.call(4, 'huru_status', { robot: '9999' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有打开机器人 9999 的配置页/);
  assert.match(missing.error, /已打开的机器人：(10303、8888|8888、10303)/);

  const pushed = await server.call(5, 'huru_push', { robot: '8888', target: 'global', fields: { 角色名称: '小助手' } });
  assert.equal(pushed.ok, true);
  assert.equal(pushed.robotId, '8888');
  const write = secondCalls.find((item) => item.method === 'write_global');
  assert.equal(write.params.robot, '8888', '页面要靠它核对机器人');
  assert.equal(write.tabId, 2);
  assert.equal(
    calls.some((item) => item.method === 'write_global'),
    false,
    '没有写到第一个账号',
  );
});

test('MCP 服务器：没重载的旧扩展不应答定位，只等一次就不再问它', async (t) => {
  const { server, extension, home, port } = await startServer();
  const old = await connectExtension(port);
  t.after(() => {
    server.stop();
    extension.ws.close();
    old.ws.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  await delay(150);

  const started = Date.now();
  const first = await server.call(1, 'huru_status');
  const waited = Date.now() - started;
  assert.equal(first.ok, true);
  assert.equal(first.robotId, '10303');
  assert.match(first.warning, /有 1 个扩展没有应答/);
  assert.ok(waited >= 2500, `应该等过一次定位超时，实际 ${waited}ms`);

  const again = Date.now();
  const second = await server.call(2, 'huru_status');
  assert.equal(second.ok, true);
  assert.ok(Date.now() - again < 1500, '第二次不该再等');
});

test('MCP 服务器：huru_voice 转发给扩展，删除替换词要 confirm', async (t) => {
  const { server, extension, home, calls } = await startServer();
  t.after(() => {
    server.stop();
    extension.ws.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const listed = await server.call(1, 'huru_voice', { action: 'replace_list' });
  assert.equal(listed.ok, true);
  assert.equal(listed.action, 'replace_list');
  assert.equal(calls.find((item) => item.method === 'voice').params.action, 'replace_list');

  const unknown = await server.call(2, 'huru_voice', { action: 'nope' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /action 只能是/);

  const noConfirm = await server.call(3, 'huru_voice', { action: 'replace_delete', id: 5 });
  assert.equal(noConfirm.ok, false);
  assert.match(noConfirm.error, /confirm: true/);
  assert.equal(calls.filter((item) => item.method === 'voice').length, 1, '没确认就不发给扩展');

  const deleted = await server.call(4, 'huru_voice', { action: 'replace_delete', id: 5, confirm: true });
  assert.equal(deleted.ok, true);
  assert.equal(calls.filter((item) => item.method === 'voice').length, 2);
});

test('MCP 服务器：huru_faq 转发给扩展，删 FAQ 和删分组都要 confirm', async (t) => {
  const { server, extension, home, calls } = await startServer();
  t.after(() => {
    server.stop();
    extension.ws.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  const created = await server.call(1, 'huru_faq', { action: 'category_create', name: '售后' });
  assert.equal(created.ok, true);
  assert.equal(created.action, 'category_create');
  const forwarded = calls.find((item) => item.method === 'faq');
  assert.equal(forwarded.params.action, 'category_create');
  assert.equal(forwarded.params.name, '售后');

  const unknown = await server.call(2, 'huru_faq', { action: 'nope' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /action 只能是/);

  const noConfirm = await server.call(3, 'huru_faq', { action: 'delete', id: 5 });
  assert.equal(noConfirm.ok, false);
  assert.match(noConfirm.error, /confirm: true/);
  const noConfirmCategory = await server.call(4, 'huru_faq', { action: 'category_delete', id: 9 });
  assert.equal(noConfirmCategory.ok, false);
  assert.match(noConfirmCategory.error, /confirm: true/);
  assert.equal(calls.filter((item) => item.method === 'faq').length, 1, '没确认就不发给扩展');

  const deleted = await server.call(5, 'huru_faq', { action: 'delete', id: 5, confirm: true });
  assert.equal(deleted.ok, true);
  const removedCategory = await server.call(6, 'huru_faq', { action: 'category_delete', id: 9, confirm: true });
  assert.equal(removedCategory.ok, true);
  assert.equal(calls.filter((item) => item.method === 'faq').length, 3);
});
