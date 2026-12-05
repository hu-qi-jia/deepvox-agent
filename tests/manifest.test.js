// 骨架自检：manifest 合法、声明的入口都在、引用的文件都存在。
// 这条测试不碰浏览器，加载扩展前先跑一遍能避免「扩展加载报错」这类低级问题。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('manifest 是 MV3，并声明了存储权限与弹窗', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('storage'));
  assert.equal(manifest.action.default_popup, 'src/popup/popup.html');
});

test('内容脚本同时覆盖隔离世界与 MAIN 世界', () => {
  const scripts = manifest.content_scripts;
  assert.equal(scripts.length, 2);
  assert.ok(scripts.some((s) => s.world === 'MAIN'), '缺少 MAIN 世界脚本');
  assert.ok(scripts.some((s) => !s.world), '缺少隔离世界脚本');
  for (const s of scripts) {
    assert.deepEqual(s.matches, ['https://b.163.com/deepvox/agentbot*']);
  }
});

test('manifest 引用的文件都存在', () => {
  const files = [
    manifest.action.default_popup,
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((s) => s.js),
  ];
  for (const file of files) {
    assert.ok(fs.existsSync(path.join(root, file)), `缺少文件：${file}`);
  }
});
