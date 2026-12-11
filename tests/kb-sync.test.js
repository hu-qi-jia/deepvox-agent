// 知识库 → 插件 defaults 的同步脚本：复制、比对；换行和 plugin_mirror 行不算不一致。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'tools', 'kb-sync.mjs');

const DOCS = {
  '实施/通用SOP/呼入机器人Agent架构配置手册.md': 'kb/config-manual.md',
  '实施/通用SOP/呼入机器人Agent架构框架模板.md': 'kb/framework-template.md',
  '实施/通用SOP/呼入机器人系统提示词参考标准.md': 'kb/system-prompt.md',
  '测试经验/通用SOP/呼入机器人Agent评测与回归测试.md': 'kb/eval-rules.md',
  '测试经验/通用SOP/呼入机器人评测集出题指南.md': 'eval-set/eval-set.md',
};

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function makeKb(dir, text) {
  for (const relative of Object.keys(DOCS)) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  }
}

test('kb-sync 复制不一致的文档，--check 能发现漂移', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-kb-sync-'));
  const kb = path.join(dir, 'kb');
  const out = path.join(dir, 'out');
  makeKb(kb, '第一版\n');

  const first = run(['--kb', kb, '--out', out]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /已同步：kb\/config-manual\.md、kb\/framework-template\.md、kb\/system-prompt\.md、kb\/eval-rules\.md、eval-set\/eval-set\.md/);
  for (const name of Object.values(DOCS)) {
    assert.equal(fs.readFileSync(path.join(out, name), 'utf8'), '第一版\n');
  }

  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  // 换行不同不算漂移。
  fs.writeFileSync(path.join(out, 'kb/config-manual.md'), '第一版\r\n', 'utf8');
  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  fs.writeFileSync(path.join(kb, '实施/通用SOP/呼入机器人Agent架构配置手册.md'), '第二版\n', 'utf8');
  const drifted = run(['--check', '--kb', kb, '--out', out]);
  assert.equal(drifted.status, 1);
  assert.match(drifted.stderr, /config-manual\.md/);

  assert.equal(run(['--kb', kb, '--out', out]).status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'kb/config-manual.md'), 'utf8'), '第二版\n');
  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('kb-sync 去掉 plugin_mirror 行，副本里不留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-kb-mirror-'));
  const kb = path.join(dir, 'kb');
  const out = path.join(dir, 'out');
  makeKb(kb, '---\ntitle: x\n---\n\n正文\n');
  const source = path.join(kb, '实施/通用SOP/呼入机器人Agent架构配置手册.md');
  fs.writeFileSync(source, '---\ntitle: x\nplugin_mirror: huru 插件 defaults/kb/config-manual.md\n---\n\n正文\n', 'utf8');

  assert.equal(run(['--kb', kb, '--out', out]).status, 0);
  const copied = fs.readFileSync(path.join(out, 'kb/config-manual.md'), 'utf8');
  assert.equal(copied.includes('plugin_mirror'), false);
  assert.equal(copied.includes('正文'), true);
  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  // 副本里残留 plugin_mirror 行时会被重写。
  fs.writeFileSync(path.join(out, 'kb/config-manual.md'), `${copied}plugin_mirror: 旧\n`, 'utf8');
  assert.equal(run(['--kb', kb, '--out', out]).status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'kb/config-manual.md'), 'utf8').includes('plugin_mirror'), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('kb-sync 知识库缺文档时报错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-kb-missing-'));
  const kb = path.join(dir, 'kb');
  makeKb(kb, 'x\n');
  fs.rmSync(path.join(kb, '实施/通用SOP/呼入机器人Agent架构配置手册.md'));
  const result = run(['--kb', kb, '--out', path.join(dir, 'out')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /呼入机器人Agent架构配置手册\.md/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('插件里的默认内容和本机知识库一致', (t) => {
  const kb = process.env.HURU_KB || 'D:\\个人知识沉淀';
  if (!fs.existsSync(kb)) {
    t.skip(`知识库不在本机：${kb}`);
    return;
  }
  const result = run(['--check']);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
