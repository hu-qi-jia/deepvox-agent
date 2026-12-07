// 第五步：全局配置按文件原样写回；当前页面（测试1）带列表字段走接口；全局的拒绝用例。
const fs = require('node:fs');

const brief = (r) =>
  JSON.stringify({
    ok: r.ok,
    verified: r.verified,
    target: r.target,
    scene: r.scene,
    rowVersion: r.rowVersion,
    rowVersionAfter: r.rowVersionAfter,
    error: r.error,
    warning: r.warning,
    results: (r.results || []).map((item) => item.label),
    version: r.version,
    beforeVersion: r.beforeVersion,
    currentPage: r.currentPage,
    note: r.note,
  });

const section = (doc, label) => {
  const out = [];
  let inside = false;
  for (const line of doc.split('\n')) {
    if (line.startsWith('## ')) {
      inside = line.slice(3).trim() === label;
      continue;
    }
    if (inside) out.push(line);
  }
  return out.join('\n').trim();
};

module.exports = async ({ call, log }) => {
  const status = await call('huru_status');
  log('页面当前:', JSON.stringify({ scene: status.scene, target: status.target }));

  // 1) 全局：拉出来的文件原样推回去
  const global = await call('huru_pull', { target: 'global' });
  const beforeDoc = fs.readFileSync(global.path, 'utf8');
  const same = await call('huru_push', { target: 'global', file: global.path, note: '端到端测试：原样写回' });
  log('1) target:global 按文件原样写回:', brief(same));

  // 2) 当前页面（测试1）带列表字段
  const scene = await call('huru_pull', { scene: status.scene });
  const sceneDoc = fs.readFileSync(scene.path, 'utf8');
  const redLines = section(sceneDoc, '场景红线');
  log('   测试1 的场景红线:', JSON.stringify(redLines));
  const current = await call('huru_push', { fields: { 场景红线: redLines }, note: '端到端测试：当前页面' });
  log('2) 当前页面带列表字段:', brief(current));

  // 3) 全局的拒绝用例
  const badScene = await call('huru_push', {
    target: 'global',
    fields: { 意图调教: '### 示例 1\n用户输入：x\n命中场景：不存在的场景\n原因：y' },
  });
  log('3) 意图调教命中不存在的场景:', brief(badScene));
  const missing = await call('huru_push', { target: 'global', fields: { 意图调教: '### 示例 1\n用户输入：x\n命中场景：测试1' } });
  log('4) 意图调教缺原因:', brief(missing));
  const sceneOnly = await call('huru_push', { target: 'global', fields: { 完成条件: 'x' } });
  log('5) 全局里写场景字段:', brief(sceneOnly));

  // 5) 回读：内容没变，rowVersion 涨了
  const after = await call('huru_pull', { target: 'global' });
  const afterDoc = fs.readFileSync(after.path, 'utf8');
  const strip = (text) => text.split(String.fromCharCode(0x200b)).join('');
  log('6) 全局回读: rowVersion', global.rowVersion, '→', after.rowVersion);
  log('   全局红线一致:', section(afterDoc, '全局红线') === section(beforeDoc, '全局红线'));
  log('   意图调教一致:', strip(section(afterDoc, '意图调教')) === strip(section(beforeDoc, '意图调教')));
  log('   意图调教正文:', JSON.stringify(strip(section(afterDoc, '意图调教'))));
};
