#!/usr/bin/env node
/**
 * 把 Huru 的版本文件归档进客户项目，并生成测试基线。
 *
 * Huru 的 .huru/ 是工作缓存；本脚本负责：
 *   1. 复制到 05-Huru配置/<机器人>/场景/<场景>/<场景>_V001_<时间>.md（或 全局配置/）
 *   2. 为场景写 02-整合后材料/已定稿/场景配置/<机器人>/<场景>_配置快照_V001.json + .sha256
 *   3. 维护 05-Huru配置/<机器人>/版本记录.json 和 版本记录.md
 *
 * 同一场景字段与上一版完全相同时不新增版本。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCENE_LABELS = [
  '场景名称',
  '场景意图',
  '场景目标',
  '处理流程',
  '专家 Prompt',
  '场景职责',
  '边界条件',
  '场景知识',
  '对话原则',
  '表达约束',
  '情绪安抚',
  '完成话术策略',
  '正例',
  '反例',
];

const SCENE_EXTRA_LABELS = ['完成条件', '场景红线', '转人工条件'];

const GLOBAL_LABELS = [
  '角色名称',
  '话术风格',
  '开场白话术',
  '模型异常兜底话术',
  '转人工话术',
  '挂断话术',
  '沉默提醒话术',
  '沉默超限话术',
  '沉默提醒智能提示词',
  '沉默超时智能提示词',
  '满意度评价话术',
  '对话原则',
  '表达约束',
  '情绪基线',
  '完成话术策略',
  '兜底承接语',
  '生成要求（常规）',
  '表达风格（常规）',
  '内容约束（常规）',
  '生成要求（富文本）',
  '表达风格（富文本）',
  '内容约束（富文本）',
];

const GLOBAL_EXTRA_LABELS = ['全局红线', '意图调教'];

const GLOBAL_SCENE = '全局配置';
const ZERO_WIDTH = String.fromCharCode(0x200b);
const ALL_LABELS = [...SCENE_LABELS, ...SCENE_EXTRA_LABELS, ...GLOBAL_LABELS, ...GLOBAL_EXTRA_LABELS];
const SECTION_RE = /^## (.+?)\s*$/;

function die(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

function usage(code = 1) {
  const text = `用法：
  node huru-snapshot.mjs --root <项目路径> --file <Huru 版本文件> [选项]

必填：
  --root <路径>   客户项目根目录
  --file <路径>   huru_pull / huru_push 返回的 .md 版本文件

选项：
  --publish-state <saved|published>  发布状态，默认 saved
  --note <说明>                     覆盖版本文件里的 note
  --bot-name <名称>                 覆盖从 inbound-bot.json 解析出的机器人名
  -h, --help                        显示本帮助

输出：归档路径、版本号、测试快照路径和 fields_sha256（JSON）。`;
  (code === 0 ? console.log : console.error)(text);
  process.exit(code);
}

function parseArgs(argv) {
  const out = { root: null, file: null, publishState: 'saved', note: null, botName: null };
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
      case '--file': out.file = next(); break;
      case '--publish-state': out.publishState = next(); break;
      case '--note': out.note = next(); break;
      case '--bot-name': out.botName = next(); break;
      case '-h':
      case '--help': usage(0); break;
      default: die(`未知参数 ${arg}（--help 查看用法）`);
    }
  }
  if (!out.root) die('缺少 --root');
  if (!out.file) die('缺少 --file');
  if (!['saved', 'published'].includes(out.publishState)) {
    die(`--publish-state 只支持 saved 或 published，收到：${out.publishState}`);
  }
  return out;
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function stamp(date) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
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

function sanitize(text, fallback = '未命名') {
  const cleaned = String(text === null || text === undefined ? '' : text)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+$/, '_')
    .trim();
  return cleaned || fallback;
}

function rel(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function parseDoc(raw, knownLabels) {
  const lines = String(raw).replace(/\r\n/g, '\n').split('\n');
  const meta = {};
  let i = 0;
  if (lines[0] === '---') {
    i = 1;
    while (i < lines.length && lines[i] !== '---') {
      const colon = lines[i].indexOf(':');
      if (colon > 0) meta[lines[i].slice(0, colon).trim()] = lines[i].slice(colon + 1).trim();
      i += 1;
    }
    i += 1;
  }

  const known = new Set(knownLabels);
  const sections = {};
  let current = null;
  let buffer = [];
  const flush = () => {
    if (!current) return;
    while (buffer.length && buffer[0].trim() === '') buffer.shift();
    sections[current] = buffer
      .join('\n')
      .replace(new RegExp(`^##${ZERO_WIDTH}`, 'gm'), '##')
      .replace(/\s+$/, '');
  };
  for (; i < lines.length; i += 1) {
    const match = SECTION_RE.exec(lines[i]);
    if (match && known.has(match[1].trim())) {
      flush();
      current = match[1].trim();
      buffer = [];
      continue;
    }
    if (current) buffer.push(lines[i]);
  }
  flush();
  return { meta, sections };
}

function canonicalFields(labels, sections) {
  const fields = {};
  for (const label of labels) fields[label] = sections[label] || '';
  return fields;
}

function fieldsHash(labels, fields) {
  const canonical = labels.map((label) => `${label}\u0000${fields[label] || ''}`).join('\u0001');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function nextVersion(dir, scene) {
  let max = 0;
  if (fs.existsSync(dir)) {
    for (const name of fs.readdirSync(dir)) {
      const match = new RegExp(`^${escapeRegExp(scene)}_V(\\d{3})_`).exec(name);
      if (match) max = Math.max(max, Number(match[1]));
    }
  }
  return `V${String(max + 1).padStart(3, '0')}`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function latestArchive(dir, scene) {
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir)
    .filter((name) => new RegExp(`^${escapeRegExp(scene)}_V\\d{3}_.+\\.md$`).test(name))
    .sort();
  return names.length ? path.join(dir, names[names.length - 1]) : null;
}

function resolveBot(root, robotId, override) {
  if (override) return sanitize(override, `机器人-${robotId}`);
  const configPath = path.join(root, '.claude', 'inbound-bot.json');
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    for (const bot of config.bots || []) {
      try {
        const url = new URL(bot.url);
        if (url.searchParams.get('id') === String(robotId)) return sanitize(bot.name, `机器人-${robotId}`);
      } catch {
        // 单个机器人 URL 无效时继续找下一个
      }
    }
  } catch {
    // 没有配置时退回机器人 ID
  }
  return sanitize(`机器人-${robotId}`, '机器人');
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    die(`版本记录 JSON 无法解析，先修复再归档：${file}（${error.message}）`);
  }
  return fallback;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function renderVersionRecord(record, root, botDir) {
  const rows = [...record.versions].sort((a, b) => {
    if (a.time !== b.time) return a.time < b.time ? 1 : -1;
    return a.version < b.version ? 1 : -1;
  });

  const latestByScene = new Map();
  for (const entry of rows) {
    const key = entry.target === 'global' ? GLOBAL_SCENE : entry.scene;
    if (!latestByScene.has(key)) latestByScene.set(key, entry);
  }

  const baseline = [
    '## 当前基线',
    '',
    '| 场景 | 最新版本 | 发布状态 | 归档 | 测试基线 |',
    '|---|---|---|---|---|',
  ];
  for (const [scene, entry] of latestByScene) {
    const snapshot = entry.snapshot
      ? `\`${entry.snapshot}\`<br>\`fields_sha256:${entry.fields_sha256}\``
      : '—';
    baseline.push(`| ${scene} | ${entry.version} | ${entry.publish_state} | \`${entry.archive}\` | ${snapshot} |`);
  }
  if (!latestByScene.size) baseline.push('| — | — | — | — | — |');

  const detail = [
    '## 版本明细',
    '',
    '| 版本 | 场景 | 时间 | 类型 | 说明 | 发布状态 | 归档 |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const entry of rows) {
    const note = String(entry.note || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    detail.push(`| ${entry.version} | ${entry.scene} | ${entry.time} | ${entry.kind || '—'} | ${note || '—'} | ${entry.publish_state} | \`${entry.archive}\` |`);
  }
  if (!rows.length) detail.push('| — | — | — | — | — | — | — |');

  return [
    '# Huru 配置版本记录',
    '',
    `- 机器人：${record.bot_name}（ID ${record.bot_id}）`,
    `- 归档目录：\`05-Huru配置/${botDir}/\``,
    `- 更新：${record.updated_at}`,
    '',
    '> 本文件由 `huru-snapshot.mjs` 生成，不要手改。每次 `huru_push` 后用新版本文件重新生成。',
    '',
    ...baseline,
    '',
    ...detail,
    '',
  ].join('\n');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = path.resolve(opts.root);
  const file = path.resolve(opts.file);
  if (!fs.existsSync(root)) die(`项目目录不存在：${root}`);
  if (!fs.existsSync(file)) die(`版本文件不存在：${file}`);

  const raw = fs.readFileSync(file, 'utf8');
  const { meta, sections } = parseDoc(raw, ALL_LABELS);
  const robotId = meta.robot || 'unknown';
  const scene = meta.scene || '';
  if (!scene) die('版本文件缺少 scene，无法归档。');
  if (String(meta.fields || '').trim()) {
    die(`这是按字段拉取的局部快照（fields: ${meta.fields}），不能作为完整测试基线；请先全量 huru_pull（不传 fields）再归档。`);
  }
  const target = scene === GLOBAL_SCENE ? 'global' : 'scene';
  const labels = target === 'global'
    ? [...GLOBAL_LABELS, ...GLOBAL_EXTRA_LABELS]
    : [...SCENE_LABELS, ...SCENE_EXTRA_LABELS];
  const fields = canonicalFields(labels, sections);
  const hash = fieldsHash(labels, fields);

  const botName = resolveBot(root, robotId, opts.botName);
  const botDir = sanitize(botName, `机器人-${robotId}`);
  const baseDir = path.join(root, '05-Huru配置', botDir);
  const sceneDir = target === 'global'
    ? path.join(baseDir, '全局配置')
    : path.join(baseDir, '场景', sanitize(scene, '未命名场景'));
  fs.mkdirSync(sceneDir, { recursive: true });

  const recordJsonPath = path.join(baseDir, '版本记录.json');
  const record = readJson(recordJsonPath, {
    schema_version: 'wtf-huru-versions/v1',
    bot_id: String(robotId),
    bot_name: botName,
    updated_at: '',
    versions: [],
  });
  record.bot_id = String(robotId);
  record.bot_name = botName;

  const latest = latestArchive(sceneDir, sanitize(scene, '未命名场景'));
  if (latest) {
    const previous = parseDoc(fs.readFileSync(latest, 'utf8'), ALL_LABELS);
    const previousFields = canonicalFields(labels, previous.sections);
    if (fieldsHash(labels, previousFields) === hash) {
      const existing = record.versions.find((entry) => entry.archive === rel(root, latest)) || null;
      console.log(JSON.stringify({
        ok: true,
        unchanged: true,
        reason: '字段与上一版完全相同，未新增版本。',
        archive: rel(root, latest),
        version: existing ? existing.version : null,
        snapshot: existing ? existing.snapshot : null,
        fields_sha256: hash,
      }, null, 2));
      return;
    }
  }

  const version = nextVersion(sceneDir, sanitize(scene, '未命名场景'));
  const archiveName = `${sanitize(scene, '未命名场景')}_${version}_${stamp(new Date())}.md`;
  const archivePath = path.join(sceneDir, archiveName);
  fs.writeFileSync(archivePath, raw, 'utf8');

  const now = rfc3339Now();
  let snapshotRel = null;
  let snapshotFileHash = null;
  if (target === 'scene') {
    const snapshotDir = path.join(root, '02-整合后材料', '已定稿', '场景配置', botDir);
    const snapshotName = `${sanitize(scene, '未命名场景')}_配置快照_${version}.json`;
    const snapshotPath = path.join(snapshotDir, snapshotName);
    const snapshot = {
      schema_version: 'wtf-scene-snapshot/v2',
      bot: botName,
      bot_id: String(robotId),
      scene,
      scene_id: meta.sceneId || '',
      version,
      captured_at: meta.time || '',
      archived_at: now,
      publish_state: opts.publishState,
      source: {
        huru_version: rel(root, archivePath),
        kind: meta.kind || '',
        note: opts.note || meta.note || '',
      },
      fields,
      empty_fields: labels.filter((label) => !fields[label]),
      fields_sha256: hash,
    };
    writeJson(snapshotPath, snapshot);
    const fileHash = crypto.createHash('sha256').update(fs.readFileSync(snapshotPath)).digest('hex');
    const shaPath = `${snapshotPath}.sha256`;
    fs.writeFileSync(shaPath, `${fileHash}  ${snapshotName}\n`, 'utf8');
    snapshotRel = rel(root, snapshotPath);
    snapshotFileHash = fileHash;
  }

  const entry = {
    version,
    scene,
    target,
    time: meta.time || '',
    kind: meta.kind || '',
    note: opts.note || meta.note || '',
    archived_at: now,
    publish_state: opts.publishState,
    archive: rel(root, archivePath),
    snapshot: snapshotRel,
    fields_sha256: hash,
    snapshot_file_sha256: snapshotFileHash,
  };
  record.versions.push(entry);
  record.updated_at = now;
  writeJson(recordJsonPath, record);

  const recordMdPath = path.join(baseDir, '版本记录.md');
  fs.writeFileSync(recordMdPath, renderVersionRecord(record, root, botDir), 'utf8');

  console.log(JSON.stringify({
    ok: true,
    unchanged: false,
    bot: botName,
    bot_id: String(robotId),
    scene,
    target,
    version,
    archive: rel(root, archivePath),
    snapshot: snapshotRel,
    fields_sha256: hash,
    publish_state: opts.publishState,
    version_record: rel(root, recordMdPath),
  }, null, 2));
}

main();
