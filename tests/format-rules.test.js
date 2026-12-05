// 结构化格式规则的单元测试。规则见 .agent/SPEC.md「结构化规则」。

const test = require('node:test');
const assert = require('node:assert/strict');
const { RULES, checkFormat } = require('../src/lib/format-rules.js');

const GOOD = [
  '### 步骤1：确定门店与分流电话',
  '进入条件：进入本场景即执行本步骤；',
  '招商、集团总部招聘和电话咨询不要求先确认门店。按顺序判断，不得跳步。',
  '动作：RESPOND。',
  '话术引用：S01',
  '成功分支：',
  '1. 门店明确，不追问',
  '2. 门店不明确，追问一次',
  '失败分支：转人工',
  '结束：END',
  '',
  '#### 步骤2：追问门店',
  '进入条件：',
  '1. 未确认门店',
  '2. 用户不说门店',
  '动作：COLLECT',
].join('\n');

const rulesOf = (problems) => problems.map((problem) => problem.rule);

test('符合规则的文本没有违规', () => {
  assert.deepEqual(checkFormat(GOOD), []);
});

test('空文本和只有空白的文本没有违规', () => {
  assert.deepEqual(checkFormat(''), []);
  assert.deepEqual(checkFormat('  \n\n '), []);
  assert.deepEqual(checkFormat(null), []);
  assert.deepEqual(checkFormat(undefined), []);
});

test('块标题前面没有空行', () => {
  const problems = checkFormat('### a\n#### b');
  assert.deepEqual(problems, [{ line: 2, rule: 'BLOCK_GAP', message: '标题之间要空一行' }]);
});

test('块之间空了两行以上', () => {
  const problems = checkFormat('### a\n\n\n#### b');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].line, 4);
  assert.equal(problems[0].rule, 'BLOCK_GAP');
  assert.match(problems[0].message, /只空一行/);
});

test('第一个块之前有内容', () => {
  const problems = checkFormat('前言\n### a');
  assert.deepEqual(problems, [{ line: 1, rule: 'FIRST_BLOCK', message: '文本从第一个标题开始，前面不能有内容' }]);
});

test('开头留了空行', () => {
  const problems = checkFormat('\n\n### a');
  assert.equal(problems.length, 1, '开头的多个空行只报一次');
  assert.equal(problems[0].line, 1);
  assert.equal(problems[0].rule, 'FIRST_BLOCK');
});

test('块标题后面没有文字', () => {
  const problems = checkFormat('### \n进入条件：x');
  assert.deepEqual(rulesOf(problems), ['HEADING_TEXT']);
  assert.equal(problems[0].line, 1);
});

test('块标题用 #、##、###、####，五个及以上的 # 不算', () => {
  for (const line of ['# a', '## a', '### a', '#### a']) {
    assert.deepEqual(checkFormat(`${line}\n进入条件：x`), [], line);
  }
  for (const line of ['##### a', '###### a']) {
    const problems = checkFormat(`${line}\n进入条件：x`);
    assert.deepEqual(rulesOf(problems), ['HEADING_LEVEL'], line);
  }
});

test('正文里的 # 不算块标题', () => {
  assert.deepEqual(checkFormat('### a\n颜色 #fff 和 C#'), []);
});

test('字段后面有分点却挤在一行', () => {
  const cases = [
    '进入条件：1. 门店明确 2. 门店不明确',
    '进入条件：1、门店明确',
    '动作：RESPOND。1. 走 A',
    '成功分支：门店明确，1. 不追问',
  ];
  for (const line of cases) {
    const problems = checkFormat(`### a\n${line}`);
    assert.deepEqual(rulesOf(problems), ['FIELD_POINTS'], line);
    assert.equal(problems[0].line, 2, line);
  }
});

test('字段标题独占一行、分点各自换行时不算违规', () => {
  assert.deepEqual(checkFormat('### a\n进入条件：\n1. 门店明确\n2. 门店不明确'), []);
});

test('没有分点的字段保持同一行不算违规', () => {
  assert.deepEqual(checkFormat('### a\n动作：RESPOND。\n话术引用：S01、S02'), []);
});

test('分点编号统一写成 1. 2. 3.', () => {
  const problems = checkFormat('### a\n进入条件：\n1、门店明确\n2．门店不明确\n3. 门店未知');
  assert.deepEqual(problems.map((p) => [p.line, p.rule]), [[3, 'POINT_NUMBER'], [4, 'POINT_NUMBER']]);
  assert.match(problems[0].message, /1、.*1\./);
  assert.match(problems[1].message, /2．.*2\./);
});

test('数字加小数点不是分点', () => {
  assert.deepEqual(checkFormat('### a\n金额 1.5万，比例 2.0%'), []);
  assert.deepEqual(checkFormat('### a\n1、2、3 都要做'), []);
});

test('很长的句子带冒号不算字段', () => {
  const line = '招商、集团总部招聘和电话咨询不要求先确认门店：按顺序判断，不得跳步。';
  assert.deepEqual(checkFormat(`### a\n${line}`), []);
});

test('行号按换行算，CRLF 和 CR 都算一行', () => {
  assert.deepEqual(checkFormat('### a\r\n\r\n#### b'), []);
  const problems = checkFormat('### a\r\n进入条件：1.x\r\n动作：RESPOND');
  assert.deepEqual(problems.map((p) => p.line), [2]);
  assert.deepEqual(checkFormat('### a\r#### b').map((p) => [p.line, p.rule]), [[2, 'BLOCK_GAP']]);
});

test('第一个块标题前面不重复报「块标题前面要空一行」', () => {
  assert.deepEqual(rulesOf(checkFormat('前言\n### a')), ['FIRST_BLOCK']);
  assert.deepEqual(rulesOf(checkFormat('\n\n### a')), ['FIRST_BLOCK']);
});

test('文件开头的 BOM 不算内容', () => {
  assert.deepEqual(checkFormat(`﻿${GOOD}`), []);
});

test('一处文本可以同时报出多种违规', () => {
  const problems = checkFormat('##### 标题\n进入条件：1.x\n#### b');
  assert.deepEqual(rulesOf(problems), ['HEADING_LEVEL', 'FIELD_POINTS', 'BLOCK_GAP']);
});

test('规则清单里每条规则都有名字', () => {
  for (const [key, name] of Object.entries(RULES)) {
    assert.equal(typeof name, 'string');
    assert.ok(name.length > 0, key);
  }
  assert.ok(Object.isFrozen(RULES));
});
