// 脚手架脚本：建目录和模板，幂等，不覆盖已有文件，不带 Codex 派活模板。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = path.join(root, 'plugins', 'huru', 'scripts', 'scaffold.mjs');

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('scaffold 生成脚手架，第二次运行不覆盖已有文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-scaffold-'));
  const target = path.join(dir, '客户A');
  const args = ['--root', target, '--name', '客户A', '--bot', '测试机=https://b.163.com/deepvox/agentbot?id=10312'];

  const first = run(args);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /新建文件：16/);

  const project = JSON.parse(fs.readFileSync(path.join(target, '.claude', 'inbound-bot.json'), 'utf8'));
  assert.equal(project.schema_version, 'wtf-project/v1');
  assert.equal(project.active_bot, '测试机');
  assert.equal(project.bots[0].url, 'https://b.163.com/deepvox/agentbot?id=10312');
  assert.equal(project.testSession, undefined, '测试 session 字段应该已经删掉');

  const local = JSON.parse(fs.readFileSync(path.join(target, '.claude', 'sessions.local.json'), 'utf8'));
  assert.equal(local.schema_version, 'wtf-sessions/v1');
  assert.ok(local.knowledge_base);

  assert.ok(fs.existsSync(path.join(target, '03-测试记录', '评测集', 'README.md')));
  assert.ok(fs.existsSync(path.join(target, '03-测试记录', '评测运行', 'README.md')));
  assert.ok(fs.existsSync(path.join(target, '99-归档')));
  const ledger = fs.readFileSync(path.join(target, '台账.md'), 'utf8');
  assert.match(ledger, /项目台账 · 客户A/);
  assert.match(ledger, /99-归档/);
  assert.equal(fs.existsSync(path.join(target, 'AGENTS.md')), false, 'Codex 派活模板应该已经删掉');
  assert.equal(fs.existsSync(path.join(target, '.agent', 'dispatch')), false);
  assert.equal(fs.existsSync(path.join(target, '.agent', 'templates')), false);

  const spec = path.join(target, '.agent', 'SPEC.md');
  fs.writeFileSync(spec, '已改过', 'utf8');
  const second = run(args);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /跳过（已存在）：16/);
  assert.equal(fs.readFileSync(spec, 'utf8'), '已改过');

  fs.rmSync(dir, { recursive: true, force: true });
});
