// 标签 / 列表类字段的文本格式、解析与校验（纯函数）。

const test = require('node:test');
const assert = require('node:assert/strict');

const list = require('../src/lib/mcp-list.js');

const CRITERIA = { label: '完成条件', max: 40, minItems: 1, maxItems: 6 };
const RED_LINES = { label: '场景红线', max: 30, minItems: 0, maxItems: 6 };
const GROUPS = { label: '转人工条件', max: 40, maxGroups: 5, minConditions: 1, maxConditions: 10 };
const EXAMPLES = { label: '意图调教', max: 100, maxItems: 10 };

test('list：一行一条，去掉首尾空格，空行丢掉', () => {
  assert.equal(list.listToText(['第一条', '第二条']), '第一条\n第二条');
  assert.equal(list.listToText(undefined), '');
  assert.deepEqual(list.textToList(' 第一条 \r\n\r\n第二条\n\n'), ['第一条', '第二条']);
  assert.deepEqual(list.textToList(''), []);
  assert.deepEqual(list.textToList(null), []);
});

test('转人工方式：名字 ↔ 数字', () => {
  assert.equal(list.transferType(10).label, '默认全局');
  assert.equal(list.transferType('0').label, '客服');
  assert.equal(list.transferType(7), null);
  assert.equal(list.transferType(''), null);
  assert.equal(list.transferTypeByLabel(' IVR ').value, 3);
  assert.equal(list.transferTypeByLabel('ivr'), null);
  assert.equal(list.isListKind('list'), true);
  assert.equal(list.isListKind('groups'), true);
  assert.equal(list.isListKind('examples'), true);
  assert.equal(list.isListKind('rich'), false);
});

test('normalizeGroups：缺省补齐，和页面自己的规整一致', () => {
  assert.deepEqual(list.normalizeGroups([{ conditions: ['a'], transferType: 10 }]), [
    { transferType: 10, transferTargetId: null, conditions: ['a'] },
  ]);
  assert.deepEqual(list.normalizeGroups([{ conditions: ['a'], transferType: '0', transferTargetId: 123 }]), [
    { transferType: 0, transferTargetId: '123', conditions: ['a'] },
  ]);
  // 默认路由 / 默认全局不带转接对象；方式缺省按默认全局
  assert.deepEqual(list.normalizeGroups([{ conditions: [], transferType: 2, transferTargetId: '9' }]), [
    { transferType: 2, transferTargetId: null, conditions: [] },
  ]);
  assert.deepEqual(list.normalizeGroups([{ conditions: ['x'] }]), [
    { transferType: 10, transferTargetId: null, conditions: ['x'] },
  ]);
  assert.deepEqual(list.normalizeGroups(undefined), []);
  assert.deepEqual(list.normalizeGroups([null, 'x']), []);
});

test('groupsToText：方式、带名字的转接对象、只有 id 的转接对象', () => {
  const groups = [
    { conditions: ['用户明确要求转人工', '连续两次听不懂'], transferType: 10 },
    { conditions: ['投诉'], transferType: 0, transferTargetId: '12345' },
    { conditions: ['找售后'], transferType: 1, transferTargetId: '77' },
  ];
  const names = { 0: { 12345: '张三' }, 1: {} };
  const text = list.groupsToText(groups, (type, id) => (names[type] && names[type][id]) || '');
  assert.equal(
    text,
    [
      '### 条件组 1：默认全局',
      '条件：用户明确要求转人工',
      '条件：连续两次听不懂',
      '',
      '### 条件组 2：客服 张三（12345）',
      '条件：投诉',
      '',
      '### 条件组 3：客服组 77',
      '条件：找售后',
    ].join('\n'),
  );
  assert.equal(list.groupsToText([], () => ''), '');
  assert.equal(list.groupsToText(undefined), '');
});

test('textToGroups：解析组、条件和转接对象', () => {
  const text = [
    '### 条件组 1：默认全局',
    '条件：用户明确要求转人工',
    '',
    '### 条件组 2：客服 张三（12345）',
    '条件：投诉',
    '条件：找人工',
    '',
    '### 条件组 3：客服组 77',
    '条件：找售后',
    '',
    '### 条件组 4：IVR 总机',
    '条件：按 0',
  ].join('\n');
  const parsed = list.textToGroups(text);
  assert.equal(parsed.error, '');
  assert.deepEqual(parsed.groups, [
    { transferType: '默认全局', targetName: '', targetId: '', conditions: ['用户明确要求转人工'] },
    { transferType: '客服', targetName: '张三', targetId: '12345', conditions: ['投诉', '找人工'] },
    { transferType: '客服组', targetName: '', targetId: '77', conditions: ['找售后'] },
    { transferType: 'IVR', targetName: '总机', targetId: '', conditions: ['按 0'] },
  ]);
  assert.deepEqual(list.textToGroups(''), { groups: [], error: '' });
  assert.deepEqual(list.textToGroups('   \n\n'), { groups: [], error: '' });
});

test('groupsToText → textToGroups 往返不丢内容', () => {
  const groups = [
    { conditions: ['a', 'b'], transferType: 10 },
    { conditions: ['c'], transferType: 3, transferTargetId: '900' },
  ];
  const parsed = list.textToGroups(list.groupsToText(groups, () => '总机'));
  assert.equal(parsed.error, '');
  assert.equal(parsed.groups[0].transferType, '默认全局');
  assert.deepEqual(parsed.groups[0].conditions, ['a', 'b']);
  assert.equal(parsed.groups[1].transferType, 'IVR');
  assert.equal(parsed.groups[1].targetName, '总机');
  assert.equal(parsed.groups[1].targetId, '900');
});

test('textToGroups：看不懂的行直接报错', () => {
  assert.match(list.textToGroups('条件：没有组头').error, /前面没有「### 条件组/);
  assert.match(list.textToGroups('### 条件组 1：默认全局\n随便写一行').error, /第 2 行看不懂/);
  assert.match(list.textToGroups('### 条件组 1：机器人').error, /转人工方式「机器人」不认识/);
  assert.match(list.textToGroups('### 条件组 1：默认全局 123').error, /不需要写转接对象/);
  assert.match(list.textToGroups('### 条件组 1：客服').error, /后面要写转接对象/);
  assert.match(list.textToGroups('### 条件组 1：IVR').error, /后面要写转接对象/);
  // 括号里不是数字：整段当名字，解析不拦，换 id 时由内容脚本报「没有叫这个名字的」
  const named = list.textToGroups('### 条件组 1：客服 张三（abc）');
  assert.equal(named.error, '');
  assert.equal(named.groups[0].targetName, '张三（abc）');
  assert.equal(named.groups[0].targetId, '');
});

test('意图调教：正文格式与解析', () => {
  const examples = [
    { input: '我想买豆浆机', intent: 'scene_1', reason: '表达购买意图' },
    { input: '机器坏了', intent: 'scene_2', reason: '故障报修' },
  ];
  const text = list.examplesToText(examples, (id) => ({ scene_1: '机型推荐', scene_2: '' })[id] || '');
  assert.equal(
    text,
    [
      '### 示例 1',
      '用户输入：我想买豆浆机',
      '命中场景：机型推荐',
      '原因：表达购买意图',
      '',
      '### 示例 2',
      '用户输入：机器坏了',
      '命中场景：scene_2',
      '原因：故障报修',
    ].join('\n'),
  );
  const parsed = list.textToExamples(text);
  assert.equal(parsed.error, '');
  assert.deepEqual(parsed.examples, [
    { input: '我想买豆浆机', intent: '机型推荐', reason: '表达购买意图' },
    { input: '机器坏了', intent: 'scene_2', reason: '故障报修' },
  ]);
  assert.deepEqual(list.textToExamples(''), { examples: [], error: '' });
  assert.match(list.textToExamples('用户输入：没有示例头').error, /前面没有「### 示例/);
  assert.match(list.textToExamples('### 示例 1\n随便写').error, /第 2 行看不懂/);
  assert.deepEqual(list.normalizeExamples([{ input: 'a', intent: 12, reason: null }]), [
    { input: 'a', intent: '12', reason: '' },
  ]);
});

test('checkList：条数和每条字数', () => {
  const count = (value) => String(value).length;
  assert.equal(list.checkList(CRITERIA, ['一条'], count), '');
  assert.equal(list.checkList(CRITERIA, [], count), '完成条件：至少写一条');
  assert.equal(list.checkList(CRITERIA, ['a', 'b', 'c', 'd', 'e', 'f', 'g'], count), '完成条件：最多 6 条，现在 7 条');
  assert.equal(list.checkList(CRITERIA, ['x'.repeat(41)], count), '完成条件：第 1 条 41/40 超出上限');
  assert.equal(list.checkList(RED_LINES, [], count), '', '红线可以 0 条');
  assert.equal(list.checkList(RED_LINES, ['x'.repeat(31)], count), '场景红线：第 1 条 31/30 超出上限');
});

test('checkGroups：组数、每组条数、每条字数、转接对象', () => {
  const count = (value) => String(value).length;
  const group = (conditions, transferType, transferTargetId) => ({ conditions, transferType, transferTargetId });
  assert.equal(list.checkGroups(GROUPS, [group(['a'], 10, null)], count), '');
  assert.equal(list.checkGroups(GROUPS, [], count), '');
  assert.equal(
    list.checkGroups(GROUPS, new Array(6).fill(group(['a'], 10, null)), count),
    '转人工条件：最多 5 个条件组，现在 6 个',
  );
  assert.equal(list.checkGroups(GROUPS, [group([], 10, null)], count), '转人工条件：第 1 组至少需要 1 条条件');
  assert.equal(
    list.checkGroups(GROUPS, [group(new Array(11).fill('a'), 10, null)], count),
    '转人工条件：第 1 组最多 10 条条件，现在 11 条',
  );
  assert.equal(list.checkGroups(GROUPS, [group(['a', 'x'.repeat(41)], 10, null)], count), '转人工条件：第 1 组第 2 条 41/40 超出上限');
  assert.equal(list.checkGroups(GROUPS, [group(['a'], 0, '')], count), '转人工条件：第 1 组选了「客服」，但没有转接对象');
  assert.equal(list.checkGroups(GROUPS, [group(['a'], 9, null)], count), '转人工条件：第 1 组的转人工方式不认识');
});

test('checkExamples：条数、三项齐全、每项字数', () => {
  const ok = { input: 'a', intent: 'scene_1', reason: 'r' };
  assert.equal(list.checkExamples(EXAMPLES, [ok]), '');
  assert.equal(list.checkExamples(EXAMPLES, []), '');
  assert.equal(list.checkExamples(EXAMPLES, new Array(11).fill(ok)), '意图调教：最多 10 条示例，现在 11 条');
  assert.equal(list.checkExamples(EXAMPLES, [{ ...ok, input: '' }]), '意图调教：第 1 条示例缺少用户输入');
  assert.equal(list.checkExamples(EXAMPLES, [{ ...ok, intent: '' }]), '意图调教：第 1 条示例缺少命中场景');
  assert.equal(list.checkExamples(EXAMPLES, [{ ...ok, reason: ' ' }]), '意图调教：第 1 条示例缺少原因（发布前检查要求填写）');
  assert.equal(list.checkExamples(EXAMPLES, [{ ...ok, input: 'x'.repeat(101) }]), '意图调教：第 1 条示例用户输入 101/100 超出上限');
  assert.equal(list.checkExamples(EXAMPLES, [{ ...ok, reason: 'x'.repeat(101) }]), '意图调教：第 1 条示例原因 101/100 超出上限');
});

test('sameGroups：接口省掉 null 键、键顺序不同也算一致', () => {
  const a = [{ conditions: ['x'], transferType: 10 }];
  const b = [{ transferType: '10', transferTargetId: null, conditions: ['x'] }];
  assert.equal(list.sameGroups(a, b), true);
  assert.equal(list.sameGroups(a, [{ conditions: ['y'], transferType: 10 }]), false);
  assert.equal(list.sameGroups(undefined, []), true);
});

// ---- 固定承接组、开关 ----

const fixed = [
  { groupId: 'general', name: '通用对话承接', purpose: '用户补充或说明情况时使用。', phrases: ['您说的情况我了解了。', '请稍等一下。'] },
  { groupId: 'after-sales', name: '售后承接', purpose: '用户提到售后时使用。', phrases: ['售后问题我帮您记下。'] },
];

test('固定承接组：接口形态 → 正文 → 接口形态，往返一致', () => {
  const text = list.fixedGroupsToText(fixed);
  assert.equal(
    text,
    '### 承接组 1：general 通用对话承接\n用途：用户补充或说明情况时使用。\n话术：您说的情况我了解了。\n话术：请稍等一下。\n\n### 承接组 2：after-sales 售后承接\n用途：用户提到售后时使用。\n话术：售后问题我帮您记下。',
  );
  const parsed = list.textToFixedGroups(text);
  assert.equal(parsed.error, '');
  assert.deepEqual(parsed.groups, fixed);
  assert.equal(list.checkFixedGroups({ label: '固定承接组' }, parsed.groups), '');
  assert.equal(list.sameFixedGroups(fixed, parsed.groups), true);
});

test('固定承接组：解析是严格的，看不懂的行直接报错', () => {
  assert.match(list.textToFixedGroups('用途：没有组头').error, /第 1 行前面没有/);
  assert.match(list.textToFixedGroups('### 承接组 1：general 通用\n随便一行').error, /第 2 行看不懂/);
  assert.match(list.textToFixedGroups('### 承接组 1：').error, /要写成「### 承接组 N：组ID 组名称」/);
  assert.deepEqual(list.textToFixedGroups('').groups, []);
  assert.deepEqual(list.normalizeFixedGroups(null), []);
});

test('固定承接组：按页面规则校验', () => {
  const check = (groups) => list.checkFixedGroups({ label: '固定承接组' }, groups);
  const general = (over = {}) => ({ groupId: 'general', name: '通用对话承接', purpose: '通用', phrases: ['好的。'], ...over });
  const other = (id, name) => ({ groupId: id, name, purpose: 'x', phrases: ['y'] });
  assert.equal(check([]), '固定承接组：至少保留一个固定承接组');
  assert.equal(check([general(), other('g2', '第二组'), other('g3', '第三组'), other('g4', '第四组')]), '');
  assert.match(check([general({ groupId: 'g1' })]), /必须保留唯一一个组 ID 为 general/);
  assert.match(check([general(), general({ groupId: 'g2' })]), /组名称「通用对话承接」重复了/);
  assert.match(check([general(), { groupId: 'general', name: '另一个', purpose: 'x', phrases: ['y'] }]), /组 ID「general」重复了/);
  assert.match(check([general({ name: '' })]), /缺少组名称/);
  assert.match(check([general({ name: '名'.repeat(21) })]), /组名称最多 20 个字符/);
  assert.match(check([general({ purpose: ' ' })]), /缺少用途说明/);
  assert.match(check([general({ phrases: [] })]), /至少保留一条固定话术/);
  assert.match(check([general({ phrases: ['  '] })]), /第 1 条固定话术是空的/);
  assert.match(check([general({ phrases: ['话'.repeat(21)] })]), /第 1 条固定话术最多 20 个字符/);
  const many = [general()];
  for (let i = 1; i < 256; i += 1) many.push(other(`g${i}`, `组${i}`));
  assert.match(check(many), /最多 255 个固定承接组/);
});

test('开关：开 / 关、是 / 否、true / false、1 / 0 都认，其余返回 null', () => {
  for (const on of ['开', '是', 'true', 'TRUE', '1', '启用', true]) assert.equal(list.switchValue(on), true);
  for (const off of ['关', '否', 'false', '0', '停用', false]) assert.equal(list.switchValue(off), false);
  for (const bad of ['', '也许', null, undefined, 2]) assert.equal(list.switchValue(bad), null);
  assert.equal(list.isListKind('fixedGroups'), true);
  assert.equal(list.isListKind('slots'), true);
  assert.equal(list.isListKind('switch'), true);
});

// ---- 场景级转人工方式、采集变量 ----

test('转人工方式：单个方式 → 正文；带对象时写名字和 id', () => {
  const names = (type, id) => (String(id) === '12345' ? '张三' : '');
  assert.equal(list.transferToText(10, null), '默认全局');
  assert.equal(list.transferToText(undefined, undefined), '默认全局');
  assert.equal(list.transferToText(2, null), '默认路由');
  assert.equal(list.transferToText(0, 12345, names), '客服 张三（12345）');
  assert.equal(list.transferToText(1, 77), '客服组 77');
  assert.equal(list.transferToText(3, 900, () => ''), 'IVR 900');
  assert.deepEqual(list.parseTransfer('客服 张三（12345）'), { label: '客服', name: '张三', id: '12345' });
  assert.match(list.parseTransfer('机器人').error, /转人工方式「机器人」不认识/);
  assert.equal(list.sameTransferTarget(null, null), true);
  assert.equal(list.sameTransferTarget(undefined, ''), true);
  assert.equal(list.sameTransferTarget(12345, '12345'), true);
  assert.equal(list.sameTransferTarget(12345, '77'), false);
});

test('采集变量：接口形态 → 正文 → 接口形态，往返一致', () => {
  const slots = [
    { variableId: 13778, required: true, collectMode: false, extractDesc: '识别设备', collectDesc: '追问型号', positiveExamples: ['豆浆机'], negativeExamples: ['坏了'] },
    { variableId: 13779, required: false, collectMode: true, extractDesc: '', collectDesc: '', positiveExamples: [], negativeExamples: [] },
  ];
  const text = list.slotsToText(slots, (id) => (String(id) === '13778' ? '设备名称' : ''));
  assert.equal(
    text,
    '### 采集变量 1：设备名称（13778）\n是否必填：是\n分段采集：否\n提取说明：识别设备\n收集策略：追问型号\n正例：豆浆机\n反例：坏了\n\n### 采集变量 2：13779\n是否必填：否\n分段采集：是',
  );
  const parsed = list.textToSlots(text);
  assert.equal(parsed.error, '');
  assert.equal(parsed.slots[0].variableId, '13778');
  assert.equal(parsed.slots[0].variableRef, '设备名称');
  assert.equal(parsed.slots[1].variableId, '13779');
  assert.equal(list.checkSlots({ label: '采集变量' }, parsed.slots), '');
  assert.equal(list.sameSlots(slots, parsed.slots), true);
});

test('采集变量：解析严格，按页面规则校验', () => {
  assert.match(list.textToSlots('是否必填：是').error, /第 1 行前面没有/);
  assert.match(list.textToSlots('### 采集变量 1：').error, /要写成「### 采集变量 N：变量名称或 id」/);
  assert.match(list.textToSlots('### 采集变量 1：设备\n随便一行').error, /第 2 行看不懂/);
  assert.match(list.textToSlots('### 采集变量 1：设备\n是否必填：也许').error, /第 2 行只能填 是 或 否/);
  assert.deepEqual(list.textToSlots('').slots, []);
  assert.deepEqual(list.normalizeSlots(null), []);
  const check = (slot) => list.checkSlots({ label: '采集变量' }, [{ variableId: '1', ...slot }]);
  assert.match(list.checkSlots({ label: '采集变量' }, [{ variableId: '' }]), /第 1 项没有绑定变量/);
  assert.match(check({ extractDesc: '说'.repeat(201) }), /提取说明最多 200 个字符/);
  assert.match(check({ collectDesc: '说'.repeat(301) }), /收集策略最多 300 个字符/);
  assert.match(check({ positiveExamples: ['例'.repeat(51)] }), /第 1 条正例最多 50 个字符/);
  assert.match(check({ negativeExamples: [' '] }), /第 1 条反例是空的/);
});
