# huru 插件（Claude Code）

呼入机器人的五个技能和本地 MCP 中台，装一次，所有项目都能用。

| 命令 | 作用 |
| --- | --- |
| `/huru:init` | 新建客户项目脚手架 |
| `/huru:build` | 配置场景并写回平台、按版本归档 |
| `/huru:eval` | 生成评测集、补预期、按轮执行评测并出报告 |
| `/huru:kb` | 检索或沉淀实施经验 |
| `/huru:davinci` | 按测试编号查达芬奇模型链路日志，排查未通过用例 |

MCP 中台提供 9 个工具：`huru_status`、`huru_scan`、`huru_pull`、`huru_push`、`huru_create_scene`、`huru_delete_scene`、`huru_mode`、`huru_test`、`huru_davinci`。它们只做接口转发和参数校验，不含业务逻辑；业务规则都在 `references/` 里。链路是 Claude Code → 本地 MCP 服务器（`127.0.0.1:47820`）→ Chrome 扩展后台 → 内容脚本 → 页面接口。

## 前置：安装 Chrome 扩展

插件不能安装浏览器扩展。先在 Chrome 里加载 release 里的 zip：

1. 到 [Releases](https://github.com/hu-qi-jia/deepvox-agent/releases/latest) 下载 `huru-robot-assistant-v*.zip` 并解压。
2. 打开 `chrome://extensions`，开启开发者模式，「加载已解压的扩展程序」选解压目录。
3. 打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`，扩展后台会自动连上本地服务器。

## 安装

```bash
claude plugin marketplace add hu-qi-jia/deepvox-agent
claude plugin install huru@huru-marketplace --scope user
```

装好后在新的会话里用五个命令；MCP 工具名是 `mcp__plugin_huru_huru__<工具名>`。升级插件后要重开会话。

## 目录

```
huru/
├── skills/
│   ├── init/SKILL.md            脚手架
│   ├── build/SKILL.md           配置与归档
│   ├── eval/SKILL.md            评测（三阶段路由）
│   ├── kb/SKILL.md              知识库检索与沉淀
│   └── davinci/SKILL.md         达芬奇模型链路排查
├── references/
│   ├── config-manual.md         配置手册（规则来源）
│   ├── framework-template.md    新建 Agent 的空白框架
│   ├── system-prompt.md         运行时 SYSTEM Prompt 原文（只读）
│   ├── mcp-tools.md             9 个 MCP 工具的参数、字段上限、排查
│   ├── text-test.md             huru_test 用法与「正式回复」判定
│   ├── project-format.md        脚手架格式规范
│   ├── eval-rules.md            评测与回归测试 SOP
│   ├── eval-set.md / eval-expect.md / eval-run.md   评测三阶段规则
│   ├── dataset-schema.md / judge-prompt.md / run-state.md   评测数据结构
│   └── scaffold-research.md     脚手架格式的调研记录
├── scripts/
│   ├── scaffold.mjs             生成脚手架
│   ├── huru-snapshot.mjs        配置版本归档
│   ├── validate-dataset.mjs     校验评测集
│   ├── init-run.mjs / update-run.mjs / fingerprint.mjs / build-report.mjs   评测运行与报告
├── templates/                   脚手架模板（含根目录台账.md）
├── assets/example-dataset.json  schema 2.2 示例评测集
├── tools/                       MCP 服务器与 WebSocket 桥
└── src/lib/                     从仓库根同步的共享模块
```

## 版本文件

每次 pull / push 在**当前项目**的 `.huru/<机器人id>/<场景名>/<时间>.md` 存一版完整快照。建议在自己的项目里把 `.huru/` 加进 `.gitignore`。

## 开发

插件里的 `tools/`、`src/lib/` 是从仓库根同步过来的副本（插件要自包含，且本地目录安装不会跑 npm install）。改完源文件后执行：

```bash
npm run plugin:sync
```

`npm test` 里的 `tests/plugin.test.js` 会检查副本是否与源文件一致，以及五个技能是否齐全。

`references/` 里的配置手册、框架模板、系统提示词、评测 SOP 四份是知识库的同步副本：知识库是源，改完在仓库根跑

```bash
npm run kb:sync
```

`tests/kb-sync.test.js` 会检查副本和本机知识库是否一致（知识库不在本机时跳过）。

插件是按版本缓存的，**改了 `tools/` 或 `src/lib/` 之后**要：同步 → 把 `plugins/huru/.claude-plugin/plugin.json`、`plugins/huru/.codex-plugin/plugin.json` 和 `.claude-plugin/marketplace.json` 里的版本号加一 → `claude plugin update huru@huru-marketplace` → 重开会话。只改技能、references、脚本或 Chrome 扩展（`src/`、`manifest.json`）不用动插件版本，重载扩展即可。

Codex 侧只带 MCP 清单（`.codex-plugin/plugin.json` + `.mcp.codex.json`），不暴露技能。
