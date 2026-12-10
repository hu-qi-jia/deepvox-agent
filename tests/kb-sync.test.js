// 知识库 → 插件 references 的同步脚本：复制、比对、换行差异不算不一致。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'tools', 'kb-sync.mjs');

const DOCS = {
  '实施/通用SOP/呼入机器人Agent架构配置手册.md': 'config-manual.md',
  '实施/通用SOP/呼入机器人Agent架构框架模板.md': 'framework-template.md',
  '实施/通用SOP/呼入机器人系统提示词参考标准.md': 'system-prompt.md',
  '测试经验/通用SOP/呼入机器人Agent评测与回归测试.md': 'eval-rules.md',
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
  assert.match(first.stdout, /已同步：config-manual.md、framework-template.md、system-prompt.md、eval-rules.md/);
  for (const name of Object.values(DOCS)) {
    assert.equal(fs.readFileSync(path.join(out, name), 'utf8'), '第一版\n');
  }

  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  // 换行不同不算漂移。
  fs.writeFileSync(path.join(out, 'config-manual.md'), '第一版\r\n', 'utf8');
  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

  fs.writeFileSync(path.join(kb, '实施/通用SOP/呼入机器人Agent架构配置手册.md'), '第二版\n', 'utf8');
  const drifted = run(['--check', '--kb', kb, '--out', out]);
  assert.equal(drifted.status, 1);
  assert.match(drifted.stderr, /config-manual\.md/);

  assert.equal(run(['--kb', kb, '--out', out]).status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'config-manual.md'), 'utf8'), '第二版\n');
  assert.equal(run(['--check', '--kb', kb, '--out', out]).status, 0);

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

test('插件里的四份副本和本机知识库一致', (t) => {
  const kb = process.env.HURU_KB || 'D:\\个人知识沉淀';
  if (!fs.existsSync(kb)) {
    t.skip(`知识库不在本机：${kb}`);
    return;
  }
  const result = run(['--check']);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
