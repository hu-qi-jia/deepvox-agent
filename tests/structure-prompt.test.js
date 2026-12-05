// 「一键结构化」纯函数的单元测试：提示词、清理模型输出、核对变量。

const test = require('node:test');
const assert = require('node:assert/strict');
const { SYSTEM_PROMPT, SYSTEM_PROMPT_GENERAL, SYSTEM_PROMPT_FLOW, buildMessages, cleanModelOutput, compareVariables } = require('../src/lib/structure-prompt.js');

test('通用规则和处理流程模板是两个提示词：模板在通用规则后面追加', () => {
  assert.ok(SYSTEM_PROMPT_FLOW.startsWith(SYSTEM_PROMPT_GENERAL));
  assert.match(SYSTEM_PROMPT_FLOW, /处理流程模板/);
  assert.doesNotMatch(SYSTEM_PROMPT_GENERAL, /处理流程模板/);
  assert.match(SYSTEM_PROMPT_GENERAL, /适用于任何文本/);
  assert.match(SYSTEM_PROMPT_GENERAL, /\{\{变量名\}\}/);
});

test('buildMessages：template 为 flow 用模板，其他用通用规则', () => {
  assert.equal(buildMessages('x', { template: 'flow' })[0].content, SYSTEM_PROMPT_FLOW);
  assert.equal(buildMessages('x')[0].content, SYSTEM_PROMPT_GENERAL);
  assert.equal(buildMessages('x', { template: 'other' })[0].content, SYSTEM_PROMPT_GENERAL);
  assert.equal(buildMessages('x', { template: 'flow' })[1].content, 'x');
});

test('消息有两条：规则在 system，原文原样在 user', () => {
  const text = '### 步骤1\n进入条件：1.a 2.b\n{{门店名称}}';
  const messages = buildMessages(text);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[0].content, SYSTEM_PROMPT_GENERAL, '默认用通用规则');
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[1].content, text);
});

test('规则里写明了：不改字、块之间空一行、分点换行、编号 1.、变量原样保留', () => {
  assert.match(SYSTEM_PROMPT, /不改字/);
  assert.match(SYSTEM_PROMPT, /#、##、###、####/);
  assert.match(SYSTEM_PROMPT, /恰好空一行/);
  assert.match(SYSTEM_PROMPT, /标题独占一行/);
  assert.match(SYSTEM_PROMPT, /1\. 2\. 3\./);
  assert.match(SYSTEM_PROMPT, /\{\{变量名\}\}/);
  assert.match(SYSTEM_PROMPT, /只输出整理后的文本本身/);
});

test('提示词里有业务规则和 few-shot 示例', () => {
  assert.match(SYSTEM_PROMPT, /处理流程由若干「处理步骤」组成/);
  assert.match(SYSTEM_PROMPT, /不属于任何步骤/);
  assert.match(SYSTEM_PROMPT, /执行指令：RESPOND/);
  assert.match(SYSTEM_PROMPT, /失败分支：型号或容量不在知识清单内/);
  assert.match(SYSTEM_PROMPT, /示例——输入/);
  assert.match(SYSTEM_PROMPT, /示例——输出/);
  assert.match(SYSTEM_PROMPT, /不要并入步骤/);
});

test('规则不替使用者固定字段名和顺序', () => {
  assert.match(SYSTEM_PROMPT, /以原文为准/);
  assert.match(SYSTEM_PROMPT, /不补「无」/);
});

test('原文为空时也能拼出消息', () => {
  assert.equal(buildMessages('')[1].content, '');
  assert.equal(buildMessages(null)[1].content, '');
});

test('清理输出：去掉整段包着的代码块标记', () => {
  assert.equal(cleanModelOutput('```\n### a\n进入条件：x\n```'), '### a\n进入条件：x');
  assert.equal(cleanModelOutput('```text\n### a\n```'), '### a');
  assert.equal(cleanModelOutput('```markdown\n### a\n```\n'), '### a');
});

test('清理输出：去掉前后的空行，统一换行符', () => {
  assert.equal(cleanModelOutput('\n\n### a\n\n\n'), '### a');
  assert.equal(cleanModelOutput('### a\r\n进入条件：x\r\n'), '### a\n进入条件：x');
});

test('清理输出：正文里的代码块标记不动', () => {
  const text = '### a\n进入条件：\n```\n示例\n```\n动作：RESPOND';
  assert.equal(cleanModelOutput(text), text);
});

test('清理输出：空值得到空串', () => {
  assert.equal(cleanModelOutput(''), '');
  assert.equal(cleanModelOutput(null), '');
  assert.equal(cleanModelOutput(undefined), '');
});

test('核对变量：名称和次数都一样时通过', () => {
  const original = '或 {{门店名称}} 已有值，{{门店名称}} 再说一遍，{{进线次数}} 次';
  const result = '或 {{门店名称}} 已有值，\n{{门店名称}} 再说一遍，\n{{进线次数}} 次';
  assert.deepEqual(compareVariables(original, result), { same: true, missing: [], added: [] });
});

test('核对变量：没有变量时也通过', () => {
  assert.deepEqual(compareVariables('### a', '### a\n动作：RESPOND'), { same: true, missing: [], added: [] });
});

test('核对变量：少了变量', () => {
  const result = compareVariables('{{门店名称}} 和 {{进线次数}}', '{{门店名称}}');
  assert.equal(result.same, false);
  assert.deepEqual(result.missing, ['进线次数']);
  assert.deepEqual(result.added, []);
});

test('核对变量：多了变量', () => {
  const result = compareVariables('{{门店名称}}', '{{门店名称}} 和 {{进线次数}}');
  assert.equal(result.same, false);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.added, ['进线次数']);
});

test('核对变量：次数变了也算出入，按差的次数列出', () => {
  const fewer = compareVariables('{{门店名称}} {{门店名称}}', '{{门店名称}}');
  assert.deepEqual(fewer.missing, ['门店名称']);
  const more = compareVariables('{{门店名称}}', '{{门店名称}} {{门店名称}} {{门店名称}}');
  assert.deepEqual(more.added, ['门店名称', '门店名称']);
});

test('核对变量：换了名字算一少一多', () => {
  const result = compareVariables('{{门店名称}}', '{{门店名}}');
  assert.equal(result.same, false);
  assert.deepEqual(result.missing, ['门店名称']);
  assert.deepEqual(result.added, ['门店名']);
});

test('核对变量：空值不炸', () => {
  assert.deepEqual(compareVariables(null, undefined), { same: true, missing: [], added: [] });
});
