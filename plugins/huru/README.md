# huru 插件

把 `/huru` 技能和本地 MCP 服务器打成一个 Claude Code 插件，装一次，所有项目都能用。

MCP 工具通过本地 WebSocket（`127.0.0.1:47820`）连 Chrome 扩展的后台，再转给页面里的内容脚本，读写 `b.163.com/deepvox/agentbot` 当前场景的字段。

## 前置：安装 Chrome 扩展

插件不能安装浏览器扩展。先在 Chrome 里加载本仓库 release 里的 zip：

1. 下载 `huru-robot-assistant-v*.zip` 并解压。
2. 打开 `chrome://extensions`，开启开发者模式，「加载已解压的扩展程序」选解压目录。
3. 打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`，扩展后台会自动连上本地服务器。

## 安装插件

在本仓库根目录执行：

```
claude plugin marketplace add <本仓库路径或 owner/repo>
claude plugin install huru@huru-marketplace --scope user
```

装好后在新的会话里用 `/huru:huru` 调用技能，MCP 工具是 `mcp__plugin_huru_huru__huru_status` / `__huru_scan` / `__huru_pull` / `__huru_push`。

> 如果项目里已经有自己的 `.mcp.json` 注册了同一个服务器，删掉它，避免两个进程抢 47820 端口。

## 版本文件

每次 pull / push 在**当前项目**的 `.huru/<机器人id>/<场景名>/<时间>.md` 存一版完整快照。建议在自己的项目里把 `.huru/` 加进 `.gitignore`。

想改位置就设环境变量 `HURU_HOME`。

## 开发

插件里的 `tools/`、`src/lib/` 是从仓库同步过来的副本（插件要自包含，且本地目录安装不会跑 npm install）。改完源文件后执行：

```
npm run plugin:sync
```

`npm test` 里的 `tests/plugin.test.js` 会检查副本是否与源文件一致。

插件是按版本缓存的（`~/.claude/plugins/cache/<市场>/<插件>/<版本>/`），**改了 `tools/` 或 `src/lib/` 之后**要：同步 → 把 `plugin.json` 和 `marketplace.json` 里的版本号加一 → `claude plugin update huru@huru-marketplace` → 重启会话。只改 Chrome 扩展（`src/`、`manifest.json`）不用动插件版本，重载扩展即可。
