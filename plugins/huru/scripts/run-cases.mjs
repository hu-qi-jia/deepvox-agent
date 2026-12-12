#!/usr/bin/env node
// 批量执行一轮评测并写回 run.json（规则见 references/eval-run.md）。
//
// 用法：
//   node scripts/run-cases.mjs <run.json> --round <r> [--pass <p>] [--cases <id,id>] [--rerun] [--no-probe] [--rpc <url>] [--turn-timeout <ms>]
//   node scripts/run-cases.mjs chunks <run.json> [--pass <p>] [--round <r>] [--size <n>] [--out <目录>]
//   node scripts/run-cases.mjs apply <run.json> <评判结果.json> [--pass <p>] [--round <r>]
//
// 桥接地址：--rpc > 环境变量 HURU_RPC_URL > http://127.0.0.1:${HURU_BRIDGE_PORT || 47820}/rpc
//
// 跑一轮：每个还活着的用例新开一个会话，重放第 1..r 轮（一次 run_case），顺序执行。
// 脚本只跑和记，不判分：它做机械检查（场景路径、逐字护栏）并把结果作为参考写进记录，
// 当前轮有正式回复的用例一律标「待判」，由子代理判分。采集不到回复、重放不一致由脚本如实记录。
// 默认断点续跑：本轮已有记录的用例不再重跑；--rerun 才重跑并替换旧记录。
// apply：把子代理的评判结果写回对应轮次，并标记本遍淘汰的用例。
// chunks：把本轮「待判」的用例按场景切成 6~8 条一块，每块写一份 judge payload 文件。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ELIMINATED = ['失败', '待人工', '阻塞', '重放不稳定'];
const PENDING = '待判';
const FAILED_STATUSES = ['send_failed', 'poll_failed', 'timeout'];
const FINAL_STATUSES = ['通过', ...ELIMINATED, PENDING];

function isoLocal(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const absolute = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function str(value) {
  return value === undefined || value === null ? '' : String(value);
}

// ---------- 消息映射（只认正式回复） ----------

function isBotMessage(message) {
  return !!message && str(message.speaker).toLowerCase() === 'bot';
}

/** 正式回复 / 转人工才算本轮答案；沉默提醒、开场白、承接语不算（和扩展里的判定一致）。 */
export function isFormalBotMessage(message) {
  if (!isBotMessage(message)) return false;
  const type = str(message.type).toLowerCase();
  const sub = str(message.subContext);
  if (type === 'reminder' || type === 'greeting') return false;
  if (type.includes('ack') || sub.includes('类型：承接语')) return false;
  if (sub.includes('类型：正式回复') || sub.includes('类型：转人工') || sub.includes('类型：完成')) return true;
  return type === 'response_stream' || type === 'handoff' || type === 'response' || type === 'answer';
}

function isReminderOrGreeting(message) {
  const type = str(message.type).toLowerCase();
  return type === 'reminder' || type === 'greeting' || str(message.subContext).includes('类型：沉默提醒');
}

export function mapMessage(message) {
  const sub = str(message.subContext);
  const scene = str(message.name).trim() || (sub.match(/场景：([^|]*)/) || [])[1]?.trim() || '';
  const messageType = (sub.match(/类型：([^|]*)/) || [])[1]?.trim() || '';
  const diagnosis = isObject(message.diagnosis) ? message.diagnosis : {};
  const timing = isObject(diagnosis.thinkingTiming) ? diagnosis.thinkingTiming : {};
  const thinking = Number.isFinite(timing.totalMs) ? timing.totalMs : Number((sub.match(/思考耗时：(\d+)ms/) || [])[1]);
  const mapped = { speaker: isBotMessage(message) ? 'BOT' : 'USER', type: str(message.type), context: str(message.context), subContext: sub };
  if (scene) mapped.scene = scene;
  if (messageType) mapped.message_type = messageType;
  if (Number.isFinite(thinking)) mapped.thinking_ms = thinking;
  if (diagnosis.replyPartRole) mapped.reply_part_role = str(diagnosis.replyPartRole);
  return mapped;
}

function formalMessages(messages) {
  return asArray(messages).filter(isFormalBotMessage);
}

function hasFormalReply(messages) {
  return formalMessages(messages).length > 0;
}

/** 同一轮的 FIRST + CONTINUATION 按顺序拼接。 */
function formalText(messages) {
  return formalMessages(messages)
    .map((message) => str(message.context))
    .join('');
}

function turnScene(messages) {
  const first = formalMessages(messages)[0];
  return first ? str(first.scene) : '';
}

/** 有独立承接语气泡（或认不出来的非正式气泡）时，承接语要交给子代理看。 */
function hasAckBubble(messages) {
  return asArray(messages).some((message) => isBotMessage(message) && !isFormalBotMessage(message) && !isReminderOrGreeting(message));
}

function buildTurnRecord(datasetTurn, raw, result, index) {
  const messages = asArray(raw.messages).map(mapMessage);
  if (!messages.some((message) => message.speaker === 'USER')) {
    messages.unshift({ speaker: 'USER', type: 'user', context: str(datasetTurn.user_input), subContext: '类型：用户输入' });
  }
  const record = {
    turn_id: str(datasetTurn.turn_id),
    turn_no: Number(datasetTurn.turn_no) || index + 1,
    user_input: str(datasetTurn.user_input),
    call_id: str(result.callId),
    record_id: raw.recordId !== undefined && raw.recordId !== null ? raw.recordId : result.recordId ?? null,
    status: str(raw.status) || 'not_run',
    waited_ms: raw.waitedMs,
    reminder_only: raw.reminderOnly === true,
    ended: raw.ended === true,
    messages,
  };
  const scene = turnScene(messages);
  if (scene) record.scene = scene;
  if (raw.error) record.error = str(raw.error);
  return record;
}

// ---------- 采集结果检查 ----------

function prevTurn(prevRecord, turnId) {
  return asArray(prevRecord && prevRecord.turns).find((turn) => turn && turn.turn_id === turnId) || null;
}

/** 把 run_case 的返回映射成轮次记录，并找出第一个问题。 */
function evaluateResult(result, datasetCase, roundNo, prevRecord) {
  const rawTurns = asArray(result && result.turns);
  const turns = [];
  for (let index = 0; index < roundNo; index += 1) {
    const datasetTurn = datasetCase.turns[index];
    const raw = rawTurns.find((turn) => turn && turn.turnId === datasetTurn.turn_id) || rawTurns[index];
    if (!raw) return { turns, problem: { kind: 'incomplete', turn_no: index + 1, message: `返回里没有第 ${index + 1} 轮`, retryable: true } };
    turns.push(buildTurnRecord(datasetTurn, raw, result, index));
  }
  for (let index = 0; index < roundNo; index += 1) {
    const turn = turns[index];
    const no = index + 1;
    if (FAILED_STATUSES.includes(turn.status)) {
      return { turns, problem: { kind: 'failed', turn_no: no, message: `第 ${no} 轮采集失败（${turn.status}${turn.error ? `：${turn.error}` : ''}）`, retryable: true } };
    }
    if (!hasFormalReply(turn.messages)) {
      return { turns, problem: { kind: 'no_reply', turn_no: no, message: `第 ${no} 轮没有正式回复${turn.reminder_only ? '（只有沉默提醒）' : ''}`, retryable: true } };
    }
    if (turn.ended && no < roundNo) {
      const prev = prevTurn(prevRecord, turn.turn_id);
      if (prev && prev.ended === true) {
        return { turns, problem: { kind: 'not_run', turn_no: roundNo, message: `第 ${no} 轮会话结束（与上一轮一致），第 ${roundNo} 轮没有发出`, retryable: false } };
      }
      return { turns, problem: { kind: 'replay_ended', turn_no: no, message: `第 ${no} 轮重放时会话提前结束`, retryable: false } };
    }
    if (turn.status === 'not_run') {
      return { turns, problem: { kind: 'not_run', turn_no: no, message: `第 ${no} 轮没有发出（not_run）`, retryable: false } };
    }
  }
  return { turns, problem: null };
}

/** 重放一致性：只看第 1..r-1 轮，对照上一轮记录；文字不同不算。 */
function replayDivergence(turns, roundNo, prevRecord) {
  if (!prevRecord) return null;
  for (let index = 0; index < roundNo - 1; index += 1) {
    const turn = turns[index];
    const prev = prevTurn(prevRecord, turn.turn_id);
    if (!prev) continue;
    const no = index + 1;
    const before = str(prev.scene) || turnScene(prev.messages);
    const now = str(turn.scene);
    if (before && now && before !== now) {
      return { turn_id: turn.turn_id, expected: before, actual: now, reason: `第 ${no} 轮场景与上一轮记录不同` };
    }
    if (Boolean(prev.ended) !== Boolean(turn.ended)) {
      const endedText = (ended) => (ended ? '会话已结束' : '会话未结束');
      return { turn_id: turn.turn_id, expected: endedText(prev.ended), actual: endedText(turn.ended), reason: `第 ${no} 轮会话结束状态与上一轮记录不同` };
    }
  }
  return null;
}

// ---------- 机械检查（当前轮，只作参考，不出结论） ----------

/**
 * 逐字护栏和场景路径按规则核对，结果只作为子代理判分的参考。
 * 返回 { text, scene: { expected, actual, note }, issues: [{ type, literal, message }], setup_only }。
 */
export function mechanicalCheck(datasetCase, turnNo, turnRecord) {
  const datasetTurn = asArray(datasetCase.turns)[turnNo - 1] || {};
  const messages = asArray(turnRecord && turnRecord.messages);
  const text = formalText(messages);
  const issues = [];
  for (const literal of asArray(datasetTurn.forbidden_literal)) {
    if (literal && text.includes(str(literal))) issues.push({ type: 'forbidden_literal', literal: str(literal), message: `正式回复出现了禁止出现的字「${literal}」` });
  }
  for (const literal of asArray(datasetTurn.required_literal)) {
    if (literal && !text.includes(str(literal))) issues.push({ type: 'required_literal', literal: str(literal), message: `正式回复缺少必须出现的字「${literal}」` });
  }
  const scenePath = isObject(datasetCase.conversation) ? asArray(datasetCase.conversation.expected_scene_path) : [];
  const expectedScene = str(datasetTurn.expected_scene) || str(scenePath[turnNo - 1]);
  const actualScene = str(turnRecord && turnRecord.scene) || turnScene(messages);
  const scene = { expected: expectedScene || null, actual: actualScene || null, note: '' };
  if (expectedScene) {
    if (!actualScene) scene.note = '正式回复没有场景标签，无法核对场景';
    else if (actualScene !== expectedScene) scene.note = `实际场景「${actualScene}」与预期「${expectedScene}」不一致${datasetCase.scene_ambiguity === true ? '（场景归属未裁决）' : ''}`;
  }
  return { text, scene, issues, setup_only: datasetTurn.setup_only === true };
}

// ---------- 桥接调用 ----------

export function resolveRpcUrl(options = {}) {
  const raw = str(options.rpc || process.env.HURU_RPC_URL || `http://127.0.0.1:${process.env.HURU_BRIDGE_PORT || 47820}/rpc`).trim();
  if (/^https?:\/\//i.test(raw)) {
    const url = new URL(raw);
    if (!url.pathname || url.pathname === '/') url.pathname = '/rpc';
    return url.toString();
  }
  return `http://${raw}/rpc`;
}

function isAuthText(text) {
  return /HTTP 40[13]\b/i.test(text) || /unauthorized/i.test(text) || /登录态|未登录|请登录|重新登录/.test(text);
}

function isAuthResult(result) {
  if (!isObject(result)) return false;
  if (result.auth === 'unauthorized') return true;
  return [str(result.error), ...asArray(result.turns).map((turn) => str(turn && turn.error))].some(isAuthText);
}

/** 和 MCP 服务器同样的估算：按轮数算总超时，桥接超时再多留 90 秒。 */
function bridgeTimeoutMs(params) {
  const perTurn = Number(params.timeoutMs) || 30000;
  const estimated = Math.max(60000, asArray(params.turns).length * perTurn + 60000);
  return Math.max(30000, Math.min(estimated, 10 * 60 * 1000)) + 90000;
}

export function createRpcClient({ url, fetchImpl = globalThis.fetch }) {
  async function call(method, params) {
    const timeoutMs = method === 'huru_test' && params.action === 'run_case' ? bridgeTimeoutMs(params) : 30000;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params, timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return { ok: false, kind: 'unreachable', error: `连不上本地桥接 ${url}：${error && error.message ? error.message : String(error)}` };
    }
    if (!response.ok) return { ok: false, kind: 'unreachable', error: `本地桥接返回 HTTP ${response.status}` };
    let json;
    try {
      json = await response.json();
    } catch (error) {
      return { ok: false, kind: 'unreachable', error: '本地桥接返回的不是 JSON' };
    }
    if (!json || json.ok === false) return { ok: false, kind: 'bridge_error', error: str(json && json.error) || '本地桥接没有返回结果' };
    return { ok: true, result: json.result };
  }
  return { call };
}

// ---------- run.json 读写 ----------

function loadDataset(state) {
  const info = isObject(state.dataset) ? state.dataset : {};
  const file = [info.copied_to, info.path].find((candidate) => candidate && fs.existsSync(candidate));
  if (!file) throw new Error('run.json 里记的评测集不存在（dataset.copied_to / dataset.path）');
  return readJson(file);
}

function ensurePass(state, passNo, now) {
  state.passes = asArray(state.passes);
  let pass = state.passes.find((item) => Number(item.pass) === passNo);
  if (!pass) {
    pass = { pass: passNo, started_at: isoLocal(now()), rounds: [] };
    state.passes.push(pass);
    state.passes.sort((a, b) => Number(a.pass) - Number(b.pass));
  }
  pass.rounds = asArray(pass.rounds);
  return pass;
}

function findRound(state, passNo, roundNo) {
  const pass = asArray(state.passes).find((item) => Number(item.pass) === passNo);
  const round = pass ? asArray(pass.rounds).find((item) => Number(item.round) === roundNo) : null;
  return { pass: pass || null, round: round || null };
}

function ensureRound(pass, roundNo, now) {
  let round = pass.rounds.find((item) => Number(item.round) === roundNo);
  if (!round) {
    round = { round: roundNo, started_at: isoLocal(now()), cases: [] };
    pass.rounds.push(round);
    pass.rounds.sort((a, b) => Number(a.round) - Number(b.round));
  }
  round.cases = asArray(round.cases);
  return round;
}

function caseReason(record) {
  const turnReasons = asArray(record.turns)
    .map((turn) => str(turn && turn.judgement && turn.judgement.reason))
    .filter(Boolean);
  return (
    str(record.note) ||
    str(record.replay_divergence && record.replay_divergence.reason) ||
    str(record.judgement && record.judgement.reason) ||
    turnReasons[turnReasons.length - 1] ||
    ''
  );
}

/** 本遍淘汰清单：按轮次顺序，取每条用例第一次被淘汰的那一轮。 */
function syncEliminated(pass) {
  const found = new Map();
  const rounds = asArray(pass.rounds).slice().sort((a, b) => Number(a.round) - Number(b.round));
  for (const round of rounds) {
    for (const record of asArray(round.cases)) {
      if (!record || !ELIMINATED.includes(record.status) || found.has(record.case_id)) continue;
      found.set(record.case_id, { case_id: record.case_id, round: Number(round.round), status: record.status, reason: caseReason(record) });
    }
  }
  pass.eliminated = [...found.values()];
}

function addWarnings(state, messages) {
  state.warnings = asArray(state.warnings);
  for (const message of messages) {
    if (!state.warnings.includes(message)) state.warnings.push(message);
  }
}

function saveState(state, runFile, passNo, roundNo, now) {
  state.current = { pass: passNo, round: roundNo };
  state.updated_at = isoLocal(now());
  writeJsonAtomic(runFile, state);
}

function recordInRound(round, caseId) {
  return round ? asArray(round.cases).find((item) => item && item.case_id === caseId) || null : null;
}

function latestRecordBefore(pass, roundNo, caseId) {
  const rounds = asArray(pass && pass.rounds)
    .filter((item) => Number(item.round) < roundNo)
    .sort((a, b) => Number(b.round) - Number(a.round));
  for (const round of rounds) {
    const record = recordInRound(round, caseId);
    if (record) return { round: Number(round.round), record };
  }
  return null;
}

function isCollected(record) {
  return !!record && FINAL_STATUSES.includes(record.status);
}

function resolvePassNo(state, given) {
  if (given !== undefined && given !== null && given !== '') return Number(given);
  const passes = asArray(state.passes).map((item) => Number(item.pass)).filter(Number.isFinite);
  if (passes.length) return Math.max(...passes);
  return Number(state.current && state.current.pass) || 1;
}

function scopeCases(state, dataset, runFile, baselineFile) {
  const scope = isObject(state.options) && isObject(state.options.scope) ? state.options.scope : { mode: 'all' };
  const cases = asArray(dataset.cases);
  if (scope.mode === 'scenes') {
    const names = new Set(asArray(scope.scenes));
    return cases.filter((item) => names.has(item.scene));
  }
  if (scope.mode === 'failed') {
    const baseline = str(scope.baseline_run);
    const candidates = [baselineFile, path.join(path.dirname(runFile), '..', baseline, 'run.json'), path.join(path.dirname(runFile), baseline, 'run.json')].filter(Boolean);
    const file = candidates.find((candidate) => fs.existsSync(candidate));
    if (!file) throw new Error(`找不到基线运行「${baseline}」的 run.json；可以先用 --baseline 指定路径`);
    const failed = new Set();
    for (const pass of asArray(readJson(file).passes)) {
      for (const round of asArray(pass.rounds)) {
        for (const record of asArray(round.cases)) {
          if (record && ELIMINATED.includes(record.status)) failed.add(record.case_id);
        }
      }
    }
    return cases.filter((item) => failed.has(item.case_id));
  }
  return cases;
}

// ---------- 跑一条用例 ----------

function problemRecord(datasetCase, roundNo, evaluated, prevRecord, firstMessage, retried) {
  const problem = evaluated.problem;
  const turn = evaluated.turns[problem.turn_no - 1] || {};
  const base = { case_id: datasetCase.case_id, turns: evaluated.turns, replay_divergence: null, judged_by: 'collection' };
  if (problem.kind === 'replay_ended') {
    return {
      ...base,
      status: '重放不稳定',
      replay_divergence: { turn_id: turn.turn_id, expected: '会话未结束', actual: '会话提前结束', reason: problem.message },
      note: problem.message,
    };
  }
  const note = `${firstMessage ? `${firstMessage}；` : ''}${problem.message}${retried ? '；清理后整条重试一次仍失败' : ''}`;
  if (problem.kind === 'no_reply' && problem.turn_no < roundNo) {
    const prev = prevTurn(prevRecord, turn.turn_id);
    if (prev && hasFormalReply(prev.messages)) {
      return {
        ...base,
        status: '重放不稳定',
        replay_divergence: { turn_id: turn.turn_id, expected: '有正式回复', actual: '没有正式回复', reason: `第 ${problem.turn_no} 轮重放没有正式回复，上一轮有` },
        note,
      };
    }
  }
  return { ...base, status: '阻塞', note };
}

/** 采集成功：只记录和做机械检查，一律「待判」，由子代理判分。 */
function collectedRecord(datasetCase, roundNo, evaluated, prevRecord) {
  const divergence = replayDivergence(evaluated.turns, roundNo, prevRecord);
  const current = evaluated.turns[roundNo - 1];
  current.mechanical = mechanicalCheck(datasetCase, roundNo, current);
  const record = { case_id: datasetCase.case_id, turns: evaluated.turns, replay_divergence: divergence || null, status: PENDING };
  if (divergence) record.note = divergence.reason;
  return record;
}

async function collectCase({ rpc, robotId, datasetCase, roundNo, prevRecord, turnTimeoutMs }) {
  const turns = datasetCase.turns
    .slice(0, roundNo)
    .map((turn) => ({ turnId: str(turn.turn_id), userInput: str(turn.user_input) }));
  const params = { action: 'run_case', robotId, turns, timeoutMs: turnTimeoutMs, pollIntervalMs: 1000, quietPolls: 3, readyDelayMs: 500, readyTimeoutMs: 3000 };
  let firstMessage = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (attempt === 2) await rpc.call('huru_test', { action: 'clean', robotId });
    const response = await rpc.call('huru_test', params);
    if (!response.ok) {
      const text = response.error;
      if (response.kind === 'unreachable') return { abort: { reason: 'bridge_unreachable', message: text } };
      if (isAuthText(text)) return { abort: { reason: 'auth_unauthorized', message: `登录态失效：${text}` } };
      if (/没有连上|未连接/.test(text)) return { abort: { reason: 'extension_not_connected', message: text } };
      const message = `桥接返回错误：${text}`;
      if (attempt === 1) {
        firstMessage = message;
        continue;
      }
      return {
        record: {
          case_id: datasetCase.case_id,
          status: '阻塞',
          turns: [],
          replay_divergence: null,
          judged_by: 'collection',
          note: `${firstMessage}；清理后整条重试一次仍失败（${message}）`,
        },
      };
    }
    if (isAuthResult(response.result)) {
      return { abort: { reason: 'auth_unauthorized', message: `登录态失效：${str(response.result.error) || 'auth: unauthorized'}` } };
    }
    const evaluated = evaluateResult(response.result, datasetCase, roundNo, prevRecord);
    if (!evaluated.problem) return { record: collectedRecord(datasetCase, roundNo, evaluated, prevRecord) };
    if (!evaluated.problem.retryable) return { record: problemRecord(datasetCase, roundNo, evaluated, prevRecord, '', false) };
    if (attempt === 2) return { record: problemRecord(datasetCase, roundNo, evaluated, prevRecord, firstMessage, true) };
    firstMessage = evaluated.problem.message;
  }
  throw new Error('unreachable');
}

// ---------- 跑一轮 ----------

function classifyRecord(record, datasetCase, roundNo, summary) {
  const caseId = datasetCase.case_id;
  const turnId = str(asArray(datasetCase.turns)[roundNo - 1].turn_id);
  if (record.status === PENDING) {
    const current = prevTurn(record, turnId);
    const check = current && current.mechanical ? current.mechanical : mechanicalCheck(datasetCase, roundNo, current);
    summary.needs_semantic.push({
      case_id: caseId,
      turn_id: turnId,
      scene: str(datasetCase.scene),
      mechanical_issues: asArray(check.issues).map((issue) => issue.message),
      scene_note: str(check.scene && check.scene.note),
      replay_divergence: record.replay_divergence || null,
    });
  } else if (ELIMINATED.includes(record.status)) {
    summary.eliminated.push({ case_id: caseId, status: record.status, reason: caseReason(record) });
  } else {
    summary.already_judged.push({ case_id: caseId, turn_id: turnId, status: record.status, reason: caseReason(record) });
  }
}

/**
 * 跑第 passNo 遍第 roundNo 轮：顺序执行、每条写回 run.json、输出汇总。
 * options：runFile, round, pass, cases, rerun, probe, rpc, turnTimeoutMs, fetchImpl, baselineFile, now
 */
export async function runRound(options) {
  const { runFile, rerun = false, probe = true, now = () => new Date() } = options;
  const roundNo = Number(options.round);
  const turnTimeoutMs = Number(options.turnTimeoutMs) || 30000;
  const state = readJson(runFile);
  const dataset = loadDataset(state);
  const passNo = resolvePassNo(state, options.pass);
  const robotId = str(state.robot_id);
  const summary = {
    ok: true,
    run_json: path.resolve(runFile),
    pass: passNo,
    round: roundNo,
    robot_id: robotId,
    participants: [],
    ran: [],
    resumed: [],
    already_judged: [],
    needs_semantic: [],
    eliminated: [],
    errors: [],
    warnings: [],
    aborted: null,
  };
  const { pass, round: existingRound } = findRound(state, passNo, roundNo);
  const only = options.cases ? new Set(asArray(options.cases).map((item) => str(item).trim()).filter(Boolean)) : null;
  if (only) {
    for (const caseId of only) {
      if (!asArray(dataset.cases).some((item) => item.case_id === caseId)) summary.errors.push({ case_id: caseId, reason: '评测集里没有这条用例' });
    }
  }

  const plan = [];
  const stateWarnings = [];
  for (const datasetCase of scopeCases(state, dataset, runFile, options.baselineFile)) {
    const caseId = datasetCase.case_id;
    if (only && !only.has(caseId)) continue;
    if (asArray(datasetCase.turns).length < roundNo) continue;
    const prior = latestRecordBefore(pass, roundNo, caseId);
    if (prior && ELIMINATED.includes(prior.record.status)) continue;
    if (prior && prior.record.status === PENDING) {
      summary.errors.push({ case_id: caseId, reason: `第 ${prior.round} 轮还没判完，先写回评判结果再跑第 ${roundNo} 轮` });
      continue;
    }
    const prevRecord = recordInRound(pass && asArray(pass.rounds).find((item) => Number(item.round) === roundNo - 1), caseId);
    if (roundNo > 1 && !prevRecord) {
      const message = `${caseId}：第 ${roundNo - 1} 轮没有记录，跳过重放一致性检查`;
      summary.warnings.push(message);
      stateWarnings.push(message);
    }
    plan.push({ datasetCase, prevRecord, existing: recordInRound(existingRound, caseId) });
  }
  summary.participants = plan.map((item) => item.datasetCase.case_id);

  const rpc = createRpcClient({ url: resolveRpcUrl(options), fetchImpl: options.fetchImpl });
  const pendingWarnings = stateWarnings.slice();
  function abort(reason, message, setFailed) {
    summary.ok = false;
    summary.aborted = { reason, message };
    if (setFailed) state.status = 'failed';
    pendingWarnings.push(message);
    addWarnings(state, pendingWarnings);
    saveState(state, runFile, passNo, roundNo, now);
  }

  const toRun = plan.filter((item) => rerun || !isCollected(item.existing));
  if (toRun.length && probe) {
    const response = await rpc.call('huru_test', { action: 'probe', robotId });
    if (!response.ok) {
      if (response.kind === 'unreachable') abort('bridge_unreachable', response.error, false);
      else if (isAuthText(response.error)) abort('auth_unauthorized', `登录态失效：${response.error}`, true);
      else if (/没有连上|未连接/.test(response.error)) abort('extension_not_connected', response.error, false);
      else abort('probe_failed', `预检 probe 失败：${response.error}。请确认配置页已登录、扩展已连接后重试。`, false);
    } else {
      const result = isObject(response.result) ? response.result : {};
      if (result.auth === 'unauthorized') abort('auth_unauthorized', `登录态失效：${str(result.authError) || 'auth: unauthorized'}`, true);
      else if (result.ok === false || (result.auth && result.auth !== 'ok')) abort('probe_failed', `预检 probe 失败（auth: ${str(result.auth) || '未知'}）：${str(result.authError) || '没有详情'}`, false);
      else {
        const pageId = (() => {
          try {
            return new URL(str(result.page && result.page.url)).searchParams.get('id') || '';
          } catch (error) {
            return '';
          }
        })();
        if (pageId && pageId !== robotId) abort('robot_mismatch', `页面上的机器人 id（${pageId}）与 run.json 的 robot_id（${robotId}）不一致`, false);
      }
    }
  }

  if (!summary.aborted) {
    for (const item of plan) {
      const { datasetCase, prevRecord, existing } = item;
      let record = existing;
      if (rerun || !isCollected(existing)) {
        const outcome = await collectCase({ rpc, robotId, datasetCase, roundNo, prevRecord, turnTimeoutMs });
        if (outcome.abort) {
          abort(outcome.abort.reason, outcome.abort.message, outcome.abort.reason === 'auth_unauthorized');
          break;
        }
        record = outcome.record;
        const passEntry = ensurePass(state, passNo, now);
        const target = ensureRound(passEntry, roundNo, now);
        const index = target.cases.findIndex((entry) => entry && entry.case_id === record.case_id);
        if (index >= 0) target.cases[index] = record;
        else target.cases.push(record);
        delete target.finished_at;
        syncEliminated(passEntry);
        saveState(state, runFile, passNo, roundNo, now);
        summary.ran.push(datasetCase.case_id);
      } else {
        summary.resumed.push(datasetCase.case_id);
      }
      classifyRecord(record, datasetCase, roundNo, summary);
    }
  }

  if (summary.aborted) return summary;
  const { pass: finalPass, round: finalRound } = findRound(state, passNo, roundNo);
  if (finalRound && !asArray(finalRound.cases).some((entry) => entry && entry.status === PENDING)) {
    finalRound.finished_at = finalRound.finished_at || isoLocal(now());
  }
  if (finalPass) syncEliminated(finalPass);
  addWarnings(state, pendingWarnings);
  if (finalRound || pendingWarnings.length) saveState(state, runFile, passNo, roundNo, now);
  return summary;
}

// ---------- 写回评判结果 ----------

/** 子代理返回的文本可能带解释或代码围栏：取第一个完整的 JSON 对象。 */
export function parseFirstJsonObject(text) {
  const source = str(text);
  const start = source.indexOf('{');
  if (start < 0) throw new Error('没有找到 JSON 对象');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return JSON.parse(source.slice(start, index + 1));
    }
  }
  throw new Error('JSON 对象没有闭合');
}

function survivorsOf(dataset, round, roundNo) {
  return asArray(round.cases)
    .filter((record) => record && record.status === '通过')
    .map((record) => asArray(dataset.cases).find((item) => item.case_id === record.case_id))
    .filter((datasetCase) => datasetCase && asArray(datasetCase.turns).length > roundNo)
    .map((datasetCase) => datasetCase.case_id);
}

/**
 * 把子代理的评判结果写进第 passNo 遍第 roundNo 轮的记录，并标记本遍淘汰的用例。
 * 用例状态取子代理给的 overall；脚本只做一致性校验，矛盾时不写回、报错，让这一块重判。
 * judgements：{ pass, round, cases: [{ case_id, overall, turn_judgements: [{ turn_id, main, reason, evidence, confidence, guardrail, ack }], case_level, reason }] }
 */
export function applyJudgements({ runFile, judgements, pass, round, now = () => new Date() }) {
  const state = readJson(runFile);
  const dataset = loadDataset(state);
  const passNo = Number(pass ?? (judgements && judgements.pass));
  const roundNo = Number(round ?? (judgements && judgements.round));
  const result = { ok: true, run_json: path.resolve(runFile), pass: passNo, round: roundNo, applied: [], eliminated: [], survivors: [], pending: [], errors: [], warnings: [] };
  const { pass: passEntry, round: roundEntry } = findRound(state, passNo, roundNo);
  if (!passEntry || !roundEntry) {
    result.ok = false;
    result.errors.push({ reason: `run.json 里没有第 ${passNo} 遍第 ${roundNo} 轮的记录` });
    return result;
  }
  for (const entry of asArray(judgements && judgements.cases)) {
    const caseId = str(entry && entry.case_id);
    const record = recordInRound(roundEntry, caseId);
    const datasetCase = asArray(dataset.cases).find((item) => item.case_id === caseId);
    if (!record || !datasetCase) {
      result.errors.push({ case_id: caseId, reason: '本轮记录或评测集里没有这条用例' });
      continue;
    }
    const datasetTurn = asArray(datasetCase.turns)[roundNo - 1] || {};
    const turnId = str(datasetTurn.turn_id);
    const turnRecord = prevTurn(record, turnId);
    const all = asArray(entry.turn_judgements);
    const judgement = all.find((item) => item && (!item.turn_id || item.turn_id === turnId));
    if (!turnRecord || !judgement) {
      result.errors.push({ case_id: caseId, reason: `没有当前轮（${turnId}）的判定` });
      continue;
    }
    if (all.length > 1) result.warnings.push(`${caseId}：只写回当前轮 ${turnId} 的判定，其余轮次忽略`);
    if (record.status !== PENDING) {
      result.warnings.push(`${caseId}：本轮已判为「${record.status}」，忽略重复写回`);
      continue;
    }

    // ---- 一致性校验：矛盾时不写回，报错让这一块重判 ----
    const setupOnly = datasetTurn.setup_only === true;
    const main = str(judgement.main);
    const allowedMain = setupOnly ? ['通过', '失败', '待人工', '不适用'] : ['通过', '失败', '待人工'];
    if (!allowedMain.includes(main)) {
      result.errors.push({ case_id: caseId, reason: `main 只能是${allowedMain.map((item) => `「${item}」`).join(' / ')}，收到「${main || '空'}」` });
      continue;
    }
    const overall = str(entry.overall ?? entry.status);
    if (!['通过', '失败', '待人工', '重放不稳定'].includes(overall)) {
      result.errors.push({ case_id: caseId, reason: `overall 只能是「通过 / 失败 / 待人工 / 重放不稳定」，收到「${overall || '空'}」` });
      continue;
    }
    const isLast = roundNo === asArray(datasetCase.turns).length;
    const caseLevel = isObject(entry.case_level) ? entry.case_level : {};
    let caseLevelResult = str(caseLevel.result) || '不适用';
    if (!isLast && caseLevelResult !== '不适用') {
      result.warnings.push(`${caseId}：第 ${roundNo} 轮不是最后一轮，忽略用例级判定「${caseLevelResult}」`);
      caseLevelResult = '不适用';
    }
    const problems = [];
    if ((main === '失败' || main === '待人工') && overall !== main) problems.push(`本轮 main 是「${main}」，overall 却是「${overall}」`);
    if (overall === '重放不稳定' && !record.replay_divergence) problems.push('overall 是「重放不稳定」，但记录里没有重放不一致');
    if (overall !== '重放不稳定' && record.replay_divergence) problems.push(`记录里有重放不一致（${str(record.replay_divergence.reason)}），overall 应为「重放不稳定」，收到「${overall}」`);
    if (isLast && (caseLevelResult === '失败' || caseLevelResult === '待人工') && overall !== caseLevelResult) problems.push(`用例级判定是「${caseLevelResult}」，overall 却是「${overall}」`);
    if (problems.length) {
      result.errors.push({ case_id: caseId, reason: `评判结果自相矛盾，未写回：${problems.join('；')}` });
      continue;
    }
    if (isLast && overall === '通过' && caseLevelResult === '不适用') result.warnings.push(`${caseId}：已到最后一轮，但没有给用例级判定`);

    // ---- 写回：状态就是子代理给的 overall ----
    const written = { main, reason: str(judgement.reason), evidence: str(judgement.evidence), guardrail: str(judgement.guardrail) };
    if (Number.isFinite(judgement.confidence)) written.confidence = judgement.confidence;
    turnRecord.judgement = written;
    const ack = isObject(judgement.ack) ? judgement.ack : isObject(entry.ack) ? entry.ack : null;
    if (ack) turnRecord.ack = ack;
    const status = overall;
    record.status = status;
    record.judgement = { overall: status, case_level: { result: caseLevelResult, reason: str(caseLevel.reason) } };
    if (entry.reason) record.judgement.reason = str(entry.reason);
    record.judged_by = 'semantic';
    result.applied.push({ case_id: caseId, turn_id: turnId, status });
    if (ELIMINATED.includes(status)) result.eliminated.push({ case_id: caseId, status, reason: caseReason(record) });
  }
  syncEliminated(passEntry);
  result.pending = asArray(roundEntry.cases)
    .filter((record) => record && record.status === PENDING)
    .map((record) => record.case_id);
  if (!result.pending.length) roundEntry.finished_at = roundEntry.finished_at || isoLocal(now());
  result.survivors = survivorsOf(dataset, roundEntry, roundNo);
  saveState(state, runFile, passNo, roundNo, now);
  result.ok = result.errors.length === 0;
  return result;
}

// ---------- 切块给子代理 ----------

/** 尽量同场景一块：≥min 条的场景单独切（每块不超过 max），小场景合在一起。 */
export function chunkByScene(items, size = 8) {
  const max = Math.max(1, Number(size) || 8);
  const min = Math.max(1, max - 2);
  const groups = new Map();
  for (const item of items) {
    const key = str(item.scene) || '（未标场景）';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const chunks = [];
  let mixed = [];
  const flush = () => {
    if (mixed.length) {
      chunks.push(mixed);
      mixed = [];
    }
  };
  for (const group of groups.values()) {
    if (group.length >= min) {
      flush();
      const count = Math.ceil(group.length / max);
      const base = Math.floor(group.length / count);
      let offset = 0;
      for (let index = 0; index < count; index += 1) {
        const length = base + (index < group.length % count ? 1 : 0);
        chunks.push(group.slice(offset, offset + length));
        offset += length;
      }
    } else {
      mixed.push(...group);
      if (mixed.length >= min) flush();
    }
  }
  if (mixed.length) {
    const last = chunks[chunks.length - 1];
    if (last && last.length + mixed.length <= max) last.push(...mixed);
    else flush();
  }
  return chunks;
}

function buildJudgePayload(datasetCase, record, roundNo) {
  const history = asArray(record.turns).map((turn) => {
    const { judgement, ack, ...rest } = turn;
    return rest;
  });
  const turnCount = asArray(datasetCase.turns).length;
  const current = asArray(record.turns)[roundNo - 1] || {};
  return {
    case_id: datasetCase.case_id,
    title: str(datasetCase.title),
    scene: str(datasetCase.scene),
    final_expected: str(datasetCase.final_expected),
    expected_action: str(datasetCase.expected_action),
    critical: datasetCase.critical === true,
    conversation: datasetCase.conversation || null,
    turns: asArray(datasetCase.turns).slice(0, roundNo),
    result_criteria: asArray(datasetCase.result_criteria),
    process_criteria: asArray(datasetCase.process_criteria),
    history,
    current_turn: { turn_id: str(asArray(datasetCase.turns)[roundNo - 1].turn_id), turn_no: roundNo, is_last_turn: roundNo === turnCount, total_turns: turnCount },
    mechanical: current.mechanical || mechanicalCheck(datasetCase, roundNo, current),
    has_ack_bubble: hasAckBubble(asArray(current.messages)),
    replay_divergence: record.replay_divergence || null,
  };
}

/** 把本轮「待判」的用例切成块，每块写一份 judge-prompt.md 需要的 payload 文件。 */
export function buildChunks({ runFile, pass, round, size = 8, outDir }) {
  const state = readJson(runFile);
  const dataset = loadDataset(state);
  const passNo = resolvePassNo(state, pass);
  const roundNo = Number(round ?? (state.current && state.current.round));
  const { round: roundEntry } = findRound(state, passNo, roundNo);
  if (!roundEntry) {
    return { ok: false, run_json: path.resolve(runFile), pass: passNo, round: roundNo, errors: [{ reason: `run.json 里没有第 ${passNo} 遍第 ${roundNo} 轮的记录` }] };
  }
  const order = new Map(asArray(dataset.cases).map((item, index) => [item.case_id, index]));
  const items = asArray(roundEntry.cases)
    .filter((record) => record && record.status === PENDING && order.has(record.case_id))
    .sort((a, b) => order.get(a.case_id) - order.get(b.case_id))
    .map((record) => {
      const datasetCase = asArray(dataset.cases)[order.get(record.case_id)];
      return { caseId: record.case_id, scene: str(datasetCase.scene), payload: buildJudgePayload(datasetCase, record, roundNo) };
    });
  const dir = path.resolve(outDir || path.join(path.dirname(runFile), 'judge', `pass${passNo}-round${roundNo}`));
  fs.mkdirSync(dir, { recursive: true });
  const chunks = chunkByScene(items, size).map((group, index) => {
    const file = path.join(dir, `chunk-${String(index + 1).padStart(2, '0')}.json`);
    writeJsonAtomic(file, { pass: passNo, round: roundNo, cases: group.map((item) => item.payload) });
    return { file, case_ids: group.map((item) => item.caseId), scenes: [...new Set(group.map((item) => item.scene))] };
  });
  return { ok: true, run_json: path.resolve(runFile), pass: passNo, round: roundNo, dir, size: Math.max(1, Number(size) || 8), total_cases: items.length, chunks };
}

// ---------- 命令行 ----------

function parseArgs(argv) {
  const flags = new Set(['--rerun', '--no-probe', '--help']);
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (flags.has(token)) options[token.slice(2)] = true;
    else if (token.startsWith('--')) {
      options[token.slice(2)] = argv[index + 1];
      index += 1;
    } else positional.push(token);
  }
  return { positional, options };
}

const USAGE = `用法：
  node scripts/run-cases.mjs <run.json> --round <r> [--pass <p>] [--cases <id,id>] [--rerun] [--no-probe] [--rpc <url>] [--turn-timeout <ms>] [--baseline <run.json>]
  node scripts/run-cases.mjs chunks <run.json> [--pass <p>] [--round <r>] [--size <n>] [--out <目录>]
  node scripts/run-cases.mjs apply <run.json> <评判结果.json> [--pass <p>] [--round <r>]`;

function positiveInt(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

async function main() {
  const { positional, options } = parseArgs(process.argv.slice(2));
  if (options.help || !positional.length) {
    console.error(USAGE);
    return 2;
  }
  const command = positional[0] === 'apply' || positional[0] === 'chunks' ? positional.shift() : 'run';
  const runFile = positional[0];
  if (!runFile || !fs.existsSync(runFile)) {
    console.error(`run.json 不存在：${runFile || '(没给)'}`);
    return 2;
  }
  const pass = options.pass === undefined ? undefined : positiveInt(options.pass);
  if (options.pass !== undefined && pass === null) {
    console.error('--pass 要是正整数');
    return 2;
  }
  if (command === 'apply') {
    const file = positional[1];
    if (!file || !fs.existsSync(file)) {
      console.error('apply 需要评判结果 JSON 文件');
      return 2;
    }
    const judgements = parseFirstJsonObject(fs.readFileSync(file, 'utf8'));
    const round = options.round === undefined ? undefined : positiveInt(options.round);
    const result = applyJudgements({ runFile, judgements, pass, round });
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  if (command === 'chunks') {
    const round = options.round === undefined ? undefined : positiveInt(options.round);
    if (options.round !== undefined && round === null) {
      console.error('--round 要是正整数');
      return 2;
    }
    const result = buildChunks({ runFile, pass, round, size: options.size, outDir: options.out });
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  const round = positiveInt(options.round);
  if (round === null) {
    console.error('跑一轮需要 --round <正整数>');
    return 2;
  }
  const turnTimeoutMs = options['turn-timeout'] === undefined ? 30000 : Number(options['turn-timeout']);
  if (!Number.isFinite(turnTimeoutMs) || turnTimeoutMs < 20000) {
    console.error('--turn-timeout 不能低于 20000');
    return 2;
  }
  const summary = await runRound({
    runFile,
    round,
    pass,
    cases: options.cases ? str(options.cases).split(',').map((item) => item.trim()).filter(Boolean) : undefined,
    rerun: options.rerun === true,
    probe: options['no-probe'] !== true,
    rpc: options.rpc,
    turnTimeoutMs,
    baselineFile: options.baseline,
  });
  console.log(JSON.stringify(summary, null, 2));
  return summary.aborted ? 3 : 0;
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error && error.message ? error.message : String(error));
      process.exitCode = 2;
    },
  );
}
