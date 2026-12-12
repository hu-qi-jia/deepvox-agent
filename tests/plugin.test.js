// 插件包：自包含副本不能和源文件漂移，ws 依赖要随包带上，服务器要能独立启动。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const plugin = path.join(root, 'plugins', 'huru');

const PAIRS = [
  ['tools/mcp-server.mjs', 'plugins/huru/tools/mcp-server.mjs'],
  ['tools/lib/bridge.mjs', 'plugins/huru/tools/lib/bridge.mjs'],
  ['tools/lib/mcp-rpc.mjs', 'plugins/huru/tools/lib/mcp-rpc.mjs'],
  ['tools/lib/version-doc.mjs', 'plugins/huru/tools/lib/version-doc.mjs'],
  ['src/lib/mcp-fields.js', 'plugins/huru/src/lib/mcp-fields.js'],
  ['src/lib/mcp-list.js', 'plugins/huru/src/lib/mcp-list.js'],
  ['src/lib/mcp-variable.js', 'plugins/huru/src/lib/mcp-variable.js'],
  ['src/lib/messages.js', 'plugins/huru/src/lib/messages.js'],
];

test('插件：自包含副本与源文件一致', () => {
  for (const [from, to] of PAIRS) {
    assert.equal(
      fs.readFileSync(path.join(root, to), 'utf8'),
      fs.readFileSync(path.join(root, from), 'utf8'),
      `${to} 与 ${from} 不一致，跑 npm run plugin:sync`,
    );
  }
});

test('插件：市场清单、插件清单与 MCP 配置', () => {
  const market = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const entry = market.plugins.find((item) => item.name === 'huru');
  assert.ok(entry, '市场清单里没有 huru');
  assert.equal(entry.source, './plugins/huru');
  assert.ok(fs.existsSync(path.join(root, entry.source, '.claude-plugin', 'plugin.json')));

  const manifest = JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'huru');
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);

  const mcp = JSON.parse(fs.readFileSync(path.join(plugin, '.mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.huru.command, 'node');
  assert.deepEqual(mcp.mcpServers.huru.args, ['${CLAUDE_PLUGIN_ROOT}/tools/mcp-server.mjs']);
});

test('插件：六个技能文件随包带上，没有旧的包装技能', () => {
  const expected = {
    init: /scaffold\.mjs/,
    build: /huru_push/,
    eval: /huru_test/,
    kb: /索引\.md/,
    davinci: /huru_davinci/,
    publish: /huru_publish/,
  };
  for (const [name, pattern] of Object.entries(expected)) {
    const skill = fs.readFileSync(path.join(plugin, 'skills', name, 'SKILL.md'), 'utf8');
    // 工作区可能是 CRLF 换行（core.autocrlf = true），两种都认。
    assert.match(skill, new RegExp(`^---\\r?\\nname: ${name}\\r?\\n`));
    assert.match(skill, pattern);
  }
  const skills = fs.readdirSync(path.join(plugin, 'skills')).sort();
  assert.deepEqual(skills, ['build', 'davinci', 'eval', 'init', 'kb', 'publish']);
  assert.equal(fs.existsSync(path.join(root, 'plugins', 'hurutest')), false, 'hurutest 应该已经并入 huru');
});

test('插件：默认外挂内容和首次会话钩子随包带上，references 里不再有外挂文档', () => {
  for (const name of ['kb/config-manual.md', 'kb/framework-template.md', 'kb/system-prompt.md', 'kb/eval-rules.md', 'eval-set/eval-set.md']) {
    assert.ok(fs.existsSync(path.join(plugin, 'defaults', name)), `缺少 defaults/${name}`);
  }
  for (const name of ['config-manual.md', 'framework-template.md', 'system-prompt.md', 'eval-rules.md', 'eval-set.md']) {
    assert.equal(fs.existsSync(path.join(plugin, 'references', name)), false, `references/${name} 应该已经移到 defaults`);
  }
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8'));
  const commands = hooks.hooks.SessionStart.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.ok(commands.some((command) => command.includes('scripts/addons.mjs') && command.includes('session-start')));
});

test('插件：ws 依赖已随包带上，版本与安装的一致', () => {
  const vendored = JSON.parse(fs.readFileSync(path.join(plugin, 'node_modules', 'ws', 'package.json'), 'utf8'));
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'ws', 'package.json'), 'utf8'));
  assert.equal(vendored.name, 'ws');
  assert.equal(vendored.version, installed.version);
  assert.ok(fs.existsSync(path.join(plugin, 'node_modules', 'ws', 'index.js')));
});

test('插件：服务器能独立启动（依赖和共享模块都能解析）', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-plugin-'));
  const port = 52000 + Math.floor(Math.random() * 800);
  const child = spawn(process.execPath, [path.join(plugin, 'tools', 'mcp-server.mjs')], {
    env: { ...process.env, HURU_HOME: home, HURU_MCP_PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let buffer = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    buffer += chunk;
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`服务器 5 秒内没有启动：${buffer.slice(-300)}`)), 5000);
      const check = setInterval(() => {
        if (buffer.includes('已启动')) {
          clearInterval(check);
          clearTimeout(timer);
          resolve();
        }
      }, 50);
      child.once('exit', (code) => {
        clearInterval(check);
        clearTimeout(timer);
        reject(new Error(`服务器提前退出：${code} ${buffer.slice(-300)}`));
      });
    });
  } finally {
    child.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
