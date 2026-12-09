#!/usr/bin/env node
// 计算配置快照指纹，或校验 run.json 记录是否仍然匹配。
// 用法：
//   node scripts/fingerprint.mjs <目录或文件> [更多路径...]
//   node scripts/fingerprint.mjs --check <run.json> <目录或文件> [更多路径...]

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let checkFile = '';
const checkIndex = args.indexOf('--check');
if (checkIndex >= 0) {
  checkFile = args[checkIndex + 1] || '';
  args.splice(checkIndex, 2);
}
if (!args.length) {
  console.error('用法：node scripts/fingerprint.mjs [--check <run.json>] <目录或文件> [...]');
  process.exit(2);
}

const EXTENSIONS = new Set(['.json', '.md', '.txt', '.yaml', '.yml']);
const projectRoot = process.env.CLAUDE_PROJECT_DIR || process.cwd();

function collect(target, out) {
  const absolute = path.resolve(target);
  if (!fs.existsSync(absolute)) {
    console.error(`路径不存在：${absolute}`);
    process.exit(2);
  }
  const stat = fs.statSync(absolute);
  if (stat.isFile()) {
    if (EXTENSIONS.has(path.extname(absolute).toLowerCase())) out.push(absolute);
    return;
  }
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    collect(path.join(absolute, entry.name), out);
  }
}

const files = [];
for (const target of args) collect(target, files);
files.sort();

const capturedAt = new Date();
const pad = (n) => String(n).padStart(2, '0');
const offset = -capturedAt.getTimezoneOffset();
const sign = offset >= 0 ? '+' : '-';
const absoluteOffset = Math.abs(offset);
const iso = `${capturedAt.getFullYear()}-${pad(capturedAt.getMonth() + 1)}-${pad(capturedAt.getDate())}T${pad(capturedAt.getHours())}:${pad(capturedAt.getMinutes())}:${pad(capturedAt.getSeconds())}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;

const entries = files.map((file) => {
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const relative = path.relative(projectRoot, file).split(path.sep).join('/');
  return { path: relative, sha256 };
});

const digest = crypto
  .createHash('sha256')
  .update(entries.map((entry) => `${entry.path}:${entry.sha256}`).join('\n'))
  .digest('hex');

const result = { captured_at: iso, files: entries, digest };

if (checkFile) {
  if (!fs.existsSync(checkFile)) {
    console.error(`run.json 不存在：${checkFile}`);
    process.exit(2);
  }
  const state = JSON.parse(fs.readFileSync(checkFile, 'utf8'));
  const expected = state.config_fingerprint && state.config_fingerprint.digest;
  result.check = {
    run_json: path.resolve(checkFile),
    expected: expected || null,
    actual: digest,
    match: !!expected && expected === digest,
    changed_files: [],
  };
  if (expected && expected !== digest) {
    const before = new Map((state.config_fingerprint.files || []).map((entry) => [entry.path, entry.sha256]));
    for (const entry of entries) {
      if (before.get(entry.path) !== entry.sha256) result.check.changed_files.push(entry.path);
      before.delete(entry.path);
    }
    for (const leftover of before.keys()) result.check.changed_files.push(`${leftover}（已删除）`);
  }
}

console.log(JSON.stringify(result, null, 2));
if (checkFile && !result.check.match) process.exit(1);
