---
name: huru-mode
description: 查看或切换读取来源：实时读页面最新配置，或只读本地快照。
---

# huru-mode — 读取来源开关

依赖同插件里的 MCP 服务器，工具名是 `huru_mode`（Claude Code 里带 `mcp__plugin_huru_huru__` 前缀；按当前客户端工具列表里的名字调用）。

## 怎么用

- `huru_mode()`：只查看当前模式，返回 `readMode` 和 `rule`。
- `huru_mode({ read: "local" })`：切到本地模式。`huru_pull` 只返回本地最新快照，不读页面；`huru_push` 仍然写服务器，以本地内容为准。
- `huru_mode({ read: "live" })`：切回实时模式。`huru_pull` 读页面 / 接口上的最新配置。

按用户这次说的目标切换（local / live、本地 / 实时）；用户没说切到哪个，就只报当前模式并问。切换后把新模式和 `rule` 告诉用户。

开关存在 `.huru/config.json` 的 `readMode`，下次调用立即生效。读取用 `huru-read`，改内容用 `huru-write`，建 / 删场景用 `huru-scene`。
