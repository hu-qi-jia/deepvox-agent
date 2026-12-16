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
// - 标签 / 列表类字段（完成条件、场景红线、转人工条件、全局红线、意图调教）只走接口：
//   跨场景 / 全局直接写服务器；写当前页面时整批改走接口，并提示刷新页面

import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { createBridge } from './lib/bridge.mjs';
import { createRpc, createLineReader } from './lib/mcp-rpc.mjs';
import { buildDoc, parseDoc, isoLocal, versionDir, writeVersion, latestVersion, sanitizeSegment } from './lib/version-doc.mjs';
import { resolveHome } from './lib/home.mjs';

const require = createRequire(import.meta.url);
const {
  resolveAny: resolveField,
  resolveSceneApi,
  resolveGlobalApi,
  SCENE_FIELDS,
  GLOBAL_FIELDS,
  SCENE_API_FIELDS,
  GLOBAL_API_FIELDS,
} = require('../src/lib/mcp-fields.js');
const { isListKind } = require('../src/lib/mcp-list.js');
const { MCP_PORT: DEFAULT_PORT } = require('../src/lib/messages.js');

// 版本文件里只有这些是字段小节；正文里以 ## 开头的内容（如「## 场景说明」）不算。
const KNOWN_LABELS = new Set(
  [...SCENE_FIELDS, ...GLOBAL_FIELDS, ...SCENE_API_FIELDS, ...GLOBAL_API_FIELDS].map((field) => field.label),
);

const log = (text) => process.stderr.write(`[huru-mcp] ${text}\n`);

const PORT = Number(process.env.HURU_MCP_PORT) || DEFAULT_PORT;
// 默认写到「当前项目」下的 .huru；Claude 插件用 CLAUDE_PROJECT_DIR，Codex 插件用 ~/.huru。
const HOME = resolveHome();

// 读取来源开关：live 读页面 / 接口上的最新配置；local 只读本地快照。
// 存在 .huru/config.json 里，每次调用都现读，改完立即生效。
const CONFIG_FILE = path.join(HOME, 'config.json');
const MODE_RULES = Object.freeze({
  live: '实时模式：huru_pull 读页面 / 接口上的最新配置。',
  local: '本地模式：huru_pull 只返回本地最新快照，不读页面；huru_push 仍然写服务器，以本地内容为准。',
});

function readConfig() {
  try {
    const json = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return json && typeof json === 'object' ? json : {};
  } catch (error) {
    return {};
  }
}

function readMode() {
  return readConfig().readMode === 'local' ? 'local' : 'live';
}

async function toolMode(args) {
  const config = readConfig();
  const current = config.readMode === 'local' ? 'local' : 'live';
  const wanted = typeof args.read === 'string' ? args.read.trim() : '';
  if (!wanted) return { ok: true, readMode: current, rule: MODE_RULES[current], config: CONFIG_FILE };
  if (wanted !== 'live' && wanted !== 'local') {
    return { ok: false, error: 'read 只能是 "live" 或 "local"。', readMode: current, rule: MODE_RULES[current] };
  }
  try {
    fs.mkdirSync(HOME, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, `${JSON.stringify({ ...config, readMode: wanted }, null, 2)}\n`, 'utf8');
  } catch (error) {
    return { ok: false, error: `写不进配置文件 ${CONFIG_FILE}：${error.message}`, readMode: current, rule: MODE_RULES[current] };
  }
  return { ok: true, readMode: wanted, changed: wanted !== current, rule: MODE_RULES[wanted], config: CONFIG_FILE };
}

const bridge = createBridge({
  port: PORT,
  log,
  onProxy() {
    log(`端口 ${PORT} 已有服务器，本实例改为代理，不再监听。`);
  },
});

// 一次工具调用指定的机器人：跟着调用链传下去，每个发往页面的调用都带上，不会漏。
const robotScope = new AsyncLocalStorage();

/** 调扩展：自动带上这次工具调用指定的 robot（桥接按它选标签页，页面按它核对）。 */
function call(method, params = {}, options = {}) {
  const robot = robotScope.getStore();
  return bridge.call(method, robot ? { ...params, robot } : params, options);
}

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
  // 只比这一版里有的字段：按字段拉取的快照是完整快照的子集
  for (const label of Object.keys(b)) {
    if (clean(a[label]) !== clean(b[label])) return false;
  }
  return true;
}

/**
 * 按字段拉取：把用户给的字段名（中文名或 id）解析成字段标签。
 * 不传或空数组表示全部。resolve 决定认哪些字段（场景接口 / 全局接口）。
 * @returns {{ labels: string[] | null } | { error: string }}
 */
function pickLabels(wanted, resolve) {
  if (!Array.isArray(wanted) || !wanted.length) return { labels: null };
  const labels = [];
  const unknown = [];
  for (const raw of wanted) {
    const key = String(raw === null || raw === undefined ? '' : raw).trim();
    const field = key ? resolve(key) : null;
    if (!field) {
      unknown.push(key || String(raw));
      continue;
    }
    if (!labels.includes(field.label)) labels.push(field.label);
  }
  if (unknown.length) return { error: `不认识的字段：${unknown.join('、')}` };
  return { labels };
}

function sceneMeta(page) {
  return { robotId: page.robotId, scene: page.sceneName, sceneId: page.sceneId, target: page.target };
}

/** 读当前页面全部字段；失败或场景不明时返回可读错误。 */
async function readPage() {
  const page = await call('read_all');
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
    labels: KNOWN_LABELS,
  });
  return { path: writeVersion(dir, date, doc), doc, dir, fields };
}

/** 跨场景写入前后的快照：read_scene 的结果直接存一版。 */
async function saveSceneSnapshot(scene, { kind, note, date }) {
  const dir = versionDir(HOME, scene.robotId, scene.sceneName);
  const fields = scene.fields.map((field) => ({
    label: field.label,
    text: field.available ? field.text || '' : '',
  }));
  const doc = buildDoc({
    robot: scene.robotId,
    scene: scene.sceneName,
    sceneId: scene.sceneId,
    time: isoLocal(date),
    kind,
    note,
    fields,
    labels: KNOWN_LABELS,
  });
  return { path: writeVersion(dir, date, doc) };
}

async function toolStatus(args) {
  const connection = bridge.status();
  const mode = readMode();
  if (!connection.connected) {
    return {
      connected: false,
      readMode: mode,
      rule: MODE_RULES[mode],
      error: '扩展没有连上本地 MCP 服务器。',
      hint: '确认扩展已加载；打开 b.163.com/deepvox/agentbot 页面后会自动重连。',
    };
  }
  let located;
  try {
    located = await call('__connections');
  } catch (error) {
    return { connected: false, error: error.message };
  }
  const warnings = [];
  if (located.unresponsive) warnings.push(`有 ${located.unresponsive} 个扩展没有应答（可能没重载新版），它开着的配置页不会被找到`);
  const base = { connected: true, readMode: mode, rule: MODE_RULES[mode], connections: located.tabs };
  if (!args.robot && new Set(located.tabs.map((item) => item.profile)).size > 1) {
    return {
      ...base,
      ok: true,
      warning: warnings.join('；') || undefined,
      note: '连着多个 Chrome 账号，请传 robot 指定要查看的机器人。',
    };
  }
  try {
    const page = await call('status');
    if (!page || page.ok === false) return { ...base, ok: false, error: (page && page.error) || '页面没有响应' };
    if (page.warning) warnings.push(page.warning);
    return {
      ...base,
      ok: true,
      robotId: page.robotId,
      scene: page.sceneName,
      sceneId: page.sceneId,
      target: page.target,
      scenes: page.scenes,
      warning: warnings.join('；') || undefined,
      page: page.page,
      fields: summarize(page.fields),
    };
  } catch (error) {
    return { ...base, ok: false, error: error.message };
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
    const page = await call('scan_fields');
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

/** 列表类字段只存在于接口里：读当前页面时单独走一次接口，把它们并进快照。 */
async function readListFields(page) {
  const method = page.target === 'global' ? 'read_global' : 'read_scene';
  const params = page.target === 'global' ? {} : { scene: page.sceneName };
  let result;
  try {
    result = await call(method, params);
  } catch (error) {
    return { fields: [], warning: `列表类字段读取失败：${error.message}` };
  }
  if (!result || result.ok === false) {
    return { fields: [], warning: `列表类字段读取失败：${(result && result.error) || '读取失败'}` };
  }
  return { fields: (result.fields || []).filter((field) => isListKind(field.kind)), warning: '' };
}

/** 本地模式下的拉取：不碰页面，返回 .huru/<机器人id>/<场景名>/ 里最新的一版快照。 */
function localSnapshot(scene, robot) {
  const sceneDir = sanitizeSegment(scene);
  let robots = [];
  try {
    robots = fs
      .readdirSync(HOME, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    return { error: `本地还没有任何快照（${HOME}）。先切回 live 拉一版。` };
  }
  if (robot) robots = robots.filter((name) => name === String(robot));
  const owners = robots.filter((name) => fs.existsSync(path.join(HOME, name, sceneDir)));
  if (!owners.length) return { error: `本地没有「${scene}」的快照（${HOME}）。先切回 live 拉一版。` };
  if (owners.length > 1) {
    return { error: `本地有 ${owners.length} 个机器人都存了「${scene}」：${owners.join('、')}。请传 robot 指定。` };
  }
  const dir = path.join(HOME, owners[0], sceneDir);
  const docs = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      try {
        return { name, path: file, ...parseDoc(fs.readFileSync(file, 'utf8'), KNOWN_LABELS) };
      } catch (error) {
        return null;
      }
    })
    .filter(Boolean);
  if (!docs.length) return { error: `本地没有「${scene}」的快照（${dir}）。先切回 live 拉一版。` };
  // 优先用最新的全量快照；只有按字段摘出来的小快照时退回最新的一版
  const full = docs.filter((doc) => !doc.meta.fields);
  const latest = full.length ? full[full.length - 1] : docs[docs.length - 1];
  return { robotId: owners[0], latest };
}

async function pullLocal(args) {
  const sceneName = typeof args.scene === 'string' ? args.scene.trim() : '';
  let scene = args.target === 'global' ? '全局配置' : sceneName;
  if (!scene) {
    // 没指定场景：只取页面当前选中的场景名，不读内容
    let page;
    try {
      page = await call('status', { light: true });
    } catch (error) {
      return { ok: false, error: `本地模式下要指定 scene（${error.message}）。` };
    }
    if (!page || page.ok === false || !page.sceneName) {
      return { ok: false, error: (page && (page.warning || page.error)) || '本地模式下要指定 scene。' };
    }
    scene = page.sceneName;
  }
  const found = localSnapshot(scene, args.robot);
  if (found.error) return { ok: false, error: found.error };
  const { latest } = found;
  const isGlobal = scene === '全局配置' && !latest.meta.sceneId;
  const picked = pickLabels(args.fields, isGlobal ? resolveGlobalApi : resolveSceneApi);
  if (picked.error) return { ok: false, error: picked.error };

  if (picked.labels) {
    // 按字段拉取：从本地最新快照里摘出这些字段，另存一版小快照（不读页面）
    const date = new Date();
    const fields = picked.labels.map((label) => ({ label, text: latest.fields[label] || '' }));
    const doc = buildDoc({
      robot: found.robotId,
      scene,
      sceneId: latest.meta.sceneId || null,
      time: isoLocal(date),
      kind: 'pull',
      note: `本地快照摘出（只含：${picked.labels.join('、')}）`,
      fields,
      labels: KNOWN_LABELS,
      only: picked.labels,
    });
    const file = writeVersion(path.dirname(latest.path), date, doc);
    return {
      ok: true,
      source: 'local',
      readMode: 'local',
      unchanged: false,
      path: file,
      ...(args.includeText ? { content: doc } : {}),
      robotId: found.robotId,
      scene,
      sceneId: latest.meta.sceneId || null,
      target: isGlobal ? 'global' : 'scene',
      fields: summarize(fields.map((item) => ({ label: item.label, available: true, count: item.text.length, max: null, hidden: false }))),
      note: `本地模式：从本地最新快照里摘出这些字段（${picked.labels.join('、')}），没有读页面。huru_push 传这个文件时只写这些字段。`,
    };
  }

  const fields = Object.keys(latest.fields).map((label) => ({
    label,
    available: true,
    count: latest.fields[label].length,
    max: null,
    hidden: false,
  }));
  return {
    ok: true,
    source: 'local',
    readMode: 'local',
    unchanged: true,
    path: latest.path,
    ...(args.includeText ? { content: fs.readFileSync(latest.path, 'utf8') } : {}),
    robotId: found.robotId,
    scene,
    sceneId: latest.meta.sceneId || null,
    target: isGlobal ? 'global' : 'scene',
    fields: summarize(fields),
    note: `本地模式：没有读页面，这是本地最新的一版快照（${latest.meta.time || latest.name}）。要读服务器上的最新内容，用 huru_mode 切回 live。`,
  };
}

async function toolPull(args) {
  if (readMode() === 'local') return pullLocal(args);
  const sceneName = typeof args.scene === 'string' ? args.scene.trim() : '';
  const wantGlobal = args.target === 'global';
  let page = null;
  let extra = {};
  let note = '';
  if (wantGlobal) {
    let result;
    try {
      result = await call('read_global', {});
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (!result || result.ok === false) return { ok: false, error: (result && result.error) || '读取全局配置失败' };
    page = {
      robotId: result.robotId,
      sceneName: result.sceneName,
      sceneId: result.sceneId,
      target: 'global',
      fields: result.fields,
    };
    extra = { structure: result.structure, rowVersion: result.rowVersion };
    note = '已通过页面接口读出全局配置（没有切换页面）。修改这个文件后，用 huru_push 传 target: "global" 和文件路径写回。';
  } else if (sceneName) {
    let result;
    try {
      result = await call('read_scene', { scene: sceneName });
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (!result || result.ok === false) return { ok: false, error: (result && result.error) || '读取场景失败' };
    page = {
      robotId: result.robotId,
      sceneName: result.sceneName,
      sceneId: result.sceneId,
      target: 'scene',
      fields: result.fields,
    };
    extra = { structure: result.structure, rowVersion: result.rowVersion };
    note = '已通过页面接口读出该场景（没有切换页面）。修改这个文件后，用 huru_push 传场景名和文件路径写回。';
  } else {
    const read = await readPage();
    if (read.error) return { ok: false, error: read.error };
    page = read.page;
    const lists = await readListFields(page);
    page.fields = page.fields.concat(lists.fields);
    if (lists.warning) extra = { warning: lists.warning };
    note = '已存成一版。修改这个文件后，用 huru_push 传文件路径即可写回页面；文件里带完成条件 / 红线 / 转人工条件 / 意图调教时整批改走接口，写完请刷新页面。';
  }

  // 按字段拉取：快照里只写指定的字段（推送时也只写这些）
  const picked = pickLabels(args.fields, page.target === 'global' ? resolveGlobalApi : resolveSceneApi);
  if (picked.error) return { ok: false, error: picked.error };
  if (picked.labels) {
    const missing = picked.labels.filter((label) => !page.fields.some((field) => field.label === label));
    if (missing.length) return { ok: false, error: `页面上没有这些字段：${missing.join('、')}` };
    page.fields = page.fields.filter((field) => picked.labels.includes(field.label));
  }
  const only = picked.labels;

  const date = new Date();
  const versionNote =
    typeof args.note === 'string' && args.note.trim()
      ? args.note.trim()
      : only
        ? `拉取页面当前内容（只含：${only.join('、')}）`
        : '拉取页面当前内容';
  const dir = versionDir(HOME, page.robotId, page.sceneName);
  const fields = page.fields.map((field) => ({
    label: field.label,
    text: field.available ? field.text || '' : '',
  }));
  const next = {};
  for (const item of fields) next[item.label] = item.text;

  const previous = latestVersion(dir, KNOWN_LABELS);
  // 覆盖范围也要一样：全量对全量，按字段对同样的字段
  const coverage = only ? only.join('、') : '';
  const sameCoverage = previous ? (previous.meta.fields || '') === coverage : false;
  if (previous && sameCoverage && sameFields(previous.fields, next)) {
    return {
      ok: true,
      unchanged: true,
      path: previous.path,
      ...sceneMeta(page),
      ...extra,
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
    note: versionNote,
    fields,
    labels: KNOWN_LABELS,
    only,
  });
  const file = writeVersion(dir, date, doc);

  return {
    ok: true,
    unchanged: false,
    path: file,
    ...sceneMeta(page),
    ...extra,
    fields: summarize(page.fields),
    ...(args.includeText ? { content: doc } : {}),
    note: only ? `${note}本版只含：${only.join('、')}；huru_push 传这个文件时只写这些字段。` : note,
  };
}

/** 走页面接口写服务器（跨场景 / 全局 / 当前页面的列表类字段）。
 *  一次调用里已经读到了写入前 / 后的完整配置，直接拿去存快照，
 *  不再额外读一遍，省掉两次往返。 */
async function pushViaApi({ method, params, scene, target, note, source }) {
  let written;
  try {
    written = await call(method, params);
  } catch (error) {
    return { ok: false, error: error.message };
  }
  if (!written || written.ok === false) {
    return { ok: false, error: (written && written.error) || '写入失败', written };
  }

  let beforeVersion = null;
  let afterVersion = null;
  let warning = written.warning || '';
  const addWarning = (text) => {
    warning = `${warning ? `${warning}；` : ''}${text}`;
  };
  const date = new Date();

  if (written.before) {
    try {
      const saved = await saveSceneSnapshot(written.before, {
        kind: 'pull',
        note: `写入前快照${note ? ` · ${note}` : ''}`,
        date,
      });
      beforeVersion = saved.path;
    } catch (error) {
      addWarning(`写入前快照保存失败：${error.message}`);
    }
  } else {
    addWarning('没有拿到写入前内容，未存写入前快照。');
  }

  if (written.after) {
    try {
      const saved = await saveSceneSnapshot(written.after, {
        kind: 'push',
        note: note || source || '接口写入',
        date: new Date(),
      });
      afterVersion = saved.path;
    } catch (error) {
      addWarning(`写入后快照保存失败：${error.message}`);
    }
  } else if (!written.warning) {
    addWarning('写入后回读失败，没有存快照。');
  }

  return {
    ok: true,
    scene,
    target,
    written: true,
    verified: written.verified !== false,
    robotId: written.robotId,
    rowVersion: written.rowVersion,
    rowVersionAfter: written.rowVersionAfter,
    results: written.fields,
    version: afterVersion || undefined,
    beforeVersion: beforeVersion || undefined,
    source: source || undefined,
    warning: warning || undefined,
    note: '已通过页面接口写入服务器，不需要在页面上点保存。',
  };
}

const pushScene = (scene, entries, note, source) =>
  pushViaApi({ method: 'write_scene', params: { scene, fields: entries }, scene, target: 'scene', note, source });

const pushGlobal = (entries, note, source) =>
  pushViaApi({ method: 'write_global', params: { fields: entries }, scene: '全局配置', target: 'global', note, source });

/** 当前页面走接口写入后的统一提示：页面表单不会自动更新，由调用方刷新页面。 */
function markCurrentPage(result, args) {
  if (!result.ok) return result;
  result.note = '已通过页面接口写入服务器（全局配置和列表类字段不写页面表单），不需要在页面上点保存。';
  result.currentPage = true;
  if (args.save === false) {
    result.warning = `${result.warning ? `${result.warning}；` : ''}save: false 对全局配置和列表类字段无效：它们直接写服务器。`;
  }
  return result;
}

/**
 * 写完后刷新配置页，让使用者直接看到刚写的内容。
 * 刷新由扩展后台在结果送出之后发起；refresh: false 时不刷新，只提示手动刷新。
 * restore 是刷新后要重新选中的卡片：{ target: 'scene' | 'global', sceneName }。
 */
async function refreshPage(args, restore) {
  if (args && args.refresh === false) {
    return { refreshed: false, text: '没有自动刷新（refresh: false）：请手动刷新页面后再继续编辑。' };
  }
  try {
    const result = await call('reload_page', restore || {});
    if (result && result.ok) return { refreshed: true, text: '页面已自动刷新。' };
    return { refreshed: false, text: `自动刷新没有成功（${(result && result.error) || '页面没有响应'}），请手动刷新页面。` };
  } catch (error) {
    return { refreshed: false, text: `自动刷新没有成功（${error.message}），请手动刷新页面。` };
  }
}

/** 写入成功后刷新页面，并把结果写进返回里。 */
async function withRefresh(result, args, restore) {
  if (!result || !result.ok) return result;
  const refresh = await refreshPage(args, restore);
  result.refreshed = refresh.refreshed;
  const back = restore && restore.target === 'scene' && restore.sceneName ? `页面刷新后固定停在「全局配置」，要查看「${restore.sceneName}」请在左侧点一下。` : '';
  result.note = `${result.note ? `${result.note} ` : ''}${refresh.text}${back}`;
  return result;
}

/** 当前页面停在哪个卡片上（场景名或「全局配置」）；读不到就返回空，刷新后不重新选中。 */
async function currentTarget() {
  try {
    const page = await call('status', { light: true });
    if (!page || page.ok === false) return null;
    return page.target === 'global' ? { target: 'global', sceneName: '' } : { target: 'scene', sceneName: page.sceneName || '' };
  } catch (error) {
    return null;
  }
}

async function pushInternal(args) {
  const targetScene = typeof args.scene === 'string' ? args.scene.trim() : '';
  const target = typeof args.target === 'string' ? args.target.trim() : '';
  if (target && target !== 'global' && target !== 'scene') {
    return { ok: false, error: `不认识的 target「${target}」（只能传 "global" 或 "scene"）。` };
  }
  let wantGlobal = target === 'global';
  let entries = null;
  let note = typeof args.note === 'string' ? args.note.trim() : '';
  let source = null;
  let page = null;

  if (typeof args.file === 'string' && args.file.trim()) {
    const absolute = path.resolve(args.file.trim());
    let raw;
    try {
      raw = fs.readFileSync(absolute, 'utf8');
    } catch (error) {
      return { ok: false, error: `读不到文件：${absolute}` };
    }
    const parsed = parseDoc(raw, KNOWN_LABELS);

    try {
      page = await call('status', { light: true });
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (!page || page.ok === false) return { ok: false, error: (page && page.error) || '页面没有响应' };
    if (parsed.meta.robot && String(parsed.meta.robot) !== String(page.robotId)) {
      return { ok: false, error: `文件属于机器人 ${parsed.meta.robot}，当前页面是 ${page.robotId}。` };
    }
    // 全局配置的快照：场景名固定是「全局配置」，没有 sceneId
    const globalFile = parsed.meta.scene === '全局配置' && !parsed.meta.sceneId;
    if (globalFile) {
      if (targetScene) {
        return { ok: false, error: `文件是全局配置的快照，不能按场景「${targetScene}」写；去掉 scene，或传 target: "global"。` };
      }
      wantGlobal = true;
    } else if (wantGlobal && parsed.meta.sceneId) {
      return { ok: false, error: `文件是场景「${parsed.meta.scene}」的快照，不能写全局配置。` };
    }
    if (!wantGlobal) {
      if (targetScene) {
        if (parsed.meta.scene && parsed.meta.scene !== targetScene) {
          return { ok: false, error: `文件属于场景「${parsed.meta.scene}」，要写的是「${targetScene}」。` };
        }
      } else {
        if (!page.sceneName) return { ok: false, error: page.warning || '无法确定当前场景' };
        if (parsed.meta.scene && parsed.meta.scene !== page.sceneName) {
          return { ok: false, error: `文件属于场景「${parsed.meta.scene}」，当前打开的是「${page.sceneName}」。` };
        }
      }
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
  const resolveForTarget = targetScene ? resolveSceneApi : wantGlobal ? resolveGlobalApi : resolveField;
  const unknown = entries.filter((entry) => !resolveForTarget(entry.key)).map((entry) => entry.key);
  if (unknown.length) {
    return { ok: false, error: `不认识的字段：${unknown.join('、')}` };
  }

  if (targetScene) return withRefresh(await pushScene(targetScene, entries, note, source), args, { target: 'scene', sceneName: targetScene });
  if (wantGlobal) return withRefresh(await pushGlobal(entries, note, source), args, { target: 'global', sceneName: '' });

  // 当前页面：全局配置一律走接口——页面表单里的输入框不一定渲染（空列表字段只有「添加」按钮），
  // 页面自己的保存也会被接口拦；场景只有带列表类字段时才整批改走接口。
  if (!page) {
    try {
      page = await call('status', { light: true });
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (!page || page.ok === false) return { ok: false, error: (page && page.error) || '页面没有响应' };
  }
  if (page.target === 'global') {
    return withRefresh(markCurrentPage(await pushGlobal(entries, note, source), args), args, { target: 'global', sceneName: '' });
  }

  // 不在页面表单表里的字段（完成条件、场景红线、转人工条件、配置模式、场景启用、转人工方式、采集变量）只能走接口。
  const hasApi = entries.some((entry) => {
    const field = resolveField(entry.key);
    return !field || !SCENE_FIELDS.some((item) => item.id === field.id);
  });
  if (hasApi) {
    if (!page.sceneName) return { ok: false, error: page.warning || '无法确定当前场景' };
    return withRefresh(markCurrentPage(await pushScene(page.sceneName, entries, note, source), args), args, {
      target: 'scene',
      sceneName: page.sceneName,
    });
  }

  const written = await call('write_fields', { fields: entries });
  if (!written || written.ok === false) {
    return { ok: false, error: (written && written.error) || '写入失败', results: written && written.results };
  }

  let saved = false;
  let saveError = '';
  if (args.save !== false) {
    try {
      const saveResult = await call('save_page');
      if (saveResult && saveResult.ok) saved = true;
      else saveError = (saveResult && saveResult.error) || '自动保存失败';
    } catch (error) {
      saveError = error.message;
    }
  }

  let version = null;
  let warning = '';
  let summary = null;
  try {
    const { page, error } = await readPage();
    if (error) {
      warning = `已写入页面，但回读失败，没有存版本：${error}`;
    } else {
      const snapshot = await saveVersion(page, { kind: 'push', note: note || source || '', date: new Date() });
      version = snapshot.path;
      summary = summarize(page.fields);
    }
  } catch (error) {
    warning = `已写入页面，但存版本失败：${error.message}`;
  }
  if (saveError) {
    warning = `${warning ? `${warning}；` : ''}已写入页面，但自动保存失败：${saveError}，请在页面上手动保存。`;
  }

  const result = {
    ok: true,
    results: written.results,
    target: written.target,
    saved,
    version,
    fields: summary || undefined,
    source: source || undefined,
    warning: warning || undefined,
    note: saved ? '已写入页面并自动保存。' : '页面上的内容已经更新；还需要你在页面上点「保存」才会生效。',
  };
  // save: false 时只改了表单、没有保存；自动保存失败时页面上的改动还没落库。两种情况刷新都会把改动丢掉，所以不刷新。
  if (args.save === false || saveError) return result;
  return withRefresh(result, args, page.target === 'global' ? { target: 'global', sceneName: '' } : { target: 'scene', sceneName: page.sceneName });
}

/** 本地模式下写入照常进行，只是结果里标明这次是以本地快照为准。 */
async function toolPush(args) {
  const result = await pushInternal(args);
  if (result && result.ok && readMode() === 'local') {
    result.readMode = 'local';
    result.note = `${result.note ? `${result.note} ` : ''}（本地模式：这次写入以本地快照为准，文件里出现的字段会覆盖服务器上的值。）`;
  }
  return result;
}

const NOT_CONNECTED = Object.freeze({
  error: '扩展没有连上本地 MCP 服务器。',
  hint: '确认扩展已加载；打开 b.163.com/deepvox/agentbot 页面后会自动重连。',
});

/** 新建场景：只有名称的空场景，写完回读场景列表确认。 */
async function toolCreateScene(args) {
  const name = typeof args.scene === 'string' ? args.scene.trim() : '';
  if (!name) return { ok: false, error: '要指定场景名称（scene）。' };
  if (!bridge.status().connected) return { ok: false, ...NOT_CONNECTED };

  let created;
  try {
    created = await call('create_scene', { scene: name });
  } catch (error) {
    return { ok: false, error: error.message };
  }
  if (!created || created.ok === false) return { ok: false, error: (created && created.error) || '新建失败' };
  const refresh = await refreshPage(args, { target: 'scene', sceneName: name });
  return {
    ok: true,
    created: true,
    verified: created.verified !== false,
    robotId: created.robotId,
    scene: created.sceneName,
    sceneId: created.sceneId,
    refreshed: refresh.refreshed,
    warning: created.warning || undefined,
    note: `已新建场景（只有名称，其余字段是空的）。${refresh.text}页面刷新后固定停在「全局配置」，新场景要在左侧点一下才能看到。`,
  };
}

/** 删除场景：先存一版本地快照，再调接口删除，回读场景列表确认。 */
async function toolDeleteScene(args) {
  const name = typeof args.scene === 'string' ? args.scene.trim() : '';
  if (!name) return { ok: false, error: '要指定场景名称（scene）。' };
  if (args.confirm !== true) {
    return { ok: false, error: `删除场景「${name}」不可撤销（只能从版本历史整体恢复）。确认删除请传 confirm: true。` };
  }
  if (!bridge.status().connected) return { ok: false, ...NOT_CONNECTED };

  let scene;
  try {
    scene = await call('read_scene', { scene: name });
  } catch (error) {
    return { ok: false, error: error.message };
  }
  if (!scene || scene.ok === false) return { ok: false, error: (scene && scene.error) || '读取场景失败' };

  let backup = null;
  let warning = '';
  try {
    const saved = await saveSceneSnapshot(scene, { kind: 'pull', note: '删除前备份', date: new Date() });
    backup = saved.path;
  } catch (error) {
    warning = `删除前备份保存失败：${error.message}`;
  }

  let deleted;
  // 页面正停在这个场景上时，刷新后改停到「全局配置」；否则保持原来那张卡片。
  const before = await currentTarget();
  try {
    deleted = await call('delete_scene', { scene: name });
  } catch (error) {
    return { ok: false, error: error.message, backup: backup || undefined };
  }
  if (!deleted || deleted.ok === false) {
    return { ok: false, error: (deleted && deleted.error) || '删除失败', backup: backup || undefined };
  }
  if (deleted.warning) warning = `${warning ? `${warning}；` : ''}${deleted.warning}`;
  const restore = before && before.sceneName === name ? { target: 'global', sceneName: '' } : before;
  const refresh = await refreshPage(args, restore);
  return {
    ok: true,
    deleted: true,
    verified: deleted.verified !== false,
    robotId: deleted.robotId,
    scene: name,
    sceneId: deleted.sceneId,
    backup: backup || undefined,
    refreshed: refresh.refreshed,
    warning: warning || undefined,
    note: `场景已删除。${refresh.text}`,
  };
}

// 版本文件里变量快照的小节名（和场景 / 全局字段不重名）。
const VARIABLE_LABELS = new Set(['code', '变量名称', '描述', '变量类型', '映射参数', '关联实体', '关联实体 id']);

/** 变量快照：编辑 / 删除前存一版到 .huru/<机器人id>/变量/。 */
function saveVariableSnapshot(variable, { note, date }) {
  const dir = versionDir(HOME, variable.robotId || '未知机器人', '变量');
  const doc = buildDoc({
    robot: variable.robotId || '',
    scene: '变量',
    sceneId: null,
    time: isoLocal(date),
    kind: 'pull',
    note,
    fields: [
      { label: 'code', text: variable.code },
      { label: '变量名称', text: variable.name },
      { label: '描述', text: variable.description },
      { label: '变量类型', text: variable.varTypeLabel || String(variable.varType === null ? '' : variable.varType) },
      { label: '映射参数', text: variable.mapFieldName },
      { label: '关联实体', text: variable.relatedEntitySwitch ? '开' : '关' },
      { label: '关联实体 id', text: variable.entityId === null || variable.entityId === undefined ? '' : String(variable.entityId) },
    ],
    labels: VARIABLE_LABELS,
  });
  return { path: writeVersion(dir, date, doc) };
}

/**
 * 变量管理：list / create / update / delete。
 * 变量是账号级的（知识管理 → 变量），所有机器人共用；删除会影响引用它的场景，所以必须 confirm。
 */
async function toolVariable(args) {
  const action = String(args.action || '').trim();
  if (action !== 'list' && action !== 'create' && action !== 'update' && action !== 'delete') {
    return { ok: false, error: 'action 只能是 list、create、update 或 delete。' };
  }
  if (!bridge.status().connected) return { ok: false, ...NOT_CONNECTED };
  if (action === 'delete' && args.confirm !== true) {
    return { ok: false, error: '删除变量不可撤销，而且会影响所有引用它的机器人。确认删除请传 confirm: true。' };
  }

  let result;
  try {
    result = await call('huru_variable', { ...args, action });
  } catch (error) {
    return { ok: false, error: error.message };
  }
  if (!result || result.ok === false) {
    return { ok: false, error: (result && result.error) || '变量操作失败', problems: (result && result.problems) || undefined };
  }
  if (action === 'list') return { ok: true, total: result.total, variables: result.variables };

  let backup = null;
  let warning = result.warning || '';
  if (result.before) {
    try {
      const saved = saveVariableSnapshot(
        { ...result.before, robotId: result.robotId },
        { note: action === 'delete' ? '删除前备份' : '编辑前备份', date: new Date() },
      );
      backup = saved.path;
    } catch (error) {
      warning = `${warning ? `${warning}；` : ''}变量快照保存失败：${error.message}`;
    }
  }
  const refresh = await refreshPage(args, await currentTarget());
  const done = { create: '已新建变量', update: '已更新变量', delete: '已删除变量' }[action];
  return {
    ok: true,
    action,
    variable: result.variable,
    before: result.before,
    verified: result.verified !== false,
    backup: backup || undefined,
    refreshed: refresh.refreshed,
    warning: warning || undefined,
    note: `${done}。变量是账号级的，所有机器人都能看到。${refresh.text}`,
  };
}

/**
 * 发布机器人：走 robot/release。发布影响线上通话，所以不传 confirm 只做检查和预演，不真正发布。
 * 发布前检查由扩展在页面里做（和页面点「发布」时的检查同源）。
 * 版本名 / 更新内容没填时由扩展补默认值（「12月12日 22:35 发布」/「通过 huru 发布（…），未填写更新说明」），
 * 返回里的 usedDefaults 标明哪一项用的是默认值。
 */
async function toolPublish(args) {
  const versionName = typeof args.versionName === 'string' ? args.versionName.trim() : '';
  const updateNote = typeof args.updateNote === 'string' ? args.updateNote.trim() : '';
  if ([...versionName].length > 20) return { ok: false, error: '版本名最多 20 个字。' };
  if ([...updateNote].length > 100) return { ok: false, error: '更新内容最多 100 个字。' };
  if (!bridge.status().connected) return { ok: false, ...NOT_CONNECTED };

  let result;
  try {
    result = await call('publish', { ...args, versionName, updateNote }, { timeoutMs: 180000 });
  } catch (error) {
    return { ok: false, error: error.message };
  }
  if (!result || result.ok === false) {
    return {
      ok: false,
      error: (result && result.error) || '发布失败',
      problems: (result && result.problems) || undefined,
      statusText: result && result.statusText,
    };
  }
  const problems = Array.isArray(result.problems) ? result.problems : [];
  if (result.published !== true) {
    return {
      ok: true,
      published: false,
      statusText: result.statusText,
      draftRevision: result.draftRevision,
      problems,
      note: problems.length ? '发布前检查有未通过项，未发布。' : '检查通过，还没有发布（传 confirm: true 才真正发布）。',
    };
  }
  const refresh = await refreshPage(args, await currentTarget());
  return {
    ok: true,
    published: true,
    versionName: result.versionName,
    updateNote: result.updateNote,
    usedDefaults: result.usedDefaults,
    before: { statusText: result.statusText, draftRevision: result.draftRevision },
    after: result.after || null,
    refreshed: refresh.refreshed,
    note: `${result.note || '已发布。'}${refresh.text}`,
  };
}

/**
 * 文本测试：probe / clean / run_case。
 * run_case 可能跑多轮，按轮数估算桥接超时，避免 25 秒默认值把长用例截断。
 */
async function toolTest(args) {
  const action = String(args.action || '').trim();
  if (action !== 'probe' && action !== 'clean' && action !== 'run_case') {
    return { ok: false, error: 'action 只能是 probe、clean 或 run_case。' };
  }
  const turns = Array.isArray(args.turns) ? args.turns : [];
  const perTurn = Number(args.timeoutMs) || 30000;
  const estimated = action === 'run_case' ? Math.max(60000, turns.length * perTurn + 60000) : 30000;
  const totalTimeoutMs = Math.max(30000, Math.min(Number(args.totalTimeoutMs) || estimated, 10 * 60 * 1000));
  return call('huru_test', { ...args, action, totalTimeoutMs }, { timeoutMs: totalTimeoutMs + 90000 });
}

/**
 * 达芬奇模型链路日志：list / detail / whoami。
 * 请求由扩展从机器人配置页发出（带 gate.netease.com 的登录 Cookie），这里只做转发。
 */
async function toolDavinci(args) {
  const action = String(args.action || '').trim();
  if (action !== 'list' && action !== 'detail' && action !== 'whoami') {
    return { ok: false, error: 'action 只能是 list、detail 或 whoami。' };
  }
  return call('davinci_logs', { ...args, action }, { timeoutMs: 30000 });
}

const VOICE_ACTIONS = ['asr_get', 'asr_save', 'replace_list', 'replace_create', 'replace_update', 'replace_status', 'replace_delete'];

/** 语音识别设置：替换词增删改查、ASR 模型和热词。校验和拼 payload 都在扩展里，这里只转发。 */
async function toolVoice(args) {
  const action = String(args.action || '').trim();
  if (!VOICE_ACTIONS.includes(action)) return { ok: false, error: `action 只能是 ${VOICE_ACTIONS.join('、')}。` };
  if (action === 'replace_delete' && args.confirm !== true) {
    return { ok: false, error: '删除替换词不可撤销。确认删除请传 confirm: true。' };
  }
  try {
    return await call('voice', { ...args, action });
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

const FAQ_ACTIONS = ['category_list', 'category_create', 'category_update', 'category_delete', 'list', 'get', 'create', 'update', 'delete', 'set_status'];

/** 问答知识库（知识管理 → 问答）：FAQ 分组和 FAQ 的增删改查。校验和拼 payload 都在扩展里，这里只转发和查确认。 */
async function toolFaq(args) {
  const action = String(args.action || '').trim();
  if (!FAQ_ACTIONS.includes(action)) return { ok: false, error: `action 只能是 ${FAQ_ACTIONS.join('、')}。` };
  if ((action === 'delete' || action === 'category_delete') && args.confirm !== true) {
    const what = action === 'delete' ? '删除 FAQ 不可撤销。' : '删除 FAQ 分组不可撤销（分组下还有 FAQ 时会被接口拒绝）。';
    return { ok: false, error: `${what}确认删除请传 confirm: true。` };
  }
  try {
    return await call('faq', { ...args, action });
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

// 同时开着多个机器人或多个 Chrome 账号时，用它指定目标。
const ROBOT_PROPERTY = Object.freeze({
  type: 'string',
  description: '机器人 id。同时开着多个机器人或多个 Chrome 账号时用它指定目标；不传则用当前页面的那个。',
});

const TOOLS = [
  {
    name: 'huru_status',
    description:
      '查看呼入机器人助手是否连上页面：当前机器人、当前场景、全部场景列表，以及 14 个文本字段的字数和上限。只读。',
    inputSchema: { type: 'object', properties: { robot: ROBOT_PROPERTY }, additionalProperties: false },
  },
  {
    name: 'huru_scan',
    description:
      '列出当前页面所有带 id 的可填控件（输入框、文本域、富文本编辑器），返回标签、类型、字数上限、是否可见、当前字数。用来发现 14 个场景字段以外的字段，比如「全局配置」里的角色名称、开场白话术。只读。',
    inputSchema: { type: 'object', properties: { robot: ROBOT_PROPERTY }, additionalProperties: false },
  },
  {
    name: 'huru_pull',
    description:
      '读取场景配置，存成一版 Markdown 快照，返回文件路径。日常用法：先 pull 拿到文件，再用编辑工具改这个文件。传 fields 只把指定的字段写进快照（省 Token，推送时也只写这些字段）；不传则拉全部。读取来源由读取开关决定（看 huru_status 的 readMode）：live 读页面 / 接口上的最新配置；local 只返回本地最新快照，不读页面，用 huru_mode 切换。',
    inputSchema: {
      type: 'object',
      properties: {
        scene: {
          type: 'string',
          description: '不打开这个场景也能读：传场景名，走页面接口读它的完整配置（只读，不切换页面）。不传则读当前页面。',
        },
        target: {
          type: 'string',
          enum: ['global'],
          description: '传 "global" 读全局配置（走页面接口，不用切到「全局配置」卡片）：22 个文本字段 + 全局红线 + 意图调教 + 3 个数字字段 + 2 个选择型字段（兜底动作、沉默超限动作）。',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          description: '只拉这些字段（中文名或 id），快照里只写它们。不传则拉全部字段。',
        },
        robot: {
          type: 'string',
          description: '机器人 id。同时开着多个机器人或多个 Chrome 账号时，用它指定要读的机器人；本地模式下多个机器人都存了同名场景时也用它。',
        },
        note: { type: 'string', description: '这一版的说明，写进版本文件' },
        includeText: { type: 'boolean', description: '为 true 时把完整内容也放进返回结果（默认只返回路径和字数）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'huru_push',
    description:
      '把内容写进场景。默认写扩展当前打开的场景：先写页面表单，写完自动点页面自己的「保存」按钮（传 save:false 可只改表单不保存）。传 scene 则跨场景写入：不切换页面，走页面接口把指定字段写进服务器（带 rowVersion 防并发，写完回读核对，前后各存一版快照）；传 target:"global" 写全局配置。全局配置一律走接口（当前页面停在「全局配置」时也是）；标签 / 列表类字段（完成条件、场景红线、转人工条件、全局红线、意图调教）只走接口：跨场景直接写服务器，写当前页面时整批改走接口。写完后自动刷新配置页（传 refresh: false 不刷新）；页面刷新后固定停在「全局配置」，改的是场景时要手动点回该场景。读取开关是 local 时仍然写服务器，以本地内容为准。推荐传 file：版本文件的路径，工具直接读文件；也可以传 fields（字段中文名 → 文本）。写入前会校验每个字段的上限、条数和 {{变量名}}；全部通过才写。',
    inputSchema: {
      type: 'object',
      properties: {
        scene: {
          type: 'string',
          description: '场景名。传了就跨场景直接写服务器（不用打开该场景，也不用点保存）；不传则写当前打开的场景表单。',
        },
        target: {
          type: 'string',
          enum: ['global', 'scene'],
          description: '传 "global" 写全局配置（走页面接口，不用切到「全局配置」卡片）；"scene" 等同于不传。',
        },
        save: {
          type: 'boolean',
          description: '写当前页面时是否自动点「保存」，默认 true；传 false 只改表单（此时不刷新页面）。走接口的写入忽略此项（本来就直接写服务器）。',
        },
        refresh: {
          type: 'boolean',
          description: '写完后是否自动刷新配置页，默认 true；传 false 不刷新，返回里会提示手动刷新。',
        },
        file: {
          type: 'string',
          description: '版本文件路径。传了 scene 时文件里的 scene 必须和它一致；只写文件里出现的字段。',
        },
        fields: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: '字段中文名 → 文本。不传 file 时使用。',
        },
        note: { type: 'string', description: '这一版的说明，写进版本文件' },
        robot: ROBOT_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'huru_create_scene',
    description:
      '在当前机器人下新建一个只有名称的空场景（走页面接口，写完回读场景列表确认）。名称必填、最多 20 个字符、不能和现有场景重名。新建后其余字段是空的。写完自动刷新配置页（传 refresh: false 不刷新）；页面刷新后固定停在「全局配置」。',
    inputSchema: {
      type: 'object',
      properties: {
        scene: { type: 'string', description: '新场景的名称' },
        refresh: { type: 'boolean', description: '写完后是否自动刷新配置页，默认 true' },
        robot: ROBOT_PROPERTY,
      },
      required: ['scene'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_delete_scene',
    description:
      '删除一个场景及其全部配置（走页面接口，写完回读场景列表确认）。不可撤销，只能从版本历史整体恢复。只在用户明确要求删除这个场景时调用，并传 confirm: true。删除前会自动把该场景的完整配置存一版本地快照。写完自动刷新配置页（传 refresh: false 不刷新）。',
    inputSchema: {
      type: 'object',
      properties: {
        scene: { type: 'string', description: '要删除的场景名' },
        confirm: { type: 'boolean', description: '确认删除，传 true' },
        refresh: { type: 'boolean', description: '写完后是否自动刷新配置页，默认 true' },
        robot: ROBOT_PROPERTY,
      },
      required: ['scene', 'confirm'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_mode',
    description:
      '查看或切换读取来源。live：huru_pull 读页面 / 接口上的最新配置；local：huru_pull 只返回本地最新快照，不读页面，huru_push 仍然写服务器、以本地内容为准。传 read 切换，不传只查看当前模式。',
    inputSchema: {
      type: 'object',
      properties: {
        read: { type: 'string', enum: ['live', 'local'], description: '要切到的模式；不传则只返回当前模式' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'huru_test',
    description:
      '呼入机器人文本测试接口：probe 检查页面/登录态；clean 清理进行中的测试会话；run_case 跑一个用例的指定轮次（内部 clean → startCall → 逐轮 userSpeak 并等待正式回复 → userHangup）。只调用测试接口，不改机器人配置。run_case 的 turns 按顺序发送，每一轮等机器人正式回复完整后才发下一轮。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['probe', 'clean', 'run_case'], description: '要执行的动作' },
        robot: ROBOT_PROPERTY,
        robotId: { type: 'string', description: '机器人 id；不传则用当前配置页 URL 里的 id' },
        turns: {
          type: 'array',
          description: 'run_case 要发送的用户输入，按顺序；每项 { turnId, userInput }',
          items: {
            type: 'object',
            properties: {
              turnId: { type: 'string' },
              userInput: { type: 'string' },
            },
            required: ['userInput'],
            additionalProperties: false,
          },
        },
        presetVariable: {
          type: 'array',
          description: '开始测试时传入的预设变量，默认空数组',
          items: { type: 'object' },
        },
        timeoutMs: { type: 'number', description: '每轮等待正式回复的超时，默认 30000' },
        pollIntervalMs: { type: 'number', description: '轮询间隔，默认 1000' },
        quietPolls: { type: 'number', description: '连续多少次轮询无变化视为回复完成，默认 3' },
        readyDelayMs: { type: 'number', description: 'startCall 后、发第一轮前的等待，默认 500' },
        readyTimeoutMs: { type: 'number', description: '等待开场白的最长时间，默认 3000' },
        totalTimeoutMs: { type: 'number', description: '整个 run_case 的超时，默认按轮数估算' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_davinci',
    description:
      '达芬奇模型链路日志（gate.netease.com）：list 按会话（测试编号）或时间窗查模型调用列表，detail 按 dbId 查单条的输入输出，whoami 检查登录态。只读，不改任何配置；需要 Chrome 里已登录达芬奇。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'detail', 'whoami'], description: '要执行的动作' },
        sessionId: { type: 'string', description: '会话 ID，等于平台「测试记录」的测试编号（recordId）' },
        messageId: { type: 'string', description: '消息 ID，可选' },
        robot: ROBOT_PROPERTY,
        robotToken: { type: 'string', description: '机器人 id，可选' },
        agentId: { type: 'string', description: '智能体 id，可选' },
        appKey: { type: 'string', description: '调用方；文本测试和真实来电都是 incall_real_deepvox' },
        startTime: { type: 'number', description: '开始时间，毫秒时间戳；list 必填' },
        endTime: { type: 'number', description: '结束时间，毫秒时间戳；list 必填' },
        page: { type: 'number', description: '页码，默认 1' },
        pageSize: { type: 'number', description: '每页条数，默认 50' },
        dbId: { type: 'string', description: '日志条目的 dbId；detail 必填' },
        createTime: { type: 'number', description: '日志条目的 createTime（毫秒）；detail 必填' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_publish',
    description:
      '发布机器人（接口 robot/release，写操作，影响线上通话）。不传 confirm: true 只做发布前检查和预演：返回机器人状态、草稿版本号，以及全局和每个场景的未通过项（必填账、转接对象、转人工条件等，和页面点「发布」时的检查同源）。传 confirm: true 且检查通过才真正发布，版本名最多 20 字、更新内容最多 100 字，都选填：没填时自动用「12月12日 22:35 发布」和「通过 huru 发布（12月12日 22:35），未填写更新说明」，返回里的 usedDefaults 标明哪一项用了默认值。草稿在别处改过会返回 70002，需要重新读取再发布。发布后回读机器人状态和版本历史。',
    inputSchema: {
      type: 'object',
      properties: {
        versionName: { type: 'string', description: '版本名，选填，最多 20 个字；不填用「M月D日 HH:mm 发布」' },
        updateNote: { type: 'string', description: '更新内容（描述），选填，最多 100 个字；不填用「通过 huru 发布（M月D日 HH:mm），未填写更新说明」' },
        confirm: { type: 'boolean', description: '确认发布，传 true 才真正发布；不传只检查' },
        refresh: { type: 'boolean', description: '发布成功后是否自动刷新配置页，默认 true' },
        robot: ROBOT_PROPERTY,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'huru_variable',
    description:
      '管理账号级变量（知识管理 → 变量，接口 /api/deepvox/console/variable/*）：list 列出全部变量；create 新建；update 编辑（按 id 或 code 定位，只改传了的字段，code 不能改）；delete 删除（必须传 confirm: true）。变量是账号级的，所有机器人共用，删除会影响引用它的场景。写完自动刷新配置页（refresh: false 不刷新）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'update', 'delete'], description: '要执行的操作' },
        robot: ROBOT_PROPERTY,
        id: { type: 'number', description: '变量 id（update / delete 用；和 code 二选一，重名时用 id）' },
        code: { type: 'string', description: '变量 code（create 必填；update / delete 时用来定位变量）' },
        name: { type: 'string', description: '变量名称，必填，最多 20 字' },
        description: { type: 'string', description: '描述，最多 50 字' },
        varType: { type: 'string', description: '变量类型：字符（1）或 数值（2）' },
        mapFieldName: { type: 'string', description: '映射参数，最多 20 字，只能英文、数字、特殊符号' },
        relatedEntitySwitch: { type: 'boolean', description: '是否关联实体，默认关' },
        entityId: { type: 'number', description: '关联实体 id，打开关联实体后必填' },
        confirm: { type: 'boolean', description: '确认删除，传 true' },
        refresh: { type: 'boolean', description: '写完后是否自动刷新配置页，默认 true' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_voice',
    description:
      '语音识别设置（AgentBot「语音」页签）。asr_get：读 ASR 配置、模型列表、热词模板和已配的热词。asr_save：改 ASR 模型（asrModelId）或热词（customHotwords，整份替换：先 asr_get 再改）；热词只能在 3 号模型（高精度）下配置，页面规则是每词最多 15 个字符或 7 段英文、权重整数 1–5 或 50（超级热词，最多 50 个）；换模型会改变整个机器人的语音识别，影响线上通话。replace_list / replace_create / replace_update / replace_status / replace_delete：替换词（原始词、替换词各不超过 50 字且不能相同，matchMode 1 精确 / 2 模糊，上限 200 条；删除要 confirm: true）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: VOICE_ACTIONS, description: '要执行的操作' },
        robot: ROBOT_PROPERTY,
        id: { type: 'number', description: '替换词 id（replace_update / replace_status / replace_delete 用）' },
        originalWord: { type: 'string', description: '原始词：ASR 输出里要被替换的词' },
        replacementWord: { type: 'string', description: '替换词：替换后的正确文本' },
        matchMode: { type: 'number', enum: [1, 2], description: '匹配模式：1 精确，2 模糊（拼音同音）；不传按 1' },
        enableStatus: { type: 'number', enum: [0, 1], description: '启用状态：1 启用，0 停用（replace_status 用）' },
        confirm: { type: 'boolean', description: '确认删除替换词，传 true' },
        asrModelId: { type: 'number', description: 'ASR 模型 id（asr_save 用）；3 是支持热词的高精度模型' },
        customHotwords: {
          type: 'array',
          items: {
            type: 'object',
            properties: { text: { type: 'string' }, weight: { type: 'number' } },
            required: ['text'],
            additionalProperties: false,
          },
          description: '整份自定义热词，每项 { text, weight }（asr_save 用）；传了就是整份替换，weight 不传按 4',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'huru_faq',
    description:
      '问答知识库 / FAQ（知识管理 → 问答；账号级的，多账号时用 robot 选账号）。FAQ 分组（页面上叫「问答知识分类」）：category_list 看分组树；category_create 建分组（name 最多 20 字；一级分组不传 parentId，子分组传 parentId，最多 6 级）；category_update 改名（id + name）；category_delete 删分组（confirm: true；下面还有 FAQ 时接口会拒绝，提示里带原因）。FAQ：list 列出（categoryId / keyword / status 0 启用 1 停用 / page / pageSize）；get 看详情；create 新建（categoryId 必填；standardQa 标准问 ≤ 20 字；voiceText 回复话术 ≤ 300 字；corpus 相似问 / 关键词 keywords 至少填一个，corpus 每条 ≤ 200 字；actionType 回答后动作，默认 0 回到主流程，3 转接至客服 / 4 转接至客服组 / 7 转接至 IVR 要带 targetId）；update 改单条（只传要改的字段，其余沿用原值）；delete 删除（confirm: true）；set_status 启用 / 停用（status 0 启用、1 停用）。每次写入回读核对，返回里带 verified。要让机器人用上 FAQ，还要在场景配置里写「启用 FAQ 知识库」和「FAQ 库」（scenes 里用 huru_push 传 scene）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: FAQ_ACTIONS, description: '要执行的操作' },
        robot: ROBOT_PROPERTY,
        id: { type: 'number', description: 'FAQ 分组 id（category_update / category_delete）或 FAQ id（get / update / delete / set_status）' },
        name: { type: 'string', description: 'FAQ 分组名称，最多 20 字（category_create / category_update）' },
        parentId: { type: 'number', description: '父分组 id（category_create）；不传或 -1 建一级分组' },
        categoryId: { type: 'number', description: 'FAQ 所属分组 id（create 必填；list 按分组筛选；update 可用来换分组）' },
        standardQa: { type: 'string', description: '标准问，最多 20 字' },
        corpus: { type: 'array', items: { type: 'string' }, description: '问法语料 / 相似问，每条最多 200 字；和 keywords 至少填一个' },
        keywords: { type: 'array', items: { type: 'string' }, description: '关键词 / 正则；和 corpus 至少填一个' },
        voiceText: { type: 'string', description: '回复话术，最多 300 字；变量写成 ${变量id}' },
        attributeClassifyId: { type: 'number', enum: [1, 2, 3], description: '知识类型：1 常规知识（默认）、2 敏感词、3 寒暄词' },
        actionType: { type: ['number', 'string'], description: '回答后动作：0 回到主流程（默认）、1 挂机、3 转接至客服、4 转接至客服组、5 默认路由、6 等待用户回答、7 转接至 IVR；中文也认（回到主流程 / 挂机 / 转接至客服 / 转接至客服组 / 默认路由 / 等待用户回答 / 转接至IVR）' },
        targetId: { type: ['number', 'string'], description: '转接对象 id：actionType 为 3（客服）、4（客服组）、7（IVR）时必填' },
        allowInterrupt: { type: 'number', enum: [0, 1], description: '是否允许打断：1 允许，0 不允许；不限传 null 或不传' },
        interruptPercent: { type: 'number', description: '允许打断时的打断概率 0~100（allowInterrupt 为 1 时必填）' },
        extraConfig: { type: 'object', description: '扩展配置（规则话术、短信设置等），不传或 {}' },
        keyword: { type: 'string', description: '按标准问关键字搜索（list）' },
        status: { type: 'number', enum: [0, 1], description: '状态（list 筛选 / set_status）：0 启用、1 停用' },
        page: { type: 'number', description: '页码，默认 1（list）' },
        pageSize: { type: 'number', description: '每页条数，默认 20，最大 200（list）' },
        confirm: { type: 'boolean', description: '确认删除，传 true（delete / category_delete）' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
];

const rpc = createRpc({
  serverInfo: { name: 'huru-agent', version: '1.0.0' },
  tools: TOOLS,
  log,
  callTool(name, args) {
    const params = args || {};
    return robotScope.run(String(params.robot || '').trim(), () => {
      if (name === 'huru_status') return toolStatus(params);
      if (name === 'huru_scan') return toolScan();
      if (name === 'huru_pull') return toolPull(params);
      if (name === 'huru_push') return toolPush(params);
      if (name === 'huru_create_scene') return toolCreateScene(params);
      if (name === 'huru_delete_scene') return toolDeleteScene(params);
      if (name === 'huru_mode') return toolMode(params);
      if (name === 'huru_test') return toolTest(params);
      if (name === 'huru_davinci') return toolDavinci(params);
      if (name === 'huru_publish') return toolPublish(params);
      if (name === 'huru_variable') return toolVariable(params);
      if (name === 'huru_voice') return toolVoice(params);
      if (name === 'huru_faq') return toolFaq(params);
      throw new Error(`Unknown tool: ${name}`);
    });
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
