---
name: huru-scene
description: 新建或删除呼入机器人的场景。
---

# huru-scene — 新建 / 删除场景

依赖同插件里的 MCP 服务器，工具名是 `huru_create_scene`、`huru_delete_scene`、`huru_status`（Claude Code 里带 `mcp__plugin_huru_huru__` 前缀；按当前客户端工具列表里的名字调用）。

## 先确认能连上

`huru_status` 没连上时，让用户打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`（扩展已装好的前提下会自动重连）。一个机器人可能有多个场景，建 / 删之前用 `huru_status` 的 `scenes` 核对名称。

## 新建

`huru_create_scene({ scene: "<名称>" })`：在当前机器人下建一个只有名称的空场景。名称必填、最多 20 个字符、不能和现有场景重名；写完回读场景列表确认。

新建的场景其余字段都是空的。往里写内容时，后端要求场景意图、场景目标、完成条件、处理流程四项齐全，缺了会报「场景配置不完整」——用 `huru-write` 把这四项一次写上。

## 删除

`huru_delete_scene({ scene: "<名称>", confirm: true })`：删除场景及其全部配置。

- **不可撤销**，只能从版本历史整体恢复。只在用户明确要求删除这个场景时调用；名称要来自用户原话，拿不准就先问。
- 必须传 `confirm: true`，否则工具只返回提示，不会删。
- 删除前工具会自动把这个场景的完整配置存一版本地快照，返回的 `backup` 是路径。
- 写完回读场景列表确认。页面不会自动刷新；如果页面正停在这个场景上，提醒用户刷新后切到别的场景。
