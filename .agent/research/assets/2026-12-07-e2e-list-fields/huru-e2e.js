// 临时端到端脚本：拉起仓库里的 MCP 服务器（真实扩展连上来），按步骤文件里定义的工具调用跑一遍。
// 用法：HURU_ROOT=<仓库根> node huru-e2e.js <steps.js>
const { spawn } = require('node:child_process');
const path = require('node:path');

const root = process.env.HURU_ROOT;
const stepsFile = process.argv[2];
if (!root || !stepsFile) {
  console.error('用法：HURU_ROOT=<仓库> node huru-e2e.js <steps.js>');
  process.exit(2);
}

const child = spawn(process.execPath, [path.join(root, 'tools', 'mcp-server.mjs')], {
  cwd: root,
  env: { ...process.env, HURU_HOME: path.join(root, '.huru'), HURU_MCP_PORT: '47820' },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stderr = '';
let connected = false;
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => {
  stderr += chunk;
  if (chunk.includes('扩展已连接')) connected = true;
});

const waiters = [];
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
    }
    index = buffer.indexOf('\n');
  }
});

const next = () => new Promise((resolve) => waiters.push(resolve));
let seq = 0;

async function call(name, args) {
  seq += 1;
  const id = seq;
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args || {} } })}\n`);
  const reply = await next();
  if (reply.error) return { rpcError: reply.error };
  return JSON.parse(reply.result.content[0].text);
}

async function ready() {
  const deadline = Date.now() + 20000;
  while (!connected && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  if (!connected) throw new Error(`扩展没有连上：${stderr.slice(-400)}`);
}

const log = (...parts) => console.log(...parts);

(async () => {
  let code = 0;
  try {
    await ready();
    const steps = require(path.resolve(stepsFile));
    await steps({ call, log });
  } catch (error) {
    console.error('步骤出错：', error && error.stack ? error.stack : error);
    code = 1;
  } finally {
    child.kill();
    const tail = stderr.trim().split('\n').slice(-6).join('\n');
    if (tail) console.error(`[server] ${tail}`);
    process.exit(code);
  }
})();
