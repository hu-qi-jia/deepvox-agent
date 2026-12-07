// 第二步：在测试场景「测试1」上试写（跨场景走接口），再在全局配置上做一次原样写回。
const fs = require('node:fs');

const brief = (r) =>
  JSON.stringify({
    ok: r.ok,
    verified: r.verified,
    rowVersion: r.rowVersion,
    rowVersionAfter: r.rowVersionAfter,
    error: r.error,
    warning: r.warning,
    results: r.results,
    version: r.version,
    beforeVersion: r.beforeVersion,
    currentPage: r.currentPage,
    note: r.note,
  });

const section = (doc, label) => {
  const lines = doc.split('\n');
  const out = [];
  let inside = false;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inside = line.slice(3).trim() === label;
      continue;
    }
    if (inside) out.push(line);
  }
  return out.join('\n').trim();
};

module.exports = async ({ call, log }) => {
  // 1) 跨场景写：三个列表字段 + 场景目标 / 处理流程（空场景保存要求这三项齐全）
  const first = await call('huru_push', {
    scene: '测试1',
    note: '端到端测试：首次写入',
    fields: {
      场景意图: '用户想验证机器人配置是否能正常读写。',
      场景目标: '确认测试流程能跑通。',
      处理流程: '步骤1：确认用户需求\n进入条件：已进入本场景。\n结束：用户确认后结束。',
      完成条件: '用户确认测试完成\n用户没有其他问题',
      场景红线: '不得编造测试结果。\n不得承诺测试回拨。',
      转人工条件: '### 条件组 1：默认全局\n条件：用户明确要求转人工\n条件：连续两次听不懂',
    },
  });
  log('1) 首次写入:', brief(first));

  // 2) 回读，看格式
  const pulled = await call('huru_pull', { scene: '测试1', includeText: true });
  log('2) 回读:', JSON.stringify({ ok: pulled.ok, unchanged: pulled.unchanged, rowVersion: pulled.rowVersion, path: pulled.path }));
  log(pulled.content);

  // 3) 不合规的写入：都应该整批拒绝，rowVersion 不变
  const tooMany = await call('huru_push', { scene: '测试1', fields: { 场景红线: new Array(7).fill('x').join('\n') } });
  log('3) 红线 7 条:', brief(tooMany));
  const tooLong = await call('huru_push', { scene: '测试1', fields: { 场景红线: 'x'.repeat(31) } });
  log('4) 红线单条 31 字:', brief(tooLong));
  const unknownStaff = await call('huru_push', { scene: '测试1', fields: { 转人工条件: '### 条件组 1：客服 不存在的人\n条件：投诉' } });
  log('5) 未知客服:', brief(unknownStaff));
  const badFormat = await call('huru_push', { scene: '测试1', fields: { 转人工条件: '条件：没有组头' } });
  log('6) 转人工格式错误:', brief(badFormat));
  const emptyCriteria = await call('huru_push', { scene: '测试1', fields: { 完成条件: '  \n ' } });
  log('7) 完成条件留空:', brief(emptyCriteria));
  const unknownVar = await call('huru_push', { scene: '测试1', fields: { 场景红线: '不得提及 {{不存在的变量}}' } });
  log('8) 红线里未知变量:', brief(unknownVar));

  const afterNegatives = await call('huru_pull', { scene: '测试1' });
  log('9) 拒绝之后回读:', JSON.stringify({ ok: afterNegatives.ok, unchanged: afterNegatives.unchanged, rowVersion: afterNegatives.rowVersion }));

  // 4) 文件推送：改回读出来的快照（给红线加一条），按文件写回
  if (pulled.ok && pulled.path) {
    const file = pulled.path;
    const doc = fs.readFileSync(file, 'utf8');
    const next = doc.replace('不得承诺测试回拨。', '不得承诺测试回拨。\n未确认前不得结束测试。');
    fs.writeFileSync(file, next, 'utf8');
    const pushed = await call('huru_push', { scene: '测试1', file, note: '文件推送：红线加一条' });
    log('10) 文件推送:', brief(pushed));
    const reread = await call('huru_pull', { scene: '测试1', includeText: true });
    log('11) 文件推送后回读:', JSON.stringify({ ok: reread.ok, rowVersion: reread.rowVersion }));
    log(section(reread.content || '', '场景红线'));
  }

  // 5) 列表项里的变量：还原成页面标记
  const variables = await fetch('http://127.0.0.1:47820/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'list_variables', params: {} }),
  }).then((res) => res.json());
  const list = (variables.result && variables.result.variables) || [];
  log('12) 变量清单:', JSON.stringify(list.slice(0, 5)));
  if (list.length) {
    const name = list[0].name;
    const current = section((await call('huru_pull', { scene: '测试1', includeText: true })).content || '', '场景红线');
    const withVar = await call('huru_push', { scene: '测试1', fields: { 场景红线: `${current}\n不得向用户透露 ${name} 以外的信息。` } });
    log('13) 红线带变量写入:', brief(withVar));
    const raw = await fetch('http://127.0.0.1:47820/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'read_scene', params: { scene: '测试1', raw: true } }),
    }).then((res) => res.json());
    const detail = (raw.result && raw.result.detail) || {};
    log('14) 接口里存的值:', JSON.stringify(detail.promptConfig && detail.promptConfig.redLines));
    const shown = await call('huru_pull', { scene: '测试1', includeText: true });
    log('15) 快照里显示:', section(shown.content || '', '场景红线'));
  }

  // 6) 全局配置：原样写回（内容不变），验证 global/save 接受整份配置
  const global = await call('huru_pull', { target: 'global', includeText: true });
  if (global.ok) {
    const redLines = section(global.content, '全局红线');
    const examples = section(global.content, '意图调教');
    log('16) 全局红线:', JSON.stringify(redLines));
    log('17) 意图调教:', JSON.stringify(examples));
    const same = await call('huru_push', { target: 'global', fields: { 全局红线: redLines, 意图调教: examples }, note: '端到端测试：原样写回' });
    log('18) 全局原样写回:', brief(same));
    // 页面当前停在「全局配置」：不带 target 走「当前页面」这条路
    const current = await call('huru_push', { fields: { 全局红线: redLines }, note: '端到端测试：当前页面' });
    log('19) 当前页面带列表字段:', brief(current));
    const globalAfter = await call('huru_pull', { target: 'global', includeText: true });
    log('20) 全局回读:', JSON.stringify({ ok: globalAfter.ok, unchanged: globalAfter.unchanged, rowVersion: globalAfter.rowVersion }));
    log('21) 全局红线:', JSON.stringify(section(globalAfter.content || '', '全局红线')));
    log('22) 意图调教:', JSON.stringify(section(globalAfter.content || '', '意图调教')));
  }
};
