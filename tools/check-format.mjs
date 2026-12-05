#!/usr/bin/env node
// 结构化格式检查：node tools/check-format.mjs <文件>
// 符合规则退出码 0；不符合逐条报出行号并退出码 1；用法错误退出码 2。

import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { checkFormat } = require('../src/lib/format-rules.js');

const file = process.argv[2];
if (!file) {
  console.error('用法：node tools/check-format.mjs <文件>');
  process.exit(2);
}

let text;
try {
  text = fs.readFileSync(file, 'utf8');
} catch (error) {
  console.error(`读不了文件：${file}（${error.message}）`);
  process.exit(2);
}

const problems = checkFormat(text);
if (problems.length === 0) {
  console.log('格式符合规则');
  process.exit(0);
}

for (const problem of problems) {
  console.log(`第 ${problem.line} 行：${problem.message}`);
}
console.log(`共 ${problems.length} 处不符合规则`);
process.exit(1);
