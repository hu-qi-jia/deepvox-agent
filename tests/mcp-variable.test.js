// 变量（知识管理 → 变量）的纯函数：新建 / 编辑前的校验、接口形态规整。

const test = require('node:test');
const assert = require('node:assert/strict');

const V = require('../src/lib/mcp-variable.js');

test('prepare：新建变量的必填、上限和字符集', () => {
  const ok = V.prepare({ code: 'device_name', name: '设备名称', varType: '字符' });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.variable, {
    enName: 'device_name',
    cnName: '设备名称',
    description: '',
    varType: 1,
    mapFieldName: '',
    relatedEntitySwitch: 0,
  });

  assert.deepEqual(V.prepare({ name: '设备名称', varType: 1 }).problems, ['code 不能为空']);
  assert.deepEqual(V.prepare({ code: 'a', varType: 1 }).problems, ['变量名称不能为空']);
  assert.deepEqual(V.prepare({ code: 'a', name: '设备名称' }).problems, ['变量类型不能为空（字符 或 数值）']);

  const long = V.prepare({ code: 'a'.repeat(21), name: 'b'.repeat(21), description: 'c'.repeat(51), varType: 2 });
  assert.equal(long.problems.length, 3);
  assert.match(long.problems[0], /code 最多 20 个字符，现在 21 个/);
  assert.match(long.problems[1], /变量名称最多 20 个字符，现在 21 个/);
  assert.match(long.problems[2], /描述最多 50 个字符，现在 51 个/);
  assert.equal(long.variable, null);

  assert.match(V.prepare({ code: '设备', name: 'x', varType: 1 }).problems[0], /code 只能包含英文字母/);
  assert.match(V.prepare({ code: 'a b', name: 'x', varType: 1 }).problems[0], /code 只能包含英文字母/);
  // 页面允许的符号（整串超过 20 字，分两段各不超过上限）。
  assert.equal(V.prepare({ code: "a!@#$%^&*_+=[]{}|;:'", name: 'x', varType: 1 }).problems.length, 0);
  assert.equal(V.prepare({ code: 'a,./<>?`~', name: 'x', varType: 1 }).problems.length, 0);
});

test('prepare：变量类型认数字和中文名；映射参数和关联实体按页面规则校验', () => {
  assert.equal(V.prepare({ code: 'a', name: 'x', varType: 2 }).variable.varType, 2);
  assert.equal(V.prepare({ code: 'a', name: 'x', varType: '数值' }).variable.varType, 2);
  assert.match(V.prepare({ code: 'a', name: 'x', varType: '布尔' }).problems[0], /变量类型只能是 字符（1）或 数值（2）/);

  assert.equal(V.prepare({ code: 'a', name: 'x', varType: 1, mapFieldName: 'deviceName' }).problems.length, 0);
  assert.match(V.prepare({ code: 'a', name: 'x', varType: 1, mapFieldName: '设备' }).problems[0], /映射参数只能包含英文、数字和特殊符号/);
  assert.match(V.prepare({ code: 'a', name: 'x', varType: 1, mapFieldName: 'a'.repeat(21) }).problems[0], /映射参数最多 20 个字符/);

  assert.deepEqual(V.prepare({ code: 'a', name: 'x', varType: 1, relatedEntitySwitch: true, entityId: 12 }).variable, {
    enName: 'a',
    cnName: 'x',
    description: '',
    varType: 1,
    mapFieldName: '',
    relatedEntitySwitch: 1,
    entityId: 12,
  });
  assert.deepEqual(V.prepare({ code: 'a', name: 'x', varType: 1, relatedEntitySwitch: '是' }).problems, ['打开关联实体后必须选择实体（entityId）']);
  assert.match(V.prepare({ code: 'a', name: 'x', varType: 1, relatedEntitySwitch: '也许' }).problems[0], /关联实体只能是 开 或 关/);
  // 关着的时候带了 entityId 也不发。
  assert.equal('entityId' in V.prepare({ code: 'a', name: 'x', varType: 1, entityId: 12 }).variable, false);
});

test('prepare：编辑时没传的字段沿用现值，code 不能改', () => {
  const current = { id: 7, enName: 'device_name', cnName: '设备名称', description: '旧描述', varType: 1, mapFieldName: 'dev', relatedEntitySwitch: 0, presetType: 2 };
  const same = V.prepare({ name: '设备名称（新）' }, current);
  assert.deepEqual(same.problems, []);
  assert.deepEqual(same.variable, {
    enName: 'device_name',
    cnName: '设备名称（新）',
    description: '旧描述',
    varType: 1,
    mapFieldName: 'dev',
    relatedEntitySwitch: 0,
  });
  // 传了相同的 code 不算改。
  assert.deepEqual(V.prepare({ code: 'device_name', name: 'x' }, current).problems, []);
  assert.deepEqual(V.prepare({ code: 'other', name: 'x' }, current).problems, ['编辑时不能改 code（要换 code 请新建一个变量）']);
  // 清空描述和映射参数：传空串算「给了」；沿用规则只对没传生效。
  assert.equal(V.prepare({ description: '', mapFieldName: '' }, current).variable.description, '');
  assert.equal(V.prepare({ description: '', mapFieldName: '' }, current).variable.mapFieldName, '');
  // 必填字段传空串是错误，不是「沿用」。
  assert.deepEqual(V.prepare({ name: '' }, current).problems, ['变量名称不能为空']);
  assert.deepEqual(V.prepare({ code: '' }, current).problems, ['code 不能为空']);
});

test('prepare：系统预设变量不能改 code 和变量类型', () => {
  const preset = { id: 1, enName: 'entered_scene', cnName: '进入场景', varType: 1, presetType: 1 };
  assert.deepEqual(V.prepare({ name: '进入场景' }, preset).problems, []);
  assert.deepEqual(V.prepare({ code: 'x', name: 'y' }, preset).problems, ['系统预设变量的 code 不能改']);
  assert.deepEqual(V.prepare({ name: 'y', varType: 2 }, preset).problems, ['系统预设变量的变量类型不能改']);
});

test('normalizeItem：接口返回的两种字段名都认；sameVariable 只比可写字段', () => {
  const fromList = V.normalizeItem({ id: 7, enName: 'device_name', cnName: '设备名称', varType: 2, relatedEntitySwitch: 1, entityId: 3, presetType: 2 });
  assert.equal(fromList.code, 'device_name');
  assert.equal(fromList.name, '设备名称');
  assert.equal(fromList.varTypeLabel, '数值');
  assert.equal(fromList.relatedEntitySwitch, true);

  const fromQuery = V.normalizeItem({ id: 7, code: 'device_name', name: '设备名称', valueType: 'NUMBER' });
  assert.equal(fromQuery.code, 'device_name');
  assert.equal(fromQuery.name, '设备名称');
  assert.equal(fromQuery.varType, null);

  const base = { id: 7, enName: 'a', cnName: 'x', varType: 1, presetType: 2 };
  assert.equal(V.sameVariable(base, { ...base, id: 9, presetType: 1 }), true);
  assert.equal(V.sameVariable(base, { ...base, cnName: 'y' }), false);
  assert.equal(V.sameVariable(base, { ...base, relatedEntitySwitch: 0, entityId: null }), true);
});
