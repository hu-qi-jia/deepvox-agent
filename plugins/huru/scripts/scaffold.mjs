#!/usr/bin/env node
/**
 * 幂等生成呼入机器人客户项目脚手架。
 *
 * 已存在的文件默认跳过，不覆盖；加 --force 才覆盖（覆盖前必须征得用户同意）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.resolve(HERE, '..', 'templates');
const DEFAULT_KB = 'D:\\个人知识沉淀';

const DIRS = [
  '.claude',
  '.agent',
  '.agent/memory',
  '.agent/worklogs',
  '.agent/research',
  '01-原始材料',
  '02-整合后材料/会议纪要',
  '02-整合后材料/知识库',
  '02-整合后材料/流程图',
  '02-整合后材料/已定稿/场景配置',
  '03-测试记录/评测集',
  '03-测试记录/评测运行',
  '04-脚本',
  '05-Huru配置',
  '99-归档',
];

const FILES = [
  ['.gitignore', 'gitignore'],
  ['CLAUDE.md', 'CLAUDE.md'],
  ['台账.md', '台账.md'],
  ['.agent/SPEC.md', 'agent/SPEC.md'],
  ['.agent/tasks.json', 'agent/tasks.json'],
  ['.agent/memory/MEMORY.md', 'agent/memory/MEMORY.md'],
  ['.agent/memory/decisions.md', 'agent/memory/decisions.md'],
  ['.agent/memory/pitfalls.md', 'agent/memory/pitfalls.md'],
  ['.agent/research/FINDINGS.md', 'agent/research/FINDINGS.md'],
  ['02-整合后材料/README.md', 'folder/02-整合后材料.md'],
  ['03-测试记录/评测集/README.md', 'folder/03-评测集.md'],
  ['03-测试记录/评测运行/README.md', 'folder/03-测试报告.md'],
  ['04-脚本/README.md', 'folder/04-脚本.md'],
  ['05-Huru配置/README.md', 'folder/05-Huru配置.md'],
];

function die(msg) {
  console.error(`错误：${msg}`);
  process.exit(1);
}

function usage(code = 1) {
  const text = `用法：
  node scaffold.mjs --root <项目路径> --name <客户名> [选项]

必填：
  --root <路径>            客户项目文件夹，如 "D:\\POC\\家乐园"
  --name <客户名>          用于文档标题和 tasks.json

选项：
  --bot <名称>=<链接>      机器人名称与页面链接，可重复多次
  --kb <路径>              本机知识库路径，默认 ${DEFAULT_KB}
  --force                  覆盖已存在的文件（慎用）
  -h, --help               显示本帮助

说明：机器人配置和评测都由 Claude 通过 huru 插件完成，不再登记任何 session。`;
  (code === 0 ? console.log : console.error)(text);
  process.exit(code);
}

function parseArgs(argv) {
  const out = {
    root: null,
    name: null,
    bots: [],
    kb: DEFAULT_KB,
    force: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) die(`${arg} 缺少参数值`);
      i += 1;
      return value;
    };

    switch (arg) {
      case '--root': out.root = next(); break;
      case '--name': out.name = next(); break;
      case '--bot': out.bots.push(next()); break;
      case '--kb': out.kb = next(); break;
      case '--force': out.force = true; break;
      case '-h':
      case '--help': usage(0); break;
      default: die(`未知参数 ${arg}（--help 查看用法）`);
    }
  }

  return out;
}

function parseBots(raw) {
  const names = new Set();
  return raw.map((item) => {
    const at = item.indexOf('=');
    if (at <= 0 || at === item.length - 1) {
      die(`--bot 格式应为 名称=链接，收到：${item}`);
    }
    const bot = { name: item.slice(0, at).trim(), url: item.slice(at + 1).trim() };
    if (!bot.name || !bot.url) die(`机器人名称和链接都不能为空：${item}`);
    let parsed;
    try {
      parsed = new URL(bot.url);
    } catch {
      die(`机器人链接不是有效 URL：${bot.url}`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) die(`机器人链接只支持 http/https：${bot.url}`);
    if (parsed.username || parsed.password) die(`机器人链接不得包含凭据：${bot.name}`);
    if (names.has(bot.name)) die(`机器人名称重复：${bot.name}`);
    names.add(bot.name);
    return bot;
  });
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function rfc3339Now() {
  const now = new Date();
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  const local = new Date(now.getTime() + offsetMinutes * 60000);
  const base = local.toISOString().slice(0, 19);
  return `${base}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

function render(template, vars) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) => (key in vars ? vars[key] : whole));
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.root) die('缺少 --root');
  if (!opts.name) die('缺少 --name');
  if (!fs.existsSync(TEMPLATES)) die(`找不到模板目录：${TEMPLATES}`);

  const root = path.resolve(opts.root);
  const bots = parseBots(opts.bots);
  const timestamp = rfc3339Now();
  const warnings = [];

  if (bots.length === 0) warnings.push('没有提供 --bot；inbound-bot.json 中 bots 为空，配置和评测前必须补齐。');

  const vars = {
    CLIENT: opts.name,
    DATE: localDate(),
    UPDATED_AT: timestamp,
    SPEC_BOTS: bots.map((bot) => JSON.stringify(bot.name)).join(', '),
  };

  fs.mkdirSync(root, { recursive: true });
  for (const dir of DIRS) fs.mkdirSync(path.join(root, dir), { recursive: true });

  let created = 0;
  let skipped = 0;

  for (const [target, template] of FILES) {
    const sourcePath = path.join(TEMPLATES, template);
    if (!fs.existsSync(sourcePath)) die(`缺少模板：${sourcePath}`);

    const targetPath = path.join(root, target);
    if (fs.existsSync(targetPath) && !opts.force) {
      skipped += 1;
      continue;
    }

    const content = render(fs.readFileSync(sourcePath, 'utf8'), vars);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, content, 'utf8');
    created += 1;
  }

  const projectConfig = {
    schema_version: 'wtf-project/v1',
    client: opts.name,
    bots,
    active_bot: bots[0]?.name || null,
  };
  const localConfig = {
    schema_version: 'wtf-sessions/v1',
    knowledge_base: opts.kb,
    updated_at: timestamp,
  };
  const configs = [
    ['.claude/inbound-bot.json', projectConfig],
    ['.claude/sessions.local.json', localConfig],
  ];

  for (const [target, config] of configs) {
    const targetPath = path.join(root, target);
    if (fs.existsSync(targetPath) && !opts.force) {
      skipped += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    created += 1;
  }

  console.log(`项目路径：${root}`);
  console.log(`目录：${DIRS.length} 个`);
  console.log(`新建文件：${created}`);
  console.log(`跳过（已存在）：${skipped}`);
  console.log(`项目配置：${path.join(root, '.claude', 'inbound-bot.json')}`);
  console.log(`本机配置：${path.join(root, '.claude', 'sessions.local.json')}`);

  if (warnings.length > 0) {
    console.log('');
    console.log('提醒：');
    for (const warning of warnings) console.log(`- ${warning}`);
  }

  console.log('');
  console.log('下一步：把客户材料放进 01-原始材料/，然后跑 /huru:kb 查可复用经验；配置机器人用 /huru:build，先确认 Huru 已连上目标页面。');
}

main();
