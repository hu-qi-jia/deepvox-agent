#!/usr/bin/env node
// 校验评测集是否满足 eval-run 的最低要求。
// 用法：node scripts/validate-dataset.mjs <dataset.json>

import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/validate-dataset.mjs <dataset.json>');
  process.exit(2);
}

let data;
try {
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error(`读不了评测集 ${file}：${error.message}`);
  process.exit(2);
}

const errors = [];
const warnings = [];
const push = (list, code, message, where) => list.push({ code, message, where: where || '' });

if (!data || typeof data !== 'object') {
  push(errors, 'ROOT', '评测集根对象不是 JSON 对象');
} else {
  const version = String(data.schema_version || '');
  if (!/^2\./.test(version)) push(errors, 'SCHEMA', `schema_version 应为 2.x，实际是「${version || '(空)'}」`);
  if (!data.dataset || typeof data.dataset !== 'object') push(errors, 'DATASET', '缺少 dataset 对象');
  else {
    if (!data.dataset.id) push(errors, 'DATASET_ID', 'dataset.id 不能为空');
    if (!data.dataset.name) push(warnings, 'DATASET_NAME', 'dataset.name 为空');
  }
  if (!Array.isArray(data.cases) || !data.cases.length) push(errors, 'CASES', 'cases 必须是非空数组');
  if (!Array.isArray(data.sources)) push(warnings, 'SOURCES', 'sources 不是数组');
}

// 覆盖点（可选）：顶层 coverage_points + 每条用例的 coverage。
// 不带 coverage_points 的评测集不受影响：用例上的 coverage 只给 warning，不判 error。
const coverageIds = new Set();
const hasCoveragePoints = Boolean(data && typeof data === 'object' && Array.isArray(data.coverage_points));
if (data && typeof data === 'object' && data.coverage_points !== undefined) {
  if (!hasCoveragePoints) {
    push(errors, 'COVERAGE_POINTS', 'coverage_points 必须是数组');
  } else {
    for (const [pointIndex, point] of data.coverage_points.entries()) {
      const where = `coverage_points[${pointIndex}]`;
      if (!point || typeof point !== 'object') {
        push(errors, 'COVERAGE_POINT', '覆盖点不是对象', where);
        continue;
      }
      const id = String(point.id || '').trim();
      if (!id) push(errors, 'COVERAGE_POINT_ID', '覆盖点 id 不能为空', where);
      else if (coverageIds.has(id)) push(errors, 'COVERAGE_POINT_DUP', `覆盖点 id 重复：${id}`, where);
      else coverageIds.add(id);
      for (const field of ['scene', 'trigger', 'expected']) {
        if (!point[field]) push(warnings, 'COVERAGE_POINT_FIELD', `覆盖点缺少 ${field}`, where);
      }
    }
  }
}

const seenCaseIds = new Set();
for (const [caseIndex, item] of (Array.isArray(data.cases) ? data.cases : []).entries()) {
  const where = `cases[${caseIndex}]`;
  if (!item || typeof item !== 'object') {
    push(errors, 'CASE_OBJECT', '用例不是对象', where);
    continue;
  }
  const caseId = String(item.case_id || '').trim();
  if (!caseId) push(errors, 'CASE_ID', 'case_id 不能为空', where);
  else if (seenCaseIds.has(caseId)) push(errors, 'CASE_ID_DUP', `case_id 重复：${caseId}`, where);
  else seenCaseIds.add(caseId);

  if (item.coverage !== undefined) {
    const ids = Array.isArray(item.coverage) ? item.coverage : null;
    const valid = Boolean(ids) && ids.every((id) => typeof id === 'string' && id.trim());
    if (!valid) {
      if (hasCoveragePoints) push(errors, 'COVERAGE', 'coverage 必须是覆盖点 id 字符串数组', where);
      else push(warnings, 'COVERAGE', 'coverage 不是覆盖点 id 数组，已忽略（顶层没有 coverage_points）', where);
    } else if (!hasCoveragePoints) {
      push(warnings, 'COVERAGE_ORPHAN', '用例标了 coverage，但顶层没有 coverage_points，无法核对', where);
    } else {
      for (const id of ids) {
        if (!coverageIds.has(id.trim())) push(errors, 'COVERAGE_REF', `coverage 引用了不存在的覆盖点：${id}`, where);
      }
    }
  }
  if (!item.title) push(warnings, 'CASE_TITLE', 'title 为空', where);
  if (!item.scene) push(warnings, 'CASE_SCENE', 'scene 为空', where);
  if (!Array.isArray(item.turns) || !item.turns.length) {
    push(errors, 'CASE_TURNS', 'turns 必须是非空数组', where);
    continue;
  }

  const turns = item.turns;
  if (item.conversation && Array.isArray(item.conversation.expected_scene_path)) {
    if (item.conversation.expected_scene_path.length !== turns.length) {
      push(errors, 'SCENE_PATH_LEN', `expected_scene_path 长度 ${item.conversation.expected_scene_path.length} 与 turns 长度 ${turns.length} 不一致`, where);
    }
  }

  for (const [turnIndex, turn] of turns.entries()) {
    const turnWhere = `${where}.turns[${turnIndex}]`;
    if (!turn || typeof turn !== 'object') {
      push(errors, 'TURN_OBJECT', '轮次不是对象', turnWhere);
      continue;
    }
    if (!turn.turn_id) push(errors, 'TURN_ID', 'turn_id 不能为空', turnWhere);
    if (typeof turn.user_input !== 'string' || !turn.user_input.trim()) {
      push(errors, 'TURN_INPUT', 'user_input 不能为空', turnWhere);
    }
    if (turn.setup_only === true) continue;
    const hasExpectation =
      (Array.isArray(turn.required_points) && turn.required_points.length > 0) ||
      (Array.isArray(turn.forbidden_points) && turn.forbidden_points.length > 0) ||
      (Array.isArray(turn.required_literal) && turn.required_literal.length > 0) ||
      !!turn.expected_action ||
      !!turn.expected_scene ||
      (Array.isArray(turn.critical_checkpoints) && turn.critical_checkpoints.length > 0);
    if (!hasExpectation) {
      push(errors, 'TURN_EXPECTATION', '非 setup 轮缺少逐轮预期（required_points / forbidden_points / expected_action / expected_scene / critical_checkpoints / required_literal）', turnWhere);
    }
  }

  if (!Array.isArray(item.result_criteria) || !item.result_criteria.length) {
    push(warnings, 'RESULT_CRITERIA', '缺少用例级 result_criteria；eval-expect 应补齐', where);
  }
  if (!Array.isArray(item.process_criteria) || !item.process_criteria.length) {
    push(warnings, 'PROCESS_CRITERIA', '缺少用例级 process_criteria；eval-expect 应补齐', where);
  }
}

const result = {
  ok: errors.length === 0,
  file,
  schema_version: data.schema_version,
  cases: Array.isArray(data.cases) ? data.cases.length : 0,
  errors,
  warnings,
};

console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exit(1);
