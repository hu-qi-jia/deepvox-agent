const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import('../tools/lib/home.mjs');

test('resolveHome：显式 HURU_HOME 优先', async () => {
  const { resolveHome } = await load();
  const home = path.resolve(path.sep + 'work', '.huru');
  const result = resolveHome({ env: { HURU_HOME: home }, cwd: path.resolve(path.sep + 'elsewhere'), homedir: path.resolve(path.sep + 'users', 'u') });
  assert.equal(result, home);
});

test('resolveHome：Claude 的项目目录', async () => {
  const { resolveHome } = await load();
  const project = path.resolve(path.sep + 'proj');
  const result = resolveHome({ env: { CLAUDE_PROJECT_DIR: project }, cwd: path.resolve(path.sep + 'elsewhere'), homedir: path.resolve(path.sep + 'users', 'u') });
  assert.equal(result, path.join(project, '.huru'));
});

test('resolveHome：插件缓存目录退到用户目录', async () => {
  const { resolveHome } = await load();
  const home = path.resolve(path.sep + 'users', 'u');
  const cwd = path.join(home, '.codex', 'plugins', 'cache', 'deepvox-agent', 'huru', '0.1.7');
  const result = resolveHome({ env: {}, cwd, homedir: home });
  assert.equal(result, path.join(home, '.huru'));
});

test('resolveHome：普通目录用当前目录下的 .huru', async () => {
  const { resolveHome } = await load();
  const cwd = path.resolve(path.sep + 'work', 'proj');
  const result = resolveHome({ env: {}, cwd, homedir: path.resolve(path.sep + 'users', 'u') });
  assert.equal(result, path.resolve(cwd, '.huru'));
});

test('resolveHome：Codex 的插件缓存带反斜杠也能识别', async () => {
  const { resolveHome } = await load();
  const cwd = 'C:\\Users\\u\\.codex\\plugins\\cache\\deepvox-agent\\huru\\0.1.7';
  const result = resolveHome({ env: {}, cwd, homedir: 'C:\\Users\\u' });
  if (path.sep === '\\') assert.equal(result, path.join('C:\\Users\\u', '.huru'));
  else assert.equal(result, path.resolve(cwd, '.huru'));
});
