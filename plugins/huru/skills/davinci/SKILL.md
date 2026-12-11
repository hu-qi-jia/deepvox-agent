---
name: davinci
description: 按测试编号查达芬奇模型链路日志。
argument-hint: "[测试编号]"
user-invocable: true
---

# 达芬奇排查

按测试编号（平台「测试记录」的编号，`run.json` 里的 `record_id`）查这次测试在达芬奇里的模型调用链路，定位未通过的原因。

依赖 MCP 工具 `huru_davinci`（全名 `mcp__plugin_huru_huru__huru_davinci`）。请求由 Chrome 扩展从机器人配置页发出，所以要满足两个前提：配置页开着；同一个 Chrome 里已登录 `gate.netease.com`。

## 步骤

1. **拿到测试编号和大概时间**。用户给了就用；否则读 `03-测试记录/评测运行/<run_id>/run.json`，取 `status` 为失败、待人工、阻塞、重放不稳定的用例，记下 `record_id` 和所在轮次的 `started_at` / `finished_at`。
2. **先查登录态**：`huru_davinci({ action: "whoami" })`。报「达芬奇未登录」就让用户在 Chrome 里打开并登录 `https://gate.netease.com/davinci/v2/model/monitor/logs` 后重试。
3. **查这次会话的调用列表**：`huru_davinci({ action: "list", sessionId: "<测试编号>", startTime, endTime })`。时间窗取该轮次开始前 5 分钟到结束后 5 分钟，换成毫秒时间戳；`appKey` 不用传。
4. **读列表**：返回的 `data.result.data` 是调用数组，`data.result.dataCount` 是总数。每条的字段：
   - `bizType`：任务类型，例如 `intent-classify`（意图识别）、`react-decide`（决策）
   - `createDate`、`dbId`、`createTime`：发生时间，以及查详情要用的一对键
   - `modelName`、`cost`（整体耗时，毫秒）、`firstCharDelay`（首字延时，毫秒）、`totalTokens`、`totalFeeFen`
   - `status`、`type`：平台状态码
   - `sessionId`（测试编号）、`businessId`（通话 ID）、`agentId`（机器人 id）
   按 `createTime` 排序，看这次会话调了哪些任务、哪个耗时异常或状态不对。
5. **看单条输入输出**：对可疑的那条调 `huru_davinci({ action: "detail", dbId, createTime })`。返回的 `data.result` 是数组，取第一条：
   - `payload.request.messages`：模型收到的消息（system + user），重点看最后一条用户输入
   - `payload.request.business_body`：`biz_type`、`task_id`、`session_id`、`business_id`
   - `payload.response`：模型输出、usage 和费用
   详情可能很长，只读和本轮问题有关的部分，不要复述整段系统提示词。
6. **汇报**：哪一轮、哪个任务（`bizType`）、模型看到了什么、输出了什么、和评测集预期的差距，以及建议（改场景配置、知识或话术，或提平台侧）。只引用关键片段。

## 不要做的事

- 不修改机器人配置，也不改评测集。
- 不把达芬奇耗时写进评测报告或通过率；平台思考耗时以测试接口返回的 `thinkingTiming` 为准。
- 不凭列表猜测原因；结论要来自 `detail` 里的输入输出。
- 不把 `content` 或 `payload` 整段粘给用户。
