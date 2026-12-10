#!/usr/bin/env node
// 从 run.json 生成 Markdown 评测报告和气泡对话版 HTML。
// 用法：node scripts/build-report.mjs <run.json> [--out <report.md>] [--out-html <report.html>]

import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] !== undefined) return process.argv[index + 1];
  return fallback;
}

const runFile = process.argv[2];
if (!runFile) {
  console.error('用法：node scripts/build-report.mjs <run.json> [--out <report.md>]');
  process.exit(2);
}
if (!fs.existsSync(runFile)) {
  console.error(`run.json 不存在：${runFile}`);
  process.exit(2);
}

const state = JSON.parse(fs.readFileSync(runFile, 'utf8'));
const runDir = path.dirname(path.resolve(runFile));

function readDataset() {
  const candidates = [];
  if (state.dataset && state.dataset.copied_to) candidates.push(state.dataset.copied_to);
  if (state.dataset && state.dataset.path) candidates.push(state.dataset.path);
  candidates.push(path.join(runDir, 'dataset.json'));
  for (const candidate of candidates) {
    const file = path.isAbsolute(candidate) ? candidate : path.resolve(candidate);
    if (fs.existsSync(file)) {
      try {
        return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
      } catch {
        // 继续找下一个
      }
    }
  }
  return { file: '', data: { cases: [] } };
}

const dataset = readDataset();
const caseMap = new Map();
for (const item of Array.isArray(dataset.data.cases) ? dataset.data.cases : []) {
  caseMap.set(item.case_id, item);
}

function cell(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function fmtTime(value) {
  if (!value) return '';
  return String(value).replace('T', ' ').replace(/([+-]\d{2}:\d{2})$/, '');
}

function statusOf(entry) {
  return entry && entry.status ? entry.status : '未执行';
}

function testIdsOf(entry) {
  const turns = Array.isArray(entry && entry.turns) ? entry.turns : [];
  const record = turns.find((turn) => turn && turn.record_id !== undefined && turn.record_id !== null && turn.record_id !== '');
  const call = turns.find((turn) => turn && turn.call_id);
  return {
    recordId: record ? record.record_id : '',
    callId: call ? call.call_id : '',
  };
}

const passList = Array.isArray(state.passes) ? state.passes : [];
const allCases = [];
const seen = new Set();
for (const pass of passList) {
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      if (item && item.case_id && !seen.has(item.case_id)) {
        seen.add(item.case_id);
        allCases.push(item.case_id);
      }
    }
  }
}
for (const item of Array.isArray(dataset.data.cases) ? dataset.data.cases : []) {
  if (item && item.case_id && !seen.has(item.case_id)) {
    seen.add(item.case_id);
    allCases.push(item.case_id);
  }
}

function caseEntry(pass, caseId) {
  let found = null;
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      if (item && item.case_id === caseId) found = { round: round.round, entry: item };
    }
  }
  return found;
}

function statusesOf(entry) {
  const statuses = new Set();
  if (!entry) return statuses;
  for (const turn of Array.isArray(entry.turns) ? entry.turns : []) {
    statuses.add(turn.status || '未执行');
  }
  return statuses;
}

const lines = [];
const push = (line = '') => lines.push(line);

const title = (state.dataset && state.dataset.name) || (dataset.data.dataset && dataset.data.dataset.name) || '';
push(`# 评测报告 · ${state.run_id || path.basename(runDir)}`);
push();
push(`- 机器人：\`${state.robot_id || ''}\``);
push(`- 评测集：${title ? `${title}（` : ''}\`${dataset.file || '未找到'}\`${title ? '）' : ''}`);
push(`- 用例数：${allCases.length}`);
const options = state.options || {};
const scopeText =
  options.scope && options.scope.mode === 'scenes'
    ? `按场景（${(options.scope.scenes || []).join('、')}）`
    : options.scope && options.scope.mode === 'failed'
      ? `上次失败用例（${options.scope.baseline_run || ''}）`
      : '全部用例';
push(`- 选项：repeat=${options.repeat || 1}，目标轮次=${options.target_round || '-'}，范围=${scopeText}，通知=${options.notify || '-'}`);
push(`- 状态：**${state.status || '未知'}**`);
push(`- 时间：${fmtTime(state.created_at)} → ${fmtTime(state.updated_at)}`);
push();

push('## 一、轮次总览');
push();
push('| 遍次 | 轮次 | 参与用例 | 通过 | 失败 | 待人工 | 阻塞 | 重放不稳定 | 未执行 | 耗时 |');
push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
let totalCasesRun = 0;
let totalPassed = 0;
for (const pass of passList) {
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    const counts = { 通过: 0, 失败: 0, 待人工: 0, 阻塞: 0, 重放不稳定: 0, 未执行: 0 };
    const cases = Array.isArray(round.cases) ? round.cases : [];
    for (const item of cases) {
      const status = statusOf(item);
      if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
      else counts['未执行'] += 1;
    }
    totalCasesRun += cases.length;
    totalPassed += counts['通过'];
    const started = round.started_at ? new Date(round.started_at).getTime() : 0;
    const finished = round.finished_at ? new Date(round.finished_at).getTime() : 0;
    const duration = started && finished ? `${Math.round((finished - started) / 1000)}s` : '';
    push(
      `| ${pass.pass} | ${round.round} | ${cases.length} | ${counts['通过']} | ${counts['失败']} | ${counts['待人工']} | ${counts['阻塞']} | ${counts['重放不稳定']} | ${counts['未执行']} | ${cell(duration)} |`,
    );
  }
}
push();
push(`共执行 ${totalCasesRun} 个用例轮次，通过 ${totalPassed} 个。`);
push();

push('## 二、用例状态矩阵');
push();
const passNumbers = passList.map((item) => item.pass);
push(`| 用例 | 场景 | 轮数 | ${passNumbers.map((no) => `第${no}遍`).join(' | ')} | 首次失败轮 |`);
push(`| --- | --- | --- | ${passNumbers.map(() => '---').join(' | ')} | --- |`);
for (const caseId of allCases) {
  const meta = caseMap.get(caseId) || {};
  const finalStatuses = [];
  let firstFailRound = '';
  for (const pass of passList) {
    const found = caseEntry(pass, caseId);
    finalStatuses.push(found ? statusOf(found.entry) : '未执行');
    if (!firstFailRound && found) {
      for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
        for (const item of Array.isArray(round.cases) ? round.cases : []) {
          if (item && item.case_id === caseId && ['失败', '待人工', '阻塞', '重放不稳定'].includes(statusOf(item))) {
            firstFailRound = `第${pass.pass}遍第${round.round}轮`;
            break;
          }
        }
        if (firstFailRound) break;
      }
    }
  }
  push(
    `| ${cell(caseId)} | ${cell(meta.scene || '')} | ${Array.isArray(meta.turns) ? meta.turns.length : ''} | ${finalStatuses.map(cell).join(' | ')} | ${cell(firstFailRound)} |`,
  );
}
push();

const problems = [];
for (const pass of passList) {
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      if (item && ['失败', '待人工', '阻塞', '重放不稳定'].includes(statusOf(item))) {
        problems.push({ pass, round, item });
      }
    }
  }
}

push('## 三、失败与待人工详情');
push();
if (!problems.length) {
  push('本次运行没有失败、待人工或阻塞用例。');
  push();
} else {
  for (const { pass, round, item } of problems) {
    const meta = caseMap.get(item.case_id) || {};
    push(`### 第${pass.pass}遍 · 第${round.round}轮 · ${item.case_id}${meta.title ? ` · ${meta.title}` : ''}`);
    push();
    push(`- 用例状态：**${statusOf(item)}**`);
    const ids = testIdsOf(item);
    if (ids.recordId !== '' || ids.callId) {
      push(`- 测试记录：测试编号 ${ids.recordId === '' ? '—' : ids.recordId}${ids.callId ? `；通话 ID ${ids.callId}` : ''}`);
    }
    if (item.note) push(`- 说明：${item.note}`);
    if (item.replay_divergence) {
      push(`- 重放不一致：${item.replay_divergence.reason || ''}${item.replay_divergence.turn_id ? `（${item.replay_divergence.turn_id}）` : ''}`);
      if (item.replay_divergence.expected) push(`  - 预期：${item.replay_divergence.expected}`);
      if (item.replay_divergence.actual) push(`  - 实际：${item.replay_divergence.actual}`);
    }
    const judgement = item.judgement || {};
    if (judgement.case_level && judgement.case_level.result && judgement.case_level.result !== '不适用') {
      push(`- 用例级判定：${judgement.case_level.result}${judgement.case_level.reason ? `（${judgement.case_level.reason}）` : ''}`);
    }
    for (const turn of Array.isArray(item.turns) ? item.turns : []) {
      const turnJudge = turn.judgement || {};
      const bad = turnJudge.main && turnJudge.main !== '通过';
      const abnormal = turn.status && !['replied', 'ended', 'not_run'].includes(turn.status);
      if (!bad && !abnormal) continue;
      const turnMeta = (Array.isArray(meta.turns) ? meta.turns : []).find((t) => t.turn_id === turn.turn_id) || {};
      push();
      push(`- 轮次 ${turn.turn_id || ''}${turn.turn_no ? `（第${turn.turn_no}轮）` : ''}：${turnJudge.main || turn.status || ''}`);
      if (turnJudge.reason) push(`  - 原因：${turnJudge.reason}`);
      if (turnJudge.evidence) push(`  - 证据：${turnJudge.evidence}`);
      if (turnJudge.guardrail) push(`  - 护栏命中：${turnJudge.guardrail}`);
      if (turn.status && !['replied', 'ended'].includes(turn.status)) {
        push(`  - 采集状态：${turn.status}${turn.reminder_only ? '（只有沉默提醒）' : ''}${turn.waited_ms ? `，等待 ${turn.waited_ms}ms` : ''}`);
      }
      const expectations = [];
      if (turnMeta.expected_action) expectations.push(`动作=${turnMeta.expected_action}`);
      if (turnMeta.expected_scene) expectations.push(`场景=${turnMeta.expected_scene}`);
      if (Array.isArray(turnMeta.required_points) && turnMeta.required_points.length) expectations.push(`必须包含=${turnMeta.required_points.join('、')}`);
      if (Array.isArray(turnMeta.forbidden_points) && turnMeta.forbidden_points.length) expectations.push(`禁止=${turnMeta.forbidden_points.join('、')}`);
      if (expectations.length) push(`  - 本轮预期：${expectations.join('；')}`);
      const replies = (Array.isArray(turn.messages) ? turn.messages : []).filter(
        (message) => message && (message.speaker === 'BOT' || message.type === 'handoff') && message.type !== 'reminder' && message.type !== 'greeting',
      );
      for (const reply of replies) {
        push(`  - 实际回复：${String(reply.context || '').replace(/\r?\n/g, ' ')}`);
      }
    }
    push();
  }
}

push('## 四、承接语观察');
push();
const ackRows = [];
for (const pass of passList) {
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      for (const turn of Array.isArray(item && item.turns) ? item.turns : []) {
        if (turn && turn.ack && turn.ack.level && turn.ack.level !== '无独立承接语') {
          ackRows.push({ pass: pass.pass, round: round.round, caseId: item.case_id, turnId: turn.turn_id, ack: turn.ack });
        }
      }
    }
  }
}
if (!ackRows.length) {
  push('未观察到独立承接语气泡（或本轮未采集）。');
  push();
} else {
  push('| 遍次 | 轮次 | 用例 | 轮次 | 等级 | 说明 |');
  push('| --- | --- | --- | --- | --- | --- |');
  for (const row of ackRows) {
    push(`| ${row.pass} | ${row.round} | ${cell(row.caseId)} | ${cell(row.turnId)} | ${cell(row.ack.level)} | ${cell(row.ack.note || '')} |`);
  }
  push();
}

push('## 五、平台思考耗时');
push();
const thinking = [];
for (const pass of passList) {
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    const values = [];
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      for (const turn of Array.isArray(item && item.turns) ? item.turns : []) {
        if (Number.isFinite(turn.thinking_ms) && turn.thinking_ms > 0) values.push(turn.thinking_ms);
        for (const message of Array.isArray(turn && turn.messages) ? turn.messages : []) {
          if (Number.isFinite(message.thinking_ms) && message.thinking_ms > 0) values.push(message.thinking_ms);
        }
      }
    }
    if (values.length) thinking.push({ pass: pass.pass, round: round.round, values });
  }
}
if (!thinking.length) {
  push('没有记录到平台思考耗时。');
  push();
} else {
  push('| 遍次 | 轮次 | 样本数 | 平均 | 最大 |');
  push('| --- | --- | --- | --- | --- |');
  for (const row of thinking) {
    const sum = row.values.reduce((acc, value) => acc + value, 0);
    const max = Math.max(...row.values);
    push(`| ${row.pass} | ${row.round} | ${row.values.length} | ${Math.round(sum / row.values.length)}ms | ${max}ms |`);
  }
  push();
  push('> 只统计平台返回的思考耗时（`thinkingTiming.totalMs`），不含网络与轮询开销。');
  push();
}

push('## 六、运行警告');
push();
const warnings = Array.isArray(state.warnings) ? state.warnings : [];
if (!warnings.length) {
  push('无。');
} else {
  for (const warning of warnings) push(`- ${typeof warning === 'string' ? warning : JSON.stringify(warning)}`);
}
push();

// ---------- HTML 报告：对话气泡 ----------

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STATUS_SLUG = {
  通过: 'pass',
  失败: 'fail',
  待人工: 'manual',
  阻塞: 'blocked',
  重放不稳定: 'unstable',
  未执行: 'notrun',
};

function statusSlug(status) {
  return STATUS_SLUG[status] || 'notrun';
}

function latestCaseEntry(pass, caseId) {
  let found = null;
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    for (const item of Array.isArray(round.cases) ? round.cases : []) {
      if (item && item.case_id === caseId) found = { round: round.round, entry: item };
    }
  }
  return found;
}

function messageKind(message) {
  const type = String((message && message.type) || '').toLowerCase();
  const messageType = String((message && message.message_type) || '');
  const sub = String((message && (message.subContext || message.sub_context)) || '');
  if (message && message.speaker === 'USER') return 'user';
  if (type.indexOf('ack') >= 0 || messageType.indexOf('承接') >= 0 || sub.indexOf('承接语') >= 0) return 'ack';
  if (type === 'reminder' || messageType.indexOf('提醒') >= 0 || sub.indexOf('沉默提醒') >= 0) return 'reminder';
  if (type === 'greeting' || messageType.indexOf('开场') >= 0) return 'greeting';
  return 'bot';
}

function renderTurnHtml(turn, datasetTurn) {
  const judge = (turn && turn.judgement) || {};
  const main = judge.main || '';
  const setup = datasetTurn && datasetTurn.setup_only === true;
  const chips = [];
  if (setup) chips.push('<span class="chip chip-setup">铺垫轮</span>');
  if (main) chips.push(`<span class="chip status-${statusSlug(main)}">${escapeHtml(main)}</span>`);
  if (turn && turn.status && !['replied', 'ended'].includes(turn.status)) {
    chips.push(`<span class="chip chip-raw">${escapeHtml(turn.status)}</span>`);
  }
  if (turn && turn.ack && turn.ack.level && turn.ack.level !== '无独立承接语') {
    chips.push(`<span class="chip chip-ack">承接语 ${escapeHtml(turn.ack.level)}</span>`);
  }

  const notes = [];
  if (main && main !== '通过' && judge.reason) {
    notes.push(
      `<div class="turn-note"><b>判定</b>${escapeHtml(judge.reason)}${judge.evidence ? `<span class="evidence">证据：${escapeHtml(judge.evidence)}</span>` : ''}</div>`,
    );
  }
  if (turn && turn.note) notes.push(`<div class="turn-note">${escapeHtml(turn.note)}</div>`);
  if (main && main !== '通过' && !setup && datasetTurn) {
    const expectations = [];
    if (datasetTurn.expected_action) expectations.push(`动作=${datasetTurn.expected_action}`);
    if (datasetTurn.expected_scene) expectations.push(`场景=${datasetTurn.expected_scene}`);
    if (Array.isArray(datasetTurn.required_points) && datasetTurn.required_points.length) expectations.push(`必须包含=${datasetTurn.required_points.join('、')}`);
    if (Array.isArray(datasetTurn.forbidden_points) && datasetTurn.forbidden_points.length) expectations.push(`禁止=${datasetTurn.forbidden_points.join('、')}`);
    if (expectations.length) notes.push(`<div class="turn-note"><b>本轮预期</b>${escapeHtml(expectations.join('；'))}</div>`);
  }

  const bubbles = [];
  for (const message of Array.isArray(turn && turn.messages) ? turn.messages : []) {
    const text = String((message && message.context) || '').trim();
    if (!text) continue;
    const kind = messageKind(message);
    const bits = [];
    if (kind !== 'user') {
      if (message.scene || message.name) bits.push(message.scene || message.name);
      if (message.message_type) bits.push(message.message_type);
      if (Number.isFinite(message.thinking_ms) && message.thinking_ms > 0) bits.push(`${message.thinking_ms}ms`);
    }
    const metaLine =
      kind === 'user'
        ? '<div class="msg-meta">用户</div>'
        : bits.length
          ? `<div class="msg-meta">${escapeHtml(bits.join(' · '))}</div>`
          : '';
    const cls = kind === 'user' ? 'msg user' : kind === 'bot' ? 'msg bot' : `msg bot ${kind}`;
    bubbles.push(`<div class="${cls}"><div class="bubble">${escapeHtml(text).replace(/\n/g, '<br>')}</div>${metaLine}</div>`);
  }
  if (!bubbles.length) bubbles.push('<p class="empty">本轮没有采集到消息。</p>');

  const turnNo = turn && turn.turn_no !== undefined ? turn.turn_no : '?';
  return `<div class="turn"><div class="turn-head"><span class="turn-title">第 ${escapeHtml(turnNo)} 轮 · ${escapeHtml((turn && turn.turn_id) || '')}</span>${chips.join('')}</div>${notes.join('')}<div class="chat">${bubbles.join('')}</div></div>`;
}

function renderTranscriptHtml(entry, meta) {
  const turns = Array.isArray(entry && entry.turns) ? entry.turns : [];
  if (!turns.length) return '<p class="empty">没有轮次记录。</p>';
  const datasetTurns = new Map();
  for (const item of Array.isArray(meta && meta.turns) ? meta.turns : []) {
    if (item && item.turn_id) datasetTurns.set(item.turn_id, item);
  }
  return turns.map((turn) => renderTurnHtml(turn, datasetTurns.get(turn && turn.turn_id))).join('\n');
}

function renderRoundStripHtml(pass, caseId) {
  const chips = [];
  for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
    const item = (Array.isArray(round.cases) ? round.cases : []).find((entry) => entry && entry.case_id === caseId);
    if (!item) continue;
    const ids = testIdsOf(item);
    chips.push(
      `<span class="round-chip status-${statusSlug(statusOf(item))}">第${round.round}轮 ${escapeHtml(statusOf(item))}${ids.recordId === '' ? '' : ` · #${escapeHtml(ids.recordId)}`}</span>`,
    );
  }
  return chips.join('');
}

function renderCaseCardHtml(pass, caseId) {
  const found = latestCaseEntry(pass, caseId);
  if (!found) return '';
  const meta = caseMap.get(caseId) || {};
  const entry = found.entry;
  const ids = testIdsOf(entry);
  const status = statusOf(entry);
  return `<article class="case-card">
<div class="case-head"><div><span class="case-id">${escapeHtml(caseId)}</span><span class="case-title">${escapeHtml(meta.title || '')}</span></div><span class="chip status-${statusSlug(status)}">${escapeHtml(status)}</span></div>
<div class="case-meta"><span>场景：${escapeHtml(meta.scene || '—')}</span><span>轮数：${Array.isArray(meta.turns) ? meta.turns.length : '—'}</span><span>测试编号：<b>${ids.recordId === '' ? '—' : escapeHtml(ids.recordId)}</b></span><span>通话 ID：${ids.callId ? `<code>${escapeHtml(ids.callId)}</code>` : '—'}</span></div>
<div class="round-strip">${renderRoundStripHtml(pass, caseId)}</div>
<div class="turn-list">${renderTranscriptHtml(entry, meta)}</div>
</article>`;
}

function renderStatsRowsHtml() {
  const rows = [];
  for (const pass of passList) {
    for (const round of Array.isArray(pass.rounds) ? pass.rounds : []) {
      const counts = { 通过: 0, 失败: 0, 待人工: 0, 阻塞: 0, 重放不稳定: 0, 未执行: 0 };
      const cases = Array.isArray(round.cases) ? round.cases : [];
      for (const item of cases) {
        const status = statusOf(item);
        if (Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
        else counts['未执行'] += 1;
      }
      const started = round.started_at ? new Date(round.started_at).getTime() : 0;
      const finished = round.finished_at ? new Date(round.finished_at).getTime() : 0;
      const duration = started && finished ? `${Math.round((finished - started) / 1000)}s` : '—';
      rows.push(
        `<tr><td>第 ${pass.pass} 遍</td><td>第 ${round.round} 轮</td><td>${cases.length}</td><td>${counts['通过']}</td><td>${counts['失败']}</td><td>${counts['待人工']}</td><td>${counts['阻塞']}</td><td>${counts['重放不稳定']}</td><td>${counts['未执行']}</td><td>${escapeHtml(duration)}</td></tr>`,
      );
    }
  }
  return rows.join('\n');
}

const passSections = passList
  .map((pass) => {
    const cards = allCases
      .map((caseId) => renderCaseCardHtml(pass, caseId))
      .filter(Boolean)
      .join('\n');
    return cards ? `<section class="pass"><h2>第 ${pass.pass} 遍</h2>\n${cards}</section>` : '';
  })
  .filter(Boolean)
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(`评测报告 · ${state.run_id || path.basename(runDir)}`)}</title>
<style>
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f4f5f7; color: #1f2329; font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 32px 20px 72px; }
.page-head { margin-bottom: 20px; }
.eyebrow { font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: #8a919f; }
h1 { margin: 6px 0 10px; font-size: 28px; letter-spacing: -.02em; }
h2 { font-size: 16px; margin: 32px 0 12px; }
.sub { display: flex; flex-wrap: wrap; gap: 6px 20px; font-size: 12px; color: #667085; margin-top: 4px; }
.sub code, .case-meta code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; background: #eef0f3; padding: 1px 5px; border-radius: 4px; }
.options { display: inline-block; margin-top: 12px; padding: 8px 12px; background: #fff; border: 1px solid #e4e7ec; border-radius: 10px; font-size: 12px; color: #667085; }
.card { background: #fff; border: 1px solid #e4e7ec; border-radius: 14px; padding: 16px 18px; margin-top: 16px; box-shadow: 0 1px 2px rgba(16, 24, 40, .04); }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { padding: 7px 10px; border-bottom: 1px solid #eef0f3; text-align: left; white-space: nowrap; }
th { color: #667085; font-weight: 600; background: #fafbfc; }
tbody tr:last-child td { border-bottom: 0; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin: 14px 0 0; font-size: 12px; color: #667085; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; }
.legend i.user { background: #2563eb; }
.legend i.bot { background: #eef1f5; border: 1px solid #d7dce3; }
.legend i.ack { background: #fff7e6; border: 1px dashed #e0b25a; }
.pass > h2 { margin-top: 34px; }
.case-card { background: #fff; border: 1px solid #e4e7ec; border-radius: 14px; padding: 18px; margin: 14px 0 18px; box-shadow: 0 1px 2px rgba(16, 24, 40, .04); }
.case-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.case-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 600; font-size: 14px; }
.case-title { margin-left: 8px; color: #475467; font-size: 13px; }
.case-meta { display: flex; flex-wrap: wrap; gap: 5px 18px; margin-top: 8px; font-size: 12px; color: #667085; }
.round-strip { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 0; }
.round-chip { font-size: 11px; padding: 2px 9px; border-radius: 999px; }
.turn-list { background: #fafbfc; border: 1px solid #eef0f3; border-radius: 12px; padding: 16px; margin-top: 12px; }
.turn { padding-top: 16px; margin-top: 16px; border-top: 1px dashed #e4e7ec; }
.turn:first-child { padding-top: 0; margin-top: 0; border-top: 0; }
.turn-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 10px; font-size: 12px; color: #667085; }
.turn-title { font-weight: 600; color: #344054; }
.turn-note { background: #fff; border: 1px solid #f0d9d9; color: #7a271a; border-radius: 8px; padding: 6px 10px; font-size: 12px; margin-bottom: 10px; }
.turn-note b { margin-right: 6px; }
.turn-note .evidence { display: block; color: #98403a; margin-top: 2px; }
.chat { display: flex; flex-direction: column; gap: 10px; }
.msg { max-width: 82%; display: flex; flex-direction: column; }
.msg.user { align-self: flex-end; align-items: flex-end; }
.msg.bot { align-self: flex-start; align-items: flex-start; }
.bubble { padding: 10px 14px; border-radius: 16px; font-size: 14px; line-height: 1.65; word-break: break-word; }
.msg.user .bubble { background: #2563eb; color: #fff; border-bottom-right-radius: 5px; }
.msg.bot .bubble { background: #eef1f5; color: #1f2329; border-bottom-left-radius: 5px; }
.msg.ack .bubble { background: #fff7e6; border: 1px dashed #e0b25a; }
.msg.reminder .bubble { background: #eef7ff; border: 1px solid #cfe6ff; }
.msg.greeting .bubble { background: #f6f4ff; border: 1px solid #e3ddff; }
.msg-meta { margin: 4px 3px 0; font-size: 10px; color: #98a2b3; }
.chip { display: inline-block; font-size: 11px; padding: 1px 8px; border-radius: 999px; background: #f2f4f7; color: #475467; }
.chip-setup { background: #f4f3ff; color: #5b21b6; }
.chip-ack { background: #fff7e6; color: #a15c00; }
.chip-raw { background: #fef3f2; color: #b42318; }
.status-pass { background: #e8f7ee; color: #137a3f; }
.status-fail { background: #fdeceb; color: #b42318; }
.status-manual { background: #fff4e5; color: #a15c00; }
.status-blocked { background: #f3f0ef; color: #7a4a3a; }
.status-unstable { background: #f3ecff; color: #5b21b6; }
.status-notrun { background: #f2f4f7; color: #667085; }
.empty { margin: 0; padding: 10px 0; color: #98a2b3; font-size: 13px; }
</style>
</head>
<body>
<div class="wrap">
<header class="page-head">
<div class="eyebrow">呼入机器人 · 文本评测</div>
<h1>评测报告</h1>
<div class="sub">
<span>run_id：<code>${escapeHtml(state.run_id || path.basename(runDir))}</code></span>
<span>机器人：<code>${escapeHtml(state.robot_id || '')}</code></span>
<span>状态：<b>${escapeHtml(state.status || '未知')}</b></span>
</div>
<div class="sub">
<span>评测集：${escapeHtml(title || dataset.file || '未找到')}</span>
<span>时间：${escapeHtml(fmtTime(state.created_at))} → ${escapeHtml(fmtTime(state.updated_at))}</span>
</div>
<div class="options">repeat=${escapeHtml(options.repeat || 1)} · 目标轮次=${escapeHtml(options.target_round || '-')} · 范围=${escapeHtml(scopeText)} · 通知=${escapeHtml(options.notify || '-')}</div>
</header>
<section class="card">
<h2 style="margin: 0 0 10px;">轮次总览</h2>
<table>
<thead><tr><th>遍次</th><th>轮次</th><th>参与</th><th>通过</th><th>失败</th><th>待人工</th><th>阻塞</th><th>重放不稳定</th><th>未执行</th><th>耗时</th></tr></thead>
<tbody>${renderStatsRowsHtml() || '<tr><td colspan="10" class="empty">暂无执行记录。</td></tr>'}</tbody>
</table>
</section>
<div class="legend"><span><i class="user"></i>用户</span><span><i class="bot"></i>机器人正式回复</span><span><i class="ack"></i>承接语</span></div>
${passSections || '<p class="empty">还没有执行记录。</p>'}
</div>
</body>
</html>`;

const outFile = path.resolve(arg('out', path.join(runDir, 'report.md')));
fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8');

const htmlFile = path.resolve(arg('out-html', path.join(path.dirname(outFile), 'report.html')));
fs.writeFileSync(htmlFile, `${html}\n`, 'utf8');

console.log(JSON.stringify({ ok: true, report: outFile, report_html: htmlFile, cases: allCases.length, problems: problems.length }, null, 2));
