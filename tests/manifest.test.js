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
 * entryCode 里用到的 Prompt* 全局，必须由 providerCodes 里某个脚本提供；
 * 用到的成员（PromptXxx.yyy）也必须在那个模块的 api 对象里。
 * 模块统一用 `const api = { ... }; root.PromptXxx = api` 导出，所以按这个写法识别。
 */
function assertGlobalsProvided(label, entryCode, providerCodes) {
  const provided = new Map(); // 全局名 -> api 的成员集合
  for (const rawCode of providerCodes) {
    // api 字面量里可能夹着注释，先去掉再解析。
    const code = rawCode.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
    const globalName = (code.match(/\broot\.(Prompt\w+)\s*=\s*api\b/) || [])[1];
    const literal = (code.match(/\bconst api = \{([^}]*)\}/) || [])[1];
    if (!globalName || literal === undefined) continue;
    const members = literal
      .split(',')
      .map((part) => part.split(':')[0].trim())
      .filter(Boolean);
    provided.set(globalName, new Set(members));
  }

  const used = new Set([...entryCode.matchAll(/\b(Prompt\w+)\b/g)].map((match) => match[1]));
  for (const name of used) {
    assert.ok(provided.has(name), `${label} 用到了 ${name}，但没有加载提供它的脚本`);
  }
  for (const match of entryCode.matchAll(/\b(Prompt\w+)\.(\w+)/g)) {
    const [, name, member] = match;
    const members = provided.get(name);
    assert.ok(members && members.has(member), `${label} 调用了 ${name}.${member}，但该模块没有这个成员`);
  }
}

test('manifest 是 MV3，并声明了存储权限与弹窗', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('storage'));
  assert.equal(manifest.action.default_popup, 'src/popup/popup.html');
});

test('内容脚本同时覆盖隔离世界与 MAIN 世界，注入范围是 /deepvox 全部页面', () => {
  const scripts = manifest.content_scripts;
  assert.equal(scripts.length, 2);
  assert.ok(scripts.some((s) => s.world === 'MAIN'), '缺少 MAIN 世界脚本');
  assert.ok(scripts.some((s) => !s.world), '缺少隔离世界脚本');
  for (const s of scripts) {
    assert.deepEqual(s.matches, ['https://b.163.com/deepvox*'], '覆盖整个 /deepvox，页内路由切到 agentbot 时不用刷新');
  }
});

test('内容脚本等页内路由进入 agentbot 再启动（登录后落在别的 /deepvox 页面）', () => {
  const index = read('src/content/index.js');
  assert.match(index, /PromptRouteWait\.whenAgentbot\(boot\)/);
  const bridge = read('src/content/page-bridge.js');
  assert.match(bridge, /window\.addEventListener\('message'/);
  assert.match(bridge, /location\.pathname/);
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

test('同一个脚本文件不能同时列在两个世界的清单里（Chrome 对同一文件只注入一次）', () => {
  const isolated = manifest.content_scripts.find((s) => !s.world);
  const main = manifest.content_scripts.find((s) => s.world === 'MAIN');
  const shared = isolated.js.filter((file) => main.js.includes(file));
  assert.deepEqual(shared, [], `这些文件在两个世界都列了，MAIN 世界会拿不到：${shared.join(', ')}`);
});

test('MAIN 世界的 page-bridge.js 抄的协议常量与 messages.js 一致', () => {
  const messages = require('../src/lib/messages.js');
  const bridge = read('src/content/page-bridge.js');
  const pick = (name) => (bridge.match(new RegExp(`const ${name} = '([^']+)';`)) || [])[1];
  assert.equal(pick('SOURCE_ISOLATED'), messages.BRIDGE_SOURCE_ISOLATED);
  assert.equal(pick('SOURCE_MAIN'), messages.BRIDGE_SOURCE_MAIN);
  assert.equal(pick('ACTION_WRITE_RICH'), messages.ACTION_WRITE_RICH);
});

test('配置页：字段用下拉框选择，模型配置常显，已删除的开关不再出现', () => {
  const html = fs.readFileSync(path.join(root, 'src/popup/popup.html'), 'utf8');
  assert.match(html, /id="field-select"/);
  assert.match(html, /id="model-base-url"/);
  assert.match(html, /id="model-api-key"/);
  assert.match(html, /id="model-name"/);
  assert.match(html, /aria-multiselectable="true"/);
  assert.doesNotMatch(html, /id="enabled"|id="model-use"|id="model-fields"|id="effort-select"/);
  assert.doesNotMatch(html, /思考强度|一键结构化用模型|启用「展开」按钮/);
  assert.doesNotMatch(html, /id="diagnostics"|id="recheck"|id="new-field"|id="known-fields"/);
  assert.doesNotMatch(html, /class="footnote/);

  const code = fs.readFileSync(path.join(root, 'src/popup/popup.js'), 'utf8');
  assert.doesNotMatch(code, /runDiagnosis|DIAGNOSE|diagnostics/);
  assert.match(code, /KNOWN_FIELDS/);
  assert.match(code, /fieldLabel/);
  assert.doesNotMatch(code, /EFFORT_OPTIONS|effort-select/);
  // 菜单挂到 body 后不在 root 里，点选项时不能再被当成「点外面」关掉。
  assert.match(code, /menu\.contains\(event\.target\)/);
});

test('图标齐全，尺寸和声明一致', () => {
  assert.ok(manifest.icons, 'manifest 里没有 icons');
  for (const [size, file] of Object.entries(manifest.icons)) {
    const full = path.join(root, file);
    assert.ok(fs.existsSync(full), `缺少图标：${file}`);
    const buf = fs.readFileSync(full);
    assert.equal(buf.slice(1, 4).toString('ascii'), 'PNG', `${file} 不是 PNG`);
    assert.equal(buf.readUInt32BE(16), Number(size), `${file} 的宽度不是 ${size}`);
    assert.equal(buf.readUInt32BE(20), Number(size), `${file} 的高度不是 ${size}`);
  }
  assert.ok(manifest.action.default_icon, 'action 里没有 default_icon');
  for (const file of Object.values(manifest.action.default_icon)) {
    assert.ok(fs.existsSync(path.join(root, file)), `default_icon 引用了不存在的文件：${file}`);
  }
});

test('模型接口的主机权限是可选权限：装扩展时不申请，配置页里用到才申请', () => {
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*']);
  assert.equal(manifest.host_permissions, undefined, '不要声明必需的主机权限');
});

test('后台服务线程：importScripts 引用的文件都存在，并提供它用到的模块', () => {
  const code = read(manifest.background.service_worker);
  const match = code.match(/importScripts\(([^)]*)\)/);
  assert.ok(match, 'background.js 没有 importScripts');
  const files = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(files.length > 0, 'importScripts 里没有文件');

  const dir = path.dirname(path.join(root, manifest.background.service_worker));
  const codes = files.map((file) => {
    const full = path.resolve(dir, file);
    assert.ok(fs.existsSync(full), `importScripts 引用了不存在的文件：${file}`);
    return fs.readFileSync(full, 'utf8');
  });
  assertGlobalsProvided('background.js', code, codes);
});
