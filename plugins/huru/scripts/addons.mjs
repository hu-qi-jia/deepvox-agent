#!/usr/bin/env node
// 外挂：知识库四份文档和出题指南的公共文件夹与配置。
//
// 配置文件固定在 ~/.huru/addons.json（可用 HURU_ADDONS_CONFIG 覆盖），记录每个文档用哪个文件。
// 公共文件夹默认在系统公共目录下（可用 HURU_ADDONS_DIR 覆盖）；装上插件后的第一次会话，
// hooks/hooks.json 的 SessionStart 钩子会调用 session-start，提示先问用户怎么设置。
// 已存在的文件一律不覆盖。
//
// 用法：
//   node addons.mjs status | show
//   node addons.mjs init [--dir <公共文件夹>] [--empty] [--kb-dir <自己的知识库文件夹>] [--eval-set-file <自己的出题指南>]
//   node addons.mjs set <configManual|frameworkTemplate|systemPrompt|evalRules|evalSetGuide> <文件路径>
//   node addons.mjs reset <文档名>
//   node addons.mjs session-start

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULTS = path.resolve(HERE, '..', 'defaults');

const DOCS = {
  configManual: { label: '配置手册', file: 'kb/config-manual.md', keywords: ['配置手册'] },
  frameworkTemplate: { label: '框架模板', file: 'kb/framework-template.md', keywords: ['框架模板'] },
  systemPrompt: { label: '系统提示词参考标准', file: 'kb/system-prompt.md', keywords: ['系统提示词'] },
  evalRules: { label: '评测与回归测试 SOP', file: 'kb/eval-rules.md', keywords: ['评测与回归'] },
  evalSetGuide: { label: '出题指南', file: 'eval-set/eval-set.md', keywords: ['出题指南'] },
};
const KB_DOCS = ['configManual', 'frameworkTemplate', 'systemPrompt', 'evalRules'];

function configFile() {
  return process.env.HURU_ADDONS_CONFIG || path.join(os.homedir(), '.huru', 'addons.json');
}

function systemPublicDir() {
  if (process.platform === 'win32') return process.env.PUBLIC || path.join(path.dirname(os.homedir()), 'Public');
  if (process.platform === 'darwin') return '/Users/Shared';
  return path.join(os.homedir(), '.local', 'share');
}

function defaultDir() {
  return process.env.HURU_ADDONS_DIR || path.join(systemPublicDir(), 'huru-addons');
}

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  } catch {
    return null;
  }
}

function writeConfig(config) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

function defaultPath(dir, name) {
  return path.join(dir, ...DOCS[name].file.split('/'));
}

function resolved(config) {
  const dir = (config && config.dir) || defaultDir();
  const docs = {};
  for (const name of Object.keys(DOCS)) {
    const custom = config && config.docs ? config.docs[name] : '';
    const file = custom || defaultPath(dir, name);
    docs[name] = {
      label: DOCS[name].label,
      path: file,
      exists: fs.existsSync(file),
      source: custom ? 'custom' : 'default',
    };
  }
  return docs;
}

function status() {
  const config = readConfig();
  return {
    configured: !!config,
    config_file: configFile(),
    dir: (config && config.dir) || defaultDir(),
    docs: resolved(config),
  };
}

/** 默认文件不存在才复制，已存在的不动。返回是否复制了。 */
function copyDefault(dir, name) {
  const target = defaultPath(dir, name);
  if (fs.existsSync(target)) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(DEFAULTS, ...DOCS[name].file.split('/')), target);
  return true;
}

function findByKeyword(folder, name, maxDepth = 5) {
  const keywords = DOCS[name].keywords;
  const stack = [[folder, 0]];
  const hits = [];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) stack.push([full, depth + 1]);
      } else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name) && keywords.some((word) => entry.name.includes(word))) {
        hits.push(full);
      }
    }
  }
  hits.sort((a, b) => a.length - b.length);
  return hits[0] || '';
}

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : '';
}

function init() {
  const dir = path.resolve(arg('dir') || defaultDir());
  const empty = process.argv.includes('--empty');
  const kbDir = arg('kb-dir');
  const evalSetFile = arg('eval-set-file');
  fs.mkdirSync(dir, { recursive: true });

  // 配置里只记引用过来的文档；用默认内容的不写条目，status 会按公共文件夹里的默认路径算。
  const custom = {};
  const copied = [];
  const referenced = [];
  const notFound = [];

  for (const name of KB_DOCS) {
    if (kbDir) {
      const hit = findByKeyword(path.resolve(kbDir), name);
      if (hit) {
        custom[name] = hit;
        referenced.push(`${DOCS[name].label} → ${hit}`);
        continue;
      }
      notFound.push(`${DOCS[name].label}：在 ${kbDir} 里没找到，先用默认内容`);
    }
    if (!empty && copyDefault(dir, name)) copied.push(DOCS[name].label);
  }

  const guideHit = evalSetFile ? path.resolve(evalSetFile) : kbDir ? findByKeyword(path.resolve(kbDir), 'evalSetGuide') : '';
  if (guideHit && fs.existsSync(guideHit)) {
    custom.evalSetGuide = guideHit;
    referenced.push(`${DOCS.evalSetGuide.label} → ${guideHit}`);
  } else {
    if (guideHit) notFound.push(`${DOCS.evalSetGuide.label}：${guideHit} 不存在，先用默认内容`);
    else if (kbDir) notFound.push(`${DOCS.evalSetGuide.label}：在 ${kbDir} 里没找到，先用默认内容`);
    if (!empty && copyDefault(dir, 'evalSetGuide')) copied.push(DOCS.evalSetGuide.label);
  }

  if (empty) {
    fs.mkdirSync(path.join(dir, 'kb'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'eval-set'), { recursive: true });
  }

  writeConfig({ version: 1, dir, docs: custom });
  console.log(JSON.stringify({ ok: true, ...status(), copied, referenced, not_found: notFound }, null, 2));
}

function setDoc() {
  const name = process.argv[3];
  const file = process.argv[4];
  if (!DOCS[name]) {
    console.error(`不认识的文档名：${name || '(空)'}。可选：${Object.keys(DOCS).join('、')}`);
    process.exit(1);
  }
  if (!file) {
    console.error('缺少文件路径');
    process.exit(1);
  }
  const config = readConfig() || { version: 1, dir: defaultDir(), docs: {} };
  config.docs = config.docs || {};
  config.docs[name] = path.resolve(file);
  writeConfig(config);
  console.log(JSON.stringify({ ok: true, ...status() }, null, 2));
}

function resetDoc() {
  const name = process.argv[3];
  if (!DOCS[name]) {
    console.error(`不认识的文档名：${name || '(空)'}。可选：${Object.keys(DOCS).join('、')}`);
    process.exit(1);
  }
  const config = readConfig() || { version: 1, dir: defaultDir(), docs: {} };
  config.docs = config.docs || {};
  delete config.docs[name];
  copyDefault(config.dir || defaultDir(), name);
  writeConfig(config);
  console.log(JSON.stringify({ ok: true, ...status() }, null, 2));
}

function sessionStart() {
  if (readConfig()) return;
  const script = path.join(HERE, 'addons.mjs');
  console.log(
    [
      'huru 插件首次使用：外挂（知识库四份文档、出题指南）还没有设置，本次会话先把它配好。',
      '请用 AskUserQuestion 问用户下面三件事，问完再运行命令，不要凭默认值替用户决定：',
      '1. 知识库：采用插件自带的默认内容 / 引用我自己的文件夹（给出文件夹路径）/ 我自己建一个空文件夹来写。',
      `2. 公共文件夹放在哪：系统公共目录（默认 ${defaultDir()}）/ 用户主目录（${path.join(os.homedir(), '.huru', 'addons')}）。`,
      '3. 出题指南：采用默认 / 我自己规定（给出文件路径）。',
      `命令：node "${script}" init --dir "<公共文件夹>" [--kb-dir "<知识库文件夹>"] [--eval-set-file "<出题指南文件>"] [--empty]`,
      '设置完成后运行 show 核对，并用一句话告诉用户每个文档现在用哪个文件。',
    ].join('\n'),
  );
}

const command = process.argv[2] || 'status';
if (command === 'status' || command === 'show') console.log(JSON.stringify(status(), null, 2));
else if (command === 'init') init();
else if (command === 'set') setDoc();
else if (command === 'reset') resetDoc();
else if (command === 'session-start') sessionStart();
else {
  console.error(`不认识的命令：${command}`);
  process.exit(1);
}
