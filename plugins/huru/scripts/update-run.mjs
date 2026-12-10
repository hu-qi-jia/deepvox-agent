#!/usr/bin/env node
// 更新 run.json：
//   node scripts/update-run.mjs merge <run.json> <patch.json>
//   node scripts/update-run.mjs append-round <run.json> <round.json>
//   node scripts/update-run.mjs set-status <run.json> <status>

import fs from 'node:fs';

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

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function merge(target, patch) {
  if (!isObject(patch)) return patch;
  const out = isObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isObject(value) ? merge(out[key], value) : value;
  }
  return out;
}

const command = process.argv[2];
const runFile = process.argv[3];
if (!command || !runFile) {
  console.error('用法：update-run.mjs <merge|append-round|set-status> <run.json> [参数]');
  process.exit(2);
}
if (!fs.existsSync(runFile)) {
  console.error(`run.json 不存在：${runFile}`);
  process.exit(2);
}

const state = readJson(runFile);

if (command === 'merge') {
  const patchFile = process.argv[4];
  if (!patchFile || !fs.existsSync(patchFile)) {
    console.error('merge 需要 patch.json');
    process.exit(2);
  }
  const next = merge(state, readJson(patchFile));
  next.updated_at = isoLocal();
  writeJson(runFile, next);
  console.log(JSON.stringify({ ok: true, run_json: runFile, status: next.status }, null, 2));
} else if (command === 'append-round') {
  const roundFile = process.argv[4];
  if (!roundFile || !fs.existsSync(roundFile)) {
    console.error('append-round 需要 round.json');
    process.exit(2);
  }
  const round = readJson(roundFile);
  const passNo = Number(round.pass) || 1;
  const roundNo = Number(round.round);
  if (!roundNo) {
    console.error('round.json 缺少 round');
    process.exit(2);
  }
  const next = merge(state, {});
  next.passes = Array.isArray(next.passes) ? next.passes : [];
  let pass = next.passes.find((item) => Number(item.pass) === passNo);
  if (!pass) {
    pass = { pass: passNo, started_at: round.started_at || isoLocal(), rounds: [] };
    next.passes.push(pass);
    next.passes.sort((a, b) => Number(a.pass) - Number(b.pass));
  }
  pass.rounds = Array.isArray(pass.rounds) ? pass.rounds : [];
  const index = pass.rounds.findIndex((item) => Number(item.round) === roundNo);
  const entry = { ...round, pass: passNo, round: roundNo };
  if (index >= 0) pass.rounds[index] = entry;
  else pass.rounds.push(entry);
  pass.rounds.sort((a, b) => Number(a.round) - Number(b.round));
  next.current = { pass: passNo, round: roundNo };
  next.updated_at = isoLocal();
  writeJson(runFile, next);
  console.log(JSON.stringify({ ok: true, run_json: runFile, pass: passNo, round: roundNo, cases: Array.isArray(round.cases) ? round.cases.length : 0 }, null, 2));
} else if (command === 'set-status') {
  const status = String(process.argv[4] || '').trim();
  if (!status) {
    console.error('set-status 需要状态值');
    process.exit(2);
  }
  const next = merge(state, { status });
  next.updated_at = isoLocal();
  writeJson(runFile, next);
  console.log(JSON.stringify({ ok: true, run_json: runFile, status }, null, 2));
} else {
  console.error(`不认识的命令：${command}`);
  process.exit(2);
}
