// 外挂脚本：公共文件夹、默认内容、配置、引用自己的文件夹、首次会话提示。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'plugins', 'huru', 'scripts', 'addons.mjs');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-addons-'));
  return {
    dir,
    env: {
      ...process.env,
      HURU_ADDONS_CONFIG: path.join(dir, 'config', 'addons.json'),
      HURU_ADDONS_DIR: path.join(dir, 'public', 'huru-addons'),
    },
  };
}

function run(env, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
}

function output(env, args) {
  const result = run(env, args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('init 生成公共文件夹、默认内容和配置；再跑一次不覆盖', () => {
  const { dir, env } = sandbox();
  const first = output(env, ['init']);
  assert.equal(first.ok, true);
  assert.equal(first.configured, true);
  assert.equal(first.dir, env.HURU_ADDONS_DIR);
  assert.equal(first.copied.length, 5);
  for (const [name, doc] of Object.entries(first.docs)) {
    assert.equal(doc.exists, true, name);
    assert.equal(doc.source, 'default', name);
  }

  const manual = first.docs.configManual.path;
  fs.writeFileSync(manual, '我改过\n', 'utf8');
  const second = output(env, ['init']);
  assert.deepEqual(second.copied, []);
  assert.equal(fs.readFileSync(manual, 'utf8'), '我改过\n');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('init --empty 只建空文件夹，文档按没有处理', () => {
  const { dir, env } = sandbox();
  const result = output(env, ['init', '--empty']);
  assert.deepEqual(result.copied, []);
  assert.ok(fs.existsSync(path.join(env.HURU_ADDONS_DIR, 'kb')));
  assert.ok(fs.existsSync(path.join(env.HURU_ADDONS_DIR, 'eval-set')));
  for (const doc of Object.values(result.docs)) assert.equal(doc.exists, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('init --kb-dir 引用自己的文件夹，按文件名关键词匹配，找不到的用默认内容', () => {
  const { dir, env } = sandbox();
  const kb = path.join(dir, '我的知识库');
  const sop = path.join(kb, '实施', '通用SOP');
  fs.mkdirSync(sop, { recursive: true });
  fs.writeFileSync(path.join(sop, '呼入机器人Agent架构配置手册.md'), '手册\n', 'utf8');
  fs.writeFileSync(path.join(sop, '呼入机器人评测集出题指南.md'), '出题\n', 'utf8');

  const result = output(env, ['init', '--kb-dir', kb]);
  assert.equal(result.docs.configManual.source, 'custom');
  assert.equal(result.docs.configManual.path, path.join(sop, '呼入机器人Agent架构配置手册.md'));
  assert.equal(result.docs.evalSetGuide.source, 'custom');
  assert.equal(result.docs.frameworkTemplate.source, 'default');
  assert.equal(result.docs.frameworkTemplate.exists, true);
  assert.equal(result.not_found.length, 3);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('set 和 reset 改单个文档的指向；不认识的文档名报错', () => {
  const { dir, env } = sandbox();
  output(env, ['init']);
  const mine = path.join(dir, '我的配置手册.md');
  fs.writeFileSync(mine, 'x\n', 'utf8');

  const set = output(env, ['set', 'configManual', mine]);
  assert.equal(set.docs.configManual.source, 'custom');
  assert.equal(set.docs.configManual.path, mine);

  const reset = output(env, ['reset', 'configManual']);
  assert.equal(reset.docs.configManual.source, 'default');
  assert.equal(reset.docs.configManual.exists, true);

  const bad = run(env, ['set', 'nope', mine]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /不认识的文档名/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('session-start 只在没设置过时给出提示', () => {
  const { dir, env } = sandbox();
  const before = run(env, ['session-start']);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /huru 插件首次使用/);
  assert.match(before.stdout, /AskUserQuestion/);

  output(env, ['init']);
  const after = run(env, ['session-start']);
  assert.equal(after.status, 0, after.stderr);
  assert.equal(after.stdout.trim(), '');

  fs.rmSync(dir, { recursive: true, force: true });
});
