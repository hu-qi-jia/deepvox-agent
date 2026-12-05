// 命令行格式检查脚本的测试：真的跑一遍 node tools/check-format.mjs，看退出码和输出。

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const tool = path.join(root, 'tools', 'check-format.mjs');

function run(args) {
  return spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: 'utf8' });
}

function withFile(content, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-kit-format-'));
  const file = path.join(dir, 'sample.txt');
  fs.writeFileSync(file, content, 'utf8');
  try {
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('符合规则：退出码 0', () => {
  const content = '### 步骤1\n进入条件：\n1. 条件一\n2. 条件二\n动作：RESPOND\n\n#### 步骤2\n结束：COMPLETE\n';
  withFile(content, (file) => {
    const result = run([file]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /格式符合规则/);
  });
});

test('不符合规则：退出码 1，逐条报出行号', () => {
  const content = '### 步骤1\n#### 步骤2\n进入条件：1. 条件一 2. 条件二\n';
  withFile(content, (file) => {
    const result = run([file]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /第 2 行：块标题前面要空一行/);
    assert.match(result.stdout, /第 3 行：字段后面有分点/);
    assert.match(result.stdout, /共 2 处不符合规则/);
  });
});

test('不给参数：退出码 2，提示用法', () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /用法：node tools\/check-format\.mjs <文件>/);
});

test('文件不存在：退出码 2，提示读不了', () => {
  const result = run([path.join(os.tmpdir(), 'prompt-kit-no-such-file.txt')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /读不了文件/);
});

test('Windows 记事本存的文件（CRLF 换行、BOM 开头）也能检查', () => {
  const content = '﻿### 步骤1\r\n进入条件：x\r\n\r\n#### 步骤2\r\n结束：COMPLETE\r\n';
  withFile(content, (file) => {
    const result = run([file]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});
