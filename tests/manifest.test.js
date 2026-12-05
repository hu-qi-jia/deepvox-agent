// 骨架自检：manifest 合法、声明的入口都在、引用的文件都存在、入口脚本用到的模块都加载了。
// 这条测试不碰浏览器，加载扩展前先跑一遍能避免「扩展加载报错」「页面一片空白」这类低级问题。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = JSON.parse(read('manifest.json'));

/**
 * entryCode 里用到的 Prompt* 全局，必须由 providerCodes 里某个脚本提供。
 * 模块统一用 `root.PromptXxx = api` 挂全局，所以按这个写法识别。
 */
function assertGlobalsProvided(label, entryCode, providerCodes) {
  const provided = new Set();
  for (const code of providerCodes) {
    for (const match of code.matchAll(/\broot\.(Prompt\w+)\s*=/g)) provided.add(match[1]);
  }
  const used = new Set([...entryCode.matchAll(/\b(Prompt\w+)\b/g)].map((match) => match[1]));
  for (const name of used) {
    assert.ok(provided.has(name), `${label} 用到了 ${name}，但没有加载提供它的脚本`);
  }
}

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

test('配置页：引用的脚本都存在，popup.js 在最后，用到的模块都已加载', () => {
  const popupDir = path.join(root, 'src/popup');
  const html = fs.readFileSync(path.join(popupDir, 'popup.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((match) => match[1]);

  assert.ok(scripts.length > 0, 'popup.html 里没有 <script src>');
  assert.equal(scripts[scripts.length - 1], 'popup.js', 'popup.js 应该是最后一个脚本');

  const codes = scripts.map((src) => {
    const file = path.join(popupDir, src);
    assert.ok(fs.existsSync(file), `popup.html 引用了不存在的文件：${src}`);
    return fs.readFileSync(file, 'utf8');
  });
  assertGlobalsProvided('popup.js', codes[codes.length - 1], codes.slice(0, -1));
});

test('内容脚本：入口用到的模块都在同一个世界的脚本列表里', () => {
  for (const entry of manifest.content_scripts) {
    const world = entry.world || '隔离世界';
    const files = entry.js;
    const entryFile = files[files.length - 1];
    assert.match(entryFile, /^src\/content\//, `${world} 的最后一个脚本应该是内容脚本入口`);
    assertGlobalsProvided(
      `${world}入口 ${entryFile}`,
      read(entryFile),
      files.slice(0, -1).map(read),
    );
  }
});
