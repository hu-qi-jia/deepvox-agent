// 打包：把扩展实际要加载的文件拷到 dist/，再压成 release/ 下的 zip。
// 用法：npm run build
//
// 扩展本身没有构建步骤（src/ 就是加载的文件）；这一步只是产出一个干净的分发包：
//   dist/                                  解压后可以直接「加载已解压的扩展程序」
//   release/huru-robot-assistant-v<版本>.zip  分发给别人用
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const dist = path.join(root, 'dist');
const releaseDir = path.join(root, 'release');

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
for (const item of ['manifest.json', 'src', 'icons']) {
  fs.cpSync(path.join(root, item), path.join(dist, item), { recursive: true });
}

fs.mkdirSync(releaseDir, { recursive: true });
const zip = path.join(releaseDir, `huru-robot-assistant-v${manifest.version}.zip`);
fs.rmSync(zip, { force: true });

const result = spawnSync('powershell', [
  '-NoProfile',
  '-Command',
  `Compress-Archive -Path '${path.join(dist, '*')}' -DestinationPath '${zip}' -Force`,
], { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);

const size = (fs.statSync(zip).size / 1024).toFixed(1);
console.log(`扩展目录：${dist}`);
console.log(`压缩包：${zip}（${size} KB）`);
