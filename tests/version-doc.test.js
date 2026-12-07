// 版本文档：生成 / 解析 / 落盘。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const load = () => import('../tools/lib/version-doc.mjs');

test('生成再解析：元信息和字段原样往返，空字段不写小节', async () => {
  const { buildDoc, parseDoc } = await load();
  const doc = buildDoc({
    robot: '10303',
    scene: '门店信息查询',
    sceneId: 123456,
    time: '2026-12-05T19:40:12+08:00',
    kind: 'push',
    note: '重排步骤 2',
    fields: [
      { label: '场景名称', text: '门店信息查询' },
      { label: '处理流程', text: '### 步骤1\n进入条件：x' },
      { label: '场景知识', text: '' },
    ],
  });

  assert.match(doc, /^---\nrobot: 10303\n/);
  assert.match(doc, /empty: 场景知识/);
  assert.doesNotMatch(doc, /## 场景知识/);

  const parsed = parseDoc(doc);
  assert.equal(parsed.meta.robot, '10303');
  assert.equal(parsed.meta.scene, '门店信息查询');
  assert.equal(parsed.meta.sceneId, '123456');
  assert.equal(parsed.meta.kind, 'push');
  assert.equal(parsed.meta.note, '重排步骤 2');
  assert.equal(parsed.fields['场景名称'], '门店信息查询');
  assert.equal(parsed.fields['处理流程'], '### 步骤1\n进入条件：x');
  assert.equal(parsed.fields['场景知识'], undefined);
});

test('字段里有多级标题和空行，解析不会截断', async () => {
  const { buildDoc, parseDoc } = await load();
  const text = '### 步骤1\n\n进入条件：已确认\n\n#### 子步骤\n1. a\n2. b';
  const doc = buildDoc({
    robot: '1',
    scene: 'S',
    sceneId: 1,
    time: 't',
    kind: 'pull',
    note: '',
    fields: [{ label: '处理流程', text }],
  });
  const parsed = parseDoc(doc);
  assert.equal(parsed.fields['处理流程'], text);
});

test('给了字段名清单时，正文里的 ## 标题不会被当成新字段', async () => {
  const { buildDoc, parseDoc } = await load();
  const text = '## 场景说明\n- 这是正文\n\n## 处理流程话术\n\n### [S01]\n话术1：你好';
  const doc = buildDoc({
    robot: '10312',
    scene: '测试一',
    sceneId: 1,
    time: 't',
    kind: 'pull',
    note: '',
    fields: [{ label: '场景知识', text }],
  });
  const parsed = parseDoc(doc, ['场景名称', '场景知识', '处理流程', '完成条件']);
  assert.equal(parsed.fields['场景知识'], text);
  assert.equal(parsed.fields['场景说明'], undefined);
  assert.equal(parsed.fields['处理流程话术'], undefined);
});

test('正文里的 ## 标题和字段小节重名时不会截断正文', async () => {
  const { buildDoc, parseDoc } = await load();
  const labels = ['场景名称', '场景知识', '处理流程', '完成条件'];
  const knowledge = '## 完成条件\n1. 已确认用户没有其他问题\n\n## 场景知识库\n内容\n\n### [S01]\n话术1：你好';
  const doc = buildDoc({
    robot: '10312',
    scene: '测试一',
    sceneId: 1,
    time: 't',
    kind: 'pull',
    note: '',
    labels,
    fields: [
      { label: '场景知识', text: knowledge },
      { label: '完成条件', text: '真正的完成条件' },
    ],
  });
  const parsed = parseDoc(doc, labels);
  assert.equal(parsed.fields['场景知识'], knowledge, '正文里的「## 完成条件」不应该把场景知识截断');
  assert.equal(parsed.fields['完成条件'], '真正的完成条件');
  // 只转义重名的那一行；### 和不重名的 ## 标题原样写
  const zwsp = String.fromCharCode(0x200b);
  assert.equal(doc.split(zwsp).length - 1, 1);
  assert.ok(doc.includes('### [S01]'));
  assert.ok(doc.includes('## 场景知识库'));
  // 再生成一次不叠加转义
  const again = buildDoc({
    robot: '10312',
    scene: '测试一',
    sceneId: 1,
    time: 't',
    kind: 'pull',
    note: '',
    labels,
    fields: [{ label: '场景知识', text: parsed.fields['场景知识'] }],
  });
  assert.equal(parseDoc(again, labels).fields['场景知识'], knowledge);
});

test('不传字段名清单时正文原样写，不加转义', async () => {
  const { buildDoc } = await load();
  const text = '## 完成条件\n1. 已确认\n\n### 步骤1';
  const doc = buildDoc({ robot: '1', scene: 'S', sceneId: 1, time: 't', kind: 'pull', note: '', fields: [{ label: '场景知识', text }] });
  assert.ok(doc.includes(text));
  assert.equal(doc.includes(String.fromCharCode(0x200b)), false);
});

test('场景名里的非法文件名字符会被替换', async () => {
  const { sanitizeSegment, versionDir } = await load();
  assert.equal(sanitizeSegment('门店/信息:查询'), '门店_信息_查询');
  assert.equal(sanitizeSegment(''), '未命名');
  const dir = versionDir('E:/tmp', '10303', '门店查询');
  assert.ok(dir.endsWith(path.join('10303', '门店查询')));
});

test('写版本：目录自动创建，同一秒不覆盖', async () => {
  const { buildDoc, writeVersion, latestVersion, versionDir } = await load();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-version-'));
  const dir = versionDir(home, '10303', '门店查询');
  const date = new Date(2026, 11, 5, 19, 40, 12);
  const make = (text) =>
    buildDoc({ robot: '10303', scene: '门店查询', sceneId: 1, time: 't', kind: 'pull', note: '', fields: [{ label: '处理流程', text }] });

  const first = writeVersion(dir, date, make('first'));
  const second = writeVersion(dir, date, make('second'));
  assert.notEqual(first, second);
  assert.match(fs.readFileSync(first, 'utf8'), /first/);
  assert.match(fs.readFileSync(second, 'utf8'), /second/);

  const latest = latestVersion(dir);
  assert.equal(latest.name, path.basename(second));
  assert.equal(latest.fields['处理流程'], 'second');
});

test('latestVersion：空目录返回 null', async () => {
  const { latestVersion } = await load();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'huru-version-empty-'));
  assert.equal(latestVersion(path.join(home, 'none')), null);
});

test('按字段拉取的快照在元信息里记一行 fields，解析后能读回来', async () => {
  const { buildDoc, parseDoc } = await load();
  const doc = buildDoc({
    robot: '1',
    scene: 'S',
    sceneId: 1,
    time: 't',
    kind: 'pull',
    note: '拉取页面当前内容（只含：处理流程）',
    only: ['处理流程'],
    fields: [{ label: '处理流程', text: '步骤1' }],
  });
  assert.match(doc, /^fields: 处理流程$/m);
  const parsed = parseDoc(doc, ['处理流程']);
  assert.equal(parsed.meta.fields, '处理流程');
  assert.equal(parsed.fields['处理流程'], '步骤1');

  const full = buildDoc({ robot: '1', scene: 'S', sceneId: 1, time: 't', kind: 'pull', note: '', fields: [{ label: '处理流程', text: '步骤1' }] });
  assert.doesNotMatch(full, /^fields:/m);
});
