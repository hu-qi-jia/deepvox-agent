// 变量标记 ↔ {{变量名}} 互转与字数计数的单元测试。

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  countText,
  extractTokenIds,
  buildMaps,
  toDisplay,
  fromDisplay,
  listTokens,
} = require('../src/lib/value-codec.js');

const G = '\uFEFF';
const VARS = [
  { id: '13778', name: '门店名称' },
  { id: '99', name: '门店编号' },
];
const token = (id) => `${G}\${${id}}${G}`;

test('countText：对照页面实测——2847 字符、6 个变量，页面显示 2805', () => {
  const value = '字'.repeat(2787) + Array.from({ length: 6 }, () => token('13778')).join('');
  assert.equal(value.length, 2847);
  assert.equal(countText(value), 2805);
});

test('countText：没有变量时等于字符数，空值按空串', () => {
  assert.equal(countText('普通文本\n第二行'), 8);
  assert.equal(countText(''), 0);
  assert.equal(countText(null), 0);
  assert.equal(countText(undefined), 0);
});

test('countText：每个变量标记按 1 个字计，两侧保护字符各计 1 个字', () => {
  assert.equal(countText(token('7')), 3);
  assert.equal(countText(token('13778')), 3);
  assert.equal(countText(token('-5')), 3);
  assert.equal(countText(`a${G}\${1}${G}b`), 5);
});

test('countText：形似但不是标记的文本不参与', () => {
  assert.equal(countText('$ {1} ${abc} ${} $1 {1}'), 23);
});

test('extractTokenIds：去重并保持首次出现的顺序', () => {
  assert.deepEqual(extractTokenIds(`${token('5')}x${token('3')}y${token('5')}`), ['5', '3']);
  assert.deepEqual(extractTokenIds('没有变量'), []);
});

test('buildMaps：名称为空的用 id 顶上，重复 id 只取第一个，非数字 id 忽略', () => {
  const maps = buildMaps([
    { id: '1', name: '甲' },
    { id: '1', name: '乙' },
    { id: '2', name: '' },
    { id: 'abc', name: '丙' },
    null,
  ]);
  assert.deepEqual(maps.nameById, { 1: '甲', 2: '2' });
  assert.deepEqual(maps.idByName, { 甲: '1', 2: '2' });
  assert.deepEqual([...maps.ids], ['1', '2']);
});

test('buildMaps：非数组输入得到空表', () => {
  const maps = buildMaps(undefined);
  assert.deepEqual(maps.nameById, {});
  assert.equal(maps.ids.size, 0);
});

test('toDisplay：变量显示成 {{名称}}，保护字符消失，其余逐字不变', () => {
  const value = `或 ${token('13778')}已有值；\n第二行`;
  assert.equal(toDisplay(value, VARS), '或 {{门店名称}}已有值；\n第二行');
});

test('toDisplay：没有保护字符的标记也能转换', () => {
  assert.equal(toDisplay('a${13778}b', VARS), 'a{{门店名称}}b');
});

test('toDisplay：名称未知时显示成 {{id}}', () => {
  assert.equal(toDisplay(token('13778'), []), '{{13778}}');
  assert.equal(toDisplay(token('13778'), [{ id: '13778', name: '' }]), '{{13778}}');
});

test('toDisplay：文本里残留的保护字符被清掉', () => {
  assert.equal(toDisplay(`a${G}b${G}`, VARS), 'ab');
});

test('toDisplay：空值得到空串', () => {
  assert.equal(toDisplay('', VARS), '');
  assert.equal(toDisplay(null, VARS), '');
});

test('fromDisplay：{{名称}} 还原成带保护字符的标记', () => {
  const { value, unknown } = fromDisplay('或 {{门店名称}}已有值', VARS);
  assert.equal(value, `或 ${token('13778')}已有值`);
  assert.deepEqual(unknown, []);
});

test('fromDisplay：变量清单里有这个 id（名称为空）时，{{id}} 按 id 还原', () => {
  assert.equal(fromDisplay('{{13778}}', [{ id: '13778', name: '' }]).value, token('13778'));
});

test('fromDisplay：变量清单里没有这个 id 时，{{数字}} 也当未知变量处理', () => {
  assert.deepEqual(fromDisplay('{{13778}}', []), { value: '{{13778}}', unknown: ['13778'] });
});

test('fromDisplay：未知 {{xxx}} 保持原样并记入 unknown（去重）', () => {
  const { value, unknown } = fromDisplay('{{甲}} 和 {{乙}} 和 {{甲}}', VARS);
  assert.equal(value, '{{甲}} 和 {{乙}} 和 {{甲}}');
  assert.deepEqual(unknown, ['甲', '乙']);
});

test('fromDisplay：名称两侧的空格可以接受', () => {
  assert.equal(fromDisplay('{{ 门店名称 }}', VARS).value, token('13778'));
});

test('fromDisplay：不跨行匹配', () => {
  const { value, unknown } = fromDisplay('{{甲\n乙}}', VARS);
  assert.equal(value, '{{甲\n乙}}');
  assert.deepEqual(unknown, []);
});

test('fromDisplay：清除残留的保护字符', () => {
  assert.equal(fromDisplay(`a${G}b`, VARS).value, 'ab');
});

test('fromDisplay：花括号不是成对的双花括号时不动', () => {
  const { value, unknown } = fromDisplay('{花括号} { {甲} }', VARS);
  assert.equal(value, '{花括号} { {甲} }');
  assert.deepEqual(unknown, []);
});

test('往返：字段值 → 显示文本 → 字段值，完全一致', () => {
  const value = [
    '### 步骤1：确定门店',
    `或 ${token('13778')}已有值；`,
    `${token('13778')}${token('99')}连续两个变量`,
    '',
    '纯文本 {花括号} 和 ${不是标记}',
  ].join('\n');
  const display = toDisplay(value, VARS);
  assert.equal(
    display,
    ['### 步骤1：确定门店', '或 {{门店名称}}已有值；', '{{门店名称}}{{门店编号}}连续两个变量', '', '纯文本 {花括号} 和 ${不是标记}'].join('\n'),
  );
  assert.deepEqual(fromDisplay(display, VARS), { value, unknown: [] });
});

test('往返：显示文本 → 字段值 → 显示文本，完全一致', () => {
  const display = '第一行\n{{门店名称}} 和 {{未知变量}}\n';
  const { value, unknown } = fromDisplay(display, VARS);
  assert.deepEqual(unknown, ['未知变量']);
  assert.equal(toDisplay(value, VARS), display);
});

test('listTokens：列出每个标记及其两侧的保护字符', () => {
  assert.deepEqual(listTokens(`a${token('1')}b\${2}c${G}\${3}`), [
    { id: '1', pre: G, post: G },
    { id: '2', pre: '', post: '' },
    { id: '3', pre: G, post: '' },
  ]);
});

test('fromDisplay：沿用原值里每个变量标记两侧的保护字符，往返后逐字一致', () => {
  const original = `或 ${token('13778')}已有值；写入\${13778}，再写${G}\${13778}`;
  const display = toDisplay(original, VARS);
  assert.deepEqual(fromDisplay(display, VARS, original), { value: original, unknown: [] });
});

test('fromDisplay：原值里没有的变量次数（新加的）两侧都带保护字符', () => {
  const original = `写入\${13778}`;
  const { value } = fromDisplay('写入{{门店名称}}，又写{{门店名称}}', VARS, original);
  assert.equal(value, `写入\${13778}，又写${token('13778')}`);
});

test('fromDisplay：不给原值时每个变量都带完整的保护字符', () => {
  assert.equal(fromDisplay('{{门店名称}}', VARS).value, token('13778'));
});

test('对照真实页面：2847 字符、6 个变量、9 个保护字符的内容，往返后字数不变', () => {
  // 真实值里 3 个变量两侧都有保护字符，3 个只有一侧
  const tokens = [
    token('13778'),
    token('13778'),
    token('13778'),
    `${G}\${13778}`,
    `\${13778}${G}`,
    `${G}\${13778}`,
  ];
  const original = tokens.join('') + '字'.repeat(2790);
  assert.equal(original.length, 2847);
  assert.equal(countText(original), 2805);

  const display = toDisplay(original, VARS);
  assert.deepEqual(fromDisplay(display, VARS, original), { value: original, unknown: [] });
  // 不给原值的话，写回的值会凭空多出 3 个看不见的字符
  assert.equal(countText(fromDisplay(display, VARS).value), 2808);
});
