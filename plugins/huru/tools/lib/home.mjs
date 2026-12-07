// 版本文件目录：显式 HURU_HOME > Claude 的项目目录 > 插件缓存时的用户目录 > 当前目录。
//
// Codex 插件的 .mcp.json 用 cwd: "." 从插件缓存根目录启动服务器；缓存目录里不该存快照，
// 所以退到 ~/.huru。Claude Code 会设置 CLAUDE_PROJECT_DIR，仍然写项目自己的 .huru。

import os from 'node:os';
import path from 'node:path';

export function resolveHome({ env = process.env, cwd = process.cwd(), homedir = os.homedir() } = {}) {
  if (env.HURU_HOME) return path.resolve(env.HURU_HOME);
  if (env.CLAUDE_PROJECT_DIR) return path.resolve(env.CLAUDE_PROJECT_DIR, '.huru');
  const marker = `${path.sep}plugins${path.sep}cache${path.sep}`;
  if (cwd.includes(marker)) return path.join(homedir, '.huru');
  return path.resolve(cwd, '.huru');
}
