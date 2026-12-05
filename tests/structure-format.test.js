// 本地结构化的单元测试：只动换行和分点编号，不改字。

const test = require('node:test');
const assert = require('node:assert/strict');
const { formatStructure, splitFieldLine } = require('../src/lib/structure-format.js');

const G = String.fromCharCode(0xFEFF);

test('标题之间补一个空行：##、###、#### 都算标题', () => {
  const input = '## 场景\n进入条件：x\n### 步骤1\n动作：RESPOND。\n#### 步骤2\n结束：END';
  assert.equal(
    formatStructure(input),
    '## 场景\n进入条件：x\n\n### 步骤1\n动作：RESPOND。\n\n#### 步骤2\n结束：END',
  );
});

test('一级标题 # 也算标题', () => {
  assert.equal(formatStructure('# 总览\n内容\n## 细节\n内容'), '# 总览\n内容\n\n## 细节\n内容');
});

test('标题之间多余的空行收成一个，开头和结尾的空行去掉', () => {
  const input = '\n\n### a\n\n\n\n#### b\n\n\n';
  assert.equal(formatStructure(input), '### a\n\n#### b');
});

test('标题紧挨着标题时中间补空行', () => {
  assert.equal(formatStructure('### a\n#### b'), '### a\n\n#### b');
});

test('五个及以上的 # 不算标题，原样保留', () => {
  assert.equal(formatStructure('##### a\n### b'), '##### a\n\n### b');
});

test('字段后面挤在一行的分点拆成多行', () => {
  assert.equal(
    formatStructure('### a\n进入条件：1. 门店明确 2. 门店不明确'),
    '### a\n进入条件：\n1. 门店明确\n2. 门店不明确',
  );
});

test('分点编号统一成 1. 2. 3.', () => {
  assert.equal(
    formatStructure('### a\n进入条件：\n1、门店明确\n2．门店不明确'),
    '### a\n进入条件：\n1.门店明确\n2.门店不明确',
  );
});

test('分行挤在一起的分点也拆开并统一编号', () => {
  assert.equal(
    formatStructure('### a\n动作：1、走A 2、走B 3、走C'),
    '### a\n动作：\n1.走A\n2.走B\n3.走C',
  );
});

test('分点前面还有话时，那句话留在标题行', () => {
  assert.equal(
    formatStructure('### a\n注意：先说一句 1. 甲 2. 乙'),
    '### a\n注意：先说一句\n1. 甲\n2. 乙',
  );
});

test('没有分点的字段保持同一行', () => {
  assert.equal(formatStructure('### a\n动作：RESPOND。\n话术引用：S01、S02'), '### a\n动作：RESPOND。\n话术引用：S01、S02');
});

test('小数、日期、很长的句子不当作分点', () => {
  const input = '### a\n金额 1.5万，比例 2.0%\n招商、集团总部招聘和电话咨询不要求先确认门店：按顺序判断，不得跳步。';
  assert.equal(formatStructure(input), input);
});

test('变量原样保留，拆行也不动它', () => {
  const input = `### a\n进入条件：1. 或 ${G}\${13778}${G}已有值 2. 没提门店`;
  assert.equal(
    formatStructure(input),
    `### a\n进入条件：\n1. 或 ${G}\${13778}${G}已有值\n2. 没提门店`,
  );
});

test('其余文字一个都不改（标点、空格、错别字都保留）', () => {
  const input = '### a\n普通一段话，有标点；也有 空格。\n进入条件：1.甲；2.乙；';
  assert.equal(
    formatStructure(input),
    '### a\n普通一段话，有标点；也有 空格。\n进入条件：\n1.甲；\n2.乙；',
  );
});

test('已经符合规则的文本再排一遍不变', () => {
  const input = '### a\n进入条件：\n1. 甲\n2. 乙\n\n#### b\n动作：RESPOND';
  assert.equal(formatStructure(input), input);
  assert.equal(formatStructure(formatStructure(input)), input);
});

test('Windows 换行和 BOM 也能处理', () => {
  const input = `﻿### a\r\n进入条件：x\r\n#### b\r\n结束：END\r\n`;
  assert.equal(formatStructure(input), '### a\n进入条件：x\n\n#### b\n结束：END');
});

test('空文本得到空串', () => {
  assert.equal(formatStructure(''), '');
  assert.equal(formatStructure(null), '');
  assert.equal(formatStructure(undefined), '');
});

test('splitFieldLine：不是字段、没有分点时返回 null', () => {
  assert.equal(splitFieldLine('普通一段话'), null);
  assert.equal(splitFieldLine('动作：RESPOND。'), null);
  assert.equal(splitFieldLine('金额：1.5万'), null);
});

test('本地排版后的文本能通过格式检查', () => {
  const { checkFormat } = require('../src/lib/format-rules.js');
  const input = '## 场景\n进入条件：1.甲 2.乙\n### 步骤\n动作：1、走A 2、走B\n#### 结束\n结束：END';
  const formatted = formatStructure(input);
  assert.deepEqual(checkFormat(formatted), []);
});
