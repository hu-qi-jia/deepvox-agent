// 把插件需要自包含的源码复制到 plugins/huru/。
// 插件的服务器必须自带依赖和共享模块：本地目录安装不会跑 npm install，也不能引用插件目录以外的文件。
// 改动源文件后跑 `npm run plugin:sync`；`tests/plugin.test.js` 会检查两边是否一致。

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const PAIRS = [
  ['tools/mcp-server.mjs', 'plugins/huru/tools/mcp-server.mjs'],
  ['tools/lib/bridge.mjs', 'plugins/huru/tools/lib/bridge.mjs'],
  ['tools/lib/mcp-rpc.mjs', 'plugins/huru/tools/lib/mcp-rpc.mjs'],
  ['tools/lib/version-doc.mjs', 'plugins/huru/tools/lib/version-doc.mjs'],
  ['tools/lib/home.mjs', 'plugins/huru/tools/lib/home.mjs'],
  ['src/lib/mcp-fields.js', 'plugins/huru/src/lib/mcp-fields.js'],
  ['src/lib/mcp-list.js', 'plugins/huru/src/lib/mcp-list.js'],
  ['src/lib/mcp-variable.js', 'plugins/huru/src/lib/mcp-variable.js'],
  ['src/lib/messages.js', 'plugins/huru/src/lib/messages.js'],
];

let changed = 0;
for (const [from, to] of PAIRS) {
  const source = fs.readFileSync(path.join(root, from));
  const target = path.join(root, to);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && fs.readFileSync(target).equals(source)) continue;
  fs.writeFileSync(target, source);
  changed += 1;
  console.log(`同步 ${to}`);
}
console.log(changed ? `同步了 ${changed} 个文件` : '插件副本已经是最新');
