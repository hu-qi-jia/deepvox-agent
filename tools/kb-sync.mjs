#!/usr/bin/env node
// 把知识库里的规则文档同步成插件 defaults（随插件分发的默认外挂内容）。
// 用法：
//   node tools/kb-sync.mjs            复制不一致的文档
//   node tools/kb-sync.mjs --check    只比对，不一致时退出码 1
// 选项：
//   --kb <路径>    知识库根目录，默认环境变量 HURU_KB 或 D:\个人知识沉淀
//   --out <路径>   目标目录，默认 plugins/huru/defaults

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_KB = process.env.HURU_KB || 'D:\\个人知识沉淀';
const DEFAULT_OUT = path.join(ROOT, 'plugins', 'huru', 'defaults');

const DOCS = [
  { from: '实施/通用SOP/呼入机器人Agent架构配置手册.md', to: 'kb/config-manual.md' },
  { from: '实施/通用SOP/呼入机器人Agent架构框架模板.md', to: 'kb/framework-template.md' },
  { from: '实施/通用SOP/呼入机器人系统提示词参考标准.md', to: 'kb/system-prompt.md' },
  { from: '测试经验/通用SOP/呼入机器人Agent评测与回归测试.md', to: 'kb/eval-rules.md' },
  { from: '测试经验/通用SOP/呼入机器人评测集出题指南.md', to: 'eval-set/eval-set.md' },
];

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : null;
}

const check = process.argv.includes('--check');
const kb = path.resolve(arg('kb') || DEFAULT_KB);
const out = path.resolve(arg('out') || DEFAULT_OUT);

if (!fs.existsSync(kb)) {
  if (check) {
    console.log(`知识库不在本机（${kb}），跳过检查。`);
    process.exit(0);
  }
  console.error(`知识库不存在：${kb}`);
  process.exit(1);
}

// 换行符和 plugin_mirror 行不算差异：autocrlf 会让副本的换行不同，
// plugin_mirror 只在知识库里说明副本位置，随插件分发的默认内容不带这一行。
function normalize(text) {
  return text.replace(/\r\n/g, '\n').replace(/^plugin_mirror:.*\n/gm, '');
}

const changed = [];
const missing = [];
for (const doc of DOCS) {
  const source = path.join(kb, doc.from);
  if (!fs.existsSync(source)) {
    missing.push(doc.from);
    continue;
  }
  const target = path.join(out, doc.to);
  const sourceText = fs.readFileSync(source, 'utf8');
  const targetText = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  // 副本里还留着 plugin_mirror 行就重写一次，把它去掉。
  const same = targetText !== null && !/^plugin_mirror:/m.test(targetText) && normalize(targetText) === normalize(sourceText);
  if (same) continue;
  changed.push(doc.to);
  if (!check) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, normalize(sourceText), 'utf8');
  }
}

if (missing.length) {
  console.error(`知识库里找不到这些文档：\n${missing.map((item) => `- ${item}`).join('\n')}`);
  process.exit(1);
}

if (check) {
  if (changed.length) {
    console.error(`插件默认内容和知识库不一致：${changed.join('、')}\n在知识库改完后跑 npm run kb:sync。`);
    process.exit(1);
  }
  console.log(`一致：${DOCS.length} 份文档。`);
  process.exit(0);
}

if (changed.length) console.log(`已同步：${changed.join('、')}`);
console.log(`未变：${DOCS.length - changed.length} 份；目标目录：${out}`);
