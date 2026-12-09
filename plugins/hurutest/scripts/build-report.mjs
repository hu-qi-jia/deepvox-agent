#!/usr/bin/env node
// 从 run.json 生成 Markdown 评测报告。
// 用法：node scripts/build-report.mjs <run.json> [--out <report.md>]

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

const outFile = path.resolve(arg('out', path.join(runDir, 'report.md')));
fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8');
console.log(JSON.stringify({ ok: true, report: outFile, cases: allCases.length, problems: problems.length }, null, 2));
