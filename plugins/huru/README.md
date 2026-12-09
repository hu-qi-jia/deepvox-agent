# huru 插件（Claude Code / Codex）

把读取、修改、建删场景、读取开关、文本测试五个技能和本地 MCP 服务器打包成插件，装一次，所有项目都能用。同一份插件同时带 Claude Code 和 Codex 清单。

MCP 工具通过本地 WebSocket（`127.0.0.1:47820`）连 Chrome 扩展的后台，再转给页面里的内容脚本，读写 `b.163.com/deepvox/agentbot` 当前场景的字段。

## 前置：安装 Chrome 扩展

插件不能安装浏览器扩展。先在 Chrome 里加载 release 里的 zip：

1. 到 [Releases](https://github.com/hu-qi-jia/deepvox-agent/releases/latest) 下载 `huru-robot-assistant-v*.zip` 并解压。
2. 打开 `chrome://extensions`，开启开发者模式，「加载已解压的扩展程序」选解压目录。
3. 打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`，扩展后台会自动连上本地服务器。

## 在 Claude Code 中安装

```bash
claude plugin marketplace add hu-qi-jia/deepvox-agent
claude plugin install huru@huru-marketplace --scope user
```

装好后在新的会话里用 `/huru:huru-read`（读）、`/huru:huru-write`（改）、`/huru:huru-scene`（建 / 删场景）、`/huru:huru-mode`（读取来源开关）、`/huru:huru-test`（文本测试）；MCP 工具是 `mcp__plugin_huru_huru__huru_status` / `__huru_scan` / `__huru_pull` / `__huru_push` / `__huru_create_scene` / `__huru_delete_scene` / `__huru_mode` / `__huru_test`。

## 在 Codex 中安装

```bash
codex plugin marketplace add hu-qi-jia/deepvox-agent --ref main
codex plugin add huru@deepvox-agent
```

装好后重启 Codex：`codex mcp list` 里能看到 `huru`，`/skills` 里是 `huru:huru-read`、`huru:huru-write`、`huru:huru-scene`、`huru:huru-mode`、`huru:huru-test`。Codex 的 MCP 配置在 `.mcp.codex.json`（`cwd: "."`，从插件缓存根目录启动）；Claude 的配置仍是 `.mcp.json`。

> 如果项目里已经有自己的 `.mcp.json` 注册了同一个服务器，删掉它，避免两个进程抢 47820 端口。

## 版本文件

每次 pull / push 在**当前项目**的 `.huru/<机器人id>/<场景名>/<时间>.md` 存一版完整快照。建议在自己的项目里把 `.huru/` 加进 `.gitignore`。

Codex 插件运行在插件缓存里，快照写到 `~/.huru/`。想改位置就设环境变量 `HURU_HOME`。

## 开发

插件里的 `tools/`、`src/lib/` 是从仓库同步过来的副本（插件要自包含，且本地目录安装不会跑 npm install）。改完源文件后执行：

```bash
npm run plugin:sync
```

`npm test` 里的 `tests/plugin.test.js` 会检查副本是否与源文件一致。

插件是按版本缓存的，**改了 `tools/` 或 `src/lib/` 之后**要：同步 → 把 `plugins/huru/.claude-plugin/plugin.json`、`plugins/huru/.codex-plugin/plugin.json` 和 `.claude-plugin/marketplace.json` 里的版本号加一 → Claude Code 执行 `claude plugin update huru@huru-marketplace` → 重启会话。只改 Chrome 扩展（`src/`、`manifest.json`）不用动插件版本，重载扩展即可。
