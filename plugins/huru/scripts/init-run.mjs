#!/usr/bin/env node
// 初始化一次评测运行：建目录、复制评测集、写 run.json。
// 用法：
//   node scripts/init-run.mjs --dataset <path> --robot <id> --repeat 1 --target-round 4 --scope '{"mode":"all"}' --notify failure_only

import fs from 'node:fs';
import path from 'node:path';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] !== undefined) return process.argv[index + 1];
  return fallback;
}

function isoLocal(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const absolute = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function runId(robot) {
  const date = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${robot || 'robot'}`;
}

const datasetPath = arg('dataset');
const robot = String(arg('robot', '')).trim();
if (!datasetPath) {
  console.error('缺少 --dataset');
  process.exit(2);
}
if (!robot) {
  console.error('缺少 --robot');
  process.exit(2);
}

const absoluteDataset = path.resolve(datasetPath);
if (!fs.existsSync(absoluteDataset)) {
  console.error(`评测集不存在：${absoluteDataset}`);
  process.exit(2);
}

let dataset;
try {
  dataset = JSON.parse(fs.readFileSync(absoluteDataset, 'utf8'));
} catch (error) {
  console.error(`评测集不是合法 JSON：${error.message}`);
  process.exit(2);
}

const repeat = Math.max(1, Number(arg('repeat', '1')) || 1);
const maxTurns = Math.max(
  0,
  ...(Array.isArray(dataset.cases) ? dataset.cases.map((item) => (Array.isArray(item.turns) ? item.turns.length : 0)) : [0]),
);
const targetRound = Math.max(1, Math.min(Number(arg('target-round', String(maxTurns || 1))) || maxTurns || 1, maxTurns || 1));
const notify = String(arg('notify', 'failure_only'));
if (!['every_round', 'failure_only', 'off'].includes(notify)) {
  console.error('--notify 只能是 every_round / failure_only / off');
  process.exit(2);
}

let scope;
try {
  scope = JSON.parse(arg('scope', '{"mode":"all"}'));
} catch (error) {
  console.error(`--scope 不是合法 JSON：${error.message}`);
  process.exit(2);
}
if (!scope || !['all', 'scenes', 'failed'].includes(scope.mode)) {
  console.error('--scope.mode 只能是 all / scenes / failed');
  process.exit(2);
}

const projectRoot = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const base = fs.existsSync(path.join(projectRoot, '03-测试记录'))
  ? path.join(projectRoot, '03-测试记录', '评测运行')
  : path.join(projectRoot, '.eval');
const id = arg('run-id', runId(robot));
const outDir = path.resolve(arg('out', path.join(base, id)));
fs.mkdirSync(outDir, { recursive: true });

const copiedDataset = path.join(outDir, 'dataset.json');
fs.copyFileSync(absoluteDataset, copiedDataset);

const now = isoLocal();
const state = {
  schema_version: '1.0',
  run_id: id,
  created_at: now,
  updated_at: now,
  robot_id: robot,
  dataset: {
    path: absoluteDataset,
    schema_version: dataset.schema_version || null,
    case_count: Array.isArray(dataset.cases) ? dataset.cases.length : 0,
    copied_to: copiedDataset,
  },
  options: { repeat, target_round: targetRound, scope, notify },
  config_fingerprint: null,
  status: 'prepared',
  current: { pass: 1, round: 0 },
  passes: [],
  warnings: [],
};

const stateFile = path.join(outDir, 'run.json');
fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      run_id: id,
      out_dir: outDir,
      run_json: stateFile,
      dataset: copiedDataset,
      repeat,
      target_round: targetRound,
      max_turns: maxTurns,
      scope,
      notify,
    },
    null,
    2,
  ),
);
