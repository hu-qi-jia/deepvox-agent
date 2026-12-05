// Claude Code 的本地 MCP 服务器：把「读 / 写当前场景的文本字段」暴露成工具。
//
// 启动方式：Claude Code 通过 huru 插件（plugins/huru/.mcp.json）或项目根目录的 .mcp.json 拉起（stdio）。
//
// 链路：这里 ←WebSocket(127.0.0.1)→ 扩展后台 ←runtime 端口→ 内容脚本 → 页面。
// 版本文件：.huru/<机器人id>/<场景名>/<时间>.md，由这里负责读写。
//
// 约定：
// - 只操作扩展当前打开的场景
// - 字段用中文名（场景名称、处理流程、场景知识…），也接受 DOM id
// - 富文本里的变量写成 {{变量名}}
// - 推送后页面还需要使用者自己点「保存」

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createBridge } from './lib/bridge.mjs';
import { createRpc, createLineReader } from './lib/mcp-rpc.mjs';
import { buildDoc, parseDoc, isoLocal, versionDir, writeVersion, latestVersion } from './lib/version-doc.mjs';

const require = createRequire(import.meta.url);
const { resolve: resolveField } = require('../src/lib/mcp-fields.js');
const { MCP_PORT: DEFAULT_PORT } = require('../src/lib/messages.js');

const log = (text) => process.stderr.write(`[huru-mcp] ${text}\n`);

const PORT = Number(process.env.HURU_MCP_PORT) || DEFAULT_PORT;
// 默认写到「当前项目」下的 .huru：以插件形式安装时，插件目录是只读缓存，不能往那里写。
const HOME = process.env.HURU_HOME
  ? path.resolve(process.env.HURU_HOME)
  : path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd(), '.huru');

const bridge = createBridge({
  port: PORT,
  log,
  onError(error) {
    if (error && error.code === 'EADDRINUSE') {
      log(`端口 ${PORT} 已被占用：可能已经有一个 Claude Code 会话在使用它。`);
      process.exit(1);
    }
  },
});

function summarize(fields) {
  return (Array.isArray(fields) ? fields : []).map((field) => ({
    field: field.label,
    count: field.available ? field.count : null,
    max: field.max,
    hidden: !!field.hidden,
    ...(field.available ? {} : { unavailable: field.error || field.reason || '字段不可用' }),
  }));
}

function sameFields(previous, next) {
  const a = previous || {};
  const b = next || {};
  const clean = (value) => String(value || '').replace(/\s+$/, '');
  const labels = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const label of labels) {
    if (clean(a[label]) !== clean(b[label])) return false;
  }
  return true;
}

function sceneMeta(page) {
  return { robotId: page.robotId, scene: page.sceneName, sceneId: page.sceneId };
}

/** 读当前页面全部字段；失败或场景不明时返回可读错误。 */
async function readPage() {
  const page = await bridge.call('read_all');
  if (!page || page.ok === false) return { error: (page && page.error) || '读取页面失败' };
  if (!page.sceneName) return { error: page.warning || '无法确定当前场景' };
  return { page };
}

async function saveVersion(page, { kind, note, date }) {
  const dir = versionDir(HOME, page.robotId, page.sceneName);
  const fields = page.fields.map((field) => ({
    label: field.label,
    text: field.available ? field.text || '' : '',
  }));
  const doc = buildDoc({
    robot: page.robotId,
    scene: page.sceneName,
    sceneId: page.sceneId,
    time: isoLocal(date),
    kind,
    note,
    fields,
  });
  return { path: writeVersion(dir, date, doc), doc, dir, fields };
}

async function toolStatus() {
  const connection = bridge.status();
  if (!connection.connected) {
    return {
      connected: false,
      error: '扩展没有连上本地 MCP 服务器。',
      hint: '确认扩展已加载；打开 b.163.com/deepvox/agentbot 页面后会自动重连。',
    };
  }
  try {
    const page = await bridge.call('status');
    if (!page || page.ok === false) return { connected: true, ok: false, error: (page && page.error) || '页面没有响应' };
    return {
      connected: true,
      ok: true,
      robotId: page.robotId,
      scene: page.sceneName,
      sceneId: page.sceneId,
      scenes: page.scenes,
      warning: page.warning || undefined,
      page: page.page,
      fields: summarize(page.fields),
    };
  } catch (error) {
    return { connected: false, error: error.message };
  }
}

async function toolScan() {
  const connection = bridge.status();
  if (!connection.connected) {
    return {
      connected: false,
      error: '扩展没有连上本地 MCP 服务器。',
      hint: '确认扩展已加载；打开 b.163.com/deepvox/agentbot 页面后会自动重连。',
    };
  }
  try {
    const page = await bridge.call('scan_fields');
    if (!page || page.ok === false) return { connected: true, ok: false, error: (page && page.error) || '页面没有响应' };
    return {
      connected: true,
      ok: true,
      robotId: page.robotId,
      scene: page.sceneName,
      page: page.page,
      fields: page.fields,
    };
  } catch (error) {
    return { connected: false, error: error.message };
  }
}

async function toolPull(args) {  const { page, error } = await readPage();
  if (error) return { ok: false, error };

  const date = new Date();
  const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : '拉取页面当前内容';
  const dir = versionDir(HOME, page.robotId, page.sceneName);
  const fields = page.fields.map((field) => ({
    label: field.label,
    text: field.available ? field.text || '' : '',
  }));
  const next = {};
  for (const item of fields) next[item.label] = item.text;

  const previous = latestVersion(dir);
  if (previous && sameFields(previous.fields, next)) {
    return {
      ok: true,
      unchanged: true,
      path: previous.path,
      ...sceneMeta(page),
      fields: summarize(page.fields),
      note: '内容和上一版相同，没有新建文件。',
    };
  }

  const doc = buildDoc({
    robot: page.robotId,
    scene: page.sceneName,
    sceneId: page.sceneId,
    time: isoLocal(date),
    kind: 'pull',
    note,
    fields,
  });
  const file = writeVersion(dir, date, doc);

  return {
    ok: true,
    unchanged: false,
    path: file,
    ...sceneMeta(page),
    fields: summarize(page.fields),
    ...(args.includeText ? { content: doc } : {}),
    note: '已存成一版。修改这个文件后，用 huru_push 传文件路径即可写回页面。',
  };
}

async function toolPush(args) {
  let entries = null;
  let note = typeof args.note === 'string' ? args.note.trim() : '';
  let source = null;

  if (typeof args.file === 'string' && args.file.trim()) {
    const absolute = path.resolve(args.file.trim());
    let raw;
    try {
      raw = fs.readFileSync(absolute, 'utf8');
    } catch (error) {
      return { ok: false, error: `读不到文件：${absolute}` };
    }
    const parsed = parseDoc(raw);

    let status;
    try {
      status = await bridge.call('status');
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (!status || status.ok === false) return { ok: false, error: (status && status.error) || '页面没有响应' };
    if (!status.sceneName) return { ok: false, error: status.warning || '无法确定当前场景' };
    if (parsed.meta.robot && String(parsed.meta.robot) !== String(status.robotId)) {
      return { ok: false, error: `文件属于机器人 ${parsed.meta.robot}，当前页面是 ${status.robotId}。` };
    }
    if (parsed.meta.scene && parsed.meta.scene !== status.sceneName) {
      return { ok: false, error: `文件属于场景「${parsed.meta.scene}」，当前打开的是「${status.sceneName}」。` };
    }

    entries = Object.keys(parsed.fields).map((label) => ({ key: label, text: parsed.fields[label] }));
    source = absolute;
    if (!note) note = parsed.meta.note || '';
  } else if (args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields)) {
    entries = Object.keys(args.fields).map((key) => ({
      key,
      text: String(args.fields[key] === null || args.fields[key] === undefined ? '' : args.fields[key]),
    }));
  }

  if (!entries || !entries.length) {
    return { ok: false, error: '没有要写入的内容：传 file（推荐）或 fields。' };
  }
  const unknown = entries.filter((entry) => !resolveField(entry.key)).map((entry) => entry.key);
  if (unknown.length) {
    return { ok: false, error: `不认识的字段：${unknown.join('、')}` };
  }

  const written = await bridge.call('write_fields', { fields: entries });
  if (!written || written.ok === false) {
    return { ok: false, error: (written && written.error) || '写入失败', results: written && written.results };
  }

  let version = null;
  let warning = '';
  let summary = null;
  try {
    const { page, error } = await readPage();
    if (error) {
      warning = `已写入页面，但回读失败，没有存版本：${error}`;
    } else {
      const saved = await saveVersion(page, { kind: 'push', note: note || source || '', date: new Date() });
      version = saved.path;
      summary = summarize(page.fields);
    }
  } catch (error) {
    warning = `已写入页面，但存版本失败：${error.message}`;
  }

  return {
    ok: true,
    results: written.results,
    version,
    fields: summary || undefined,
    source: source || undefined,
    warning: warning || undefined,
    note: '页面上的内容已经更新；还需要你在页面上点「保存」才会生效。',
  };
}

const TOOLS = [
  {
    name: 'huru_status',
    description:
      '查看呼入机器人助手是否连上页面：当前机器人、当前场景、全部场景列表，以及 14 个文本字段的字数和上限。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'huru_scan',
    description:
      '列出当前页面所有带 id 的可填控件（输入框、文本域、富文本编辑器），返回标签、类型、字数上限、是否可见、当前字数。用来发现 14 个场景字段以外的字段，比如「全局配置」里的角色名称、开场白话术。只读。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'huru_pull',
    description:
      '读取扩展当前打开场景的全部文本字段（页面当前编辑态，不是已保存的旧值），存成一版 Markdown 快照，返回文件路径。内容与上一版相同时不新建文件。日常用法：先 pull 拿到文件，再用编辑工具改这个文件。',
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string', description: '这一版的说明，写进版本文件' },
        includeText: { type: 'boolean', description: '为 true 时把完整内容也放进返回结果（默认只返回路径和字数）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'huru_push',
    description:
      '把内容写进扩展当前打开的场景。推荐传 file：版本文件的路径，工具直接读文件，不需要把全文放进参数。也可以传 fields（字段中文名 → 文本）。写入前会校验每个字段的上限和 {{变量名}}；全部通过才写。写完自动存一版快照。写的是页面表单，使用者还需要在页面上点「保存」。只操作当前打开的场景。',
    inputSchema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          description: '版本文件路径。文件里的 robot / scene 必须和当前页面一致；只写文件里出现的字段。',
        },
        fields: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '字段中文名 → 文本。不传 file 时使用。',
        },
        note: { type: 'string', description: '这一版的说明，写进版本文件' },
      },
      additionalProperties: false,
    },
  },
];

const rpc = createRpc({
  serverInfo: { name: 'huru-agent', version: '1.0.0' },
  tools: TOOLS,
  log,
  callTool(name, args) {
    if (name === 'huru_status') return toolStatus();
    if (name === 'huru_scan') return toolScan();
    if (name === 'huru_pull') return toolPull(args || {});
    if (name === 'huru_push') return toolPush(args || {});
    throw new Error(`Unknown tool: ${name}`);
  },
});

let queue = Promise.resolve();
const reader = createLineReader((line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    log(`忽略无法解析的消息：${line.slice(0, 120)}`);
    return;
  }
  queue = queue.then(async () => {
    const reply = await rpc.handle(message);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  }).catch((error) => log(`处理消息出错：${error && error.message ? error.message : error}`));
});

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => reader.push(chunk));
process.stdin.on('end', () => reader.flush());

process.on('uncaughtException', (error) => {
  log(`未捕获的异常：${error && error.stack ? error.stack : error}`);
});

process.on('SIGINT', () => {
  bridge.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
});

log(`已启动：端口 ${PORT}，版本目录 ${HOME}`);
