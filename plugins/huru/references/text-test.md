# 文本测试接口（`huru_test`）

评测的执行阶段只通过 `huru_test` MCP 工具调平台文本测试接口，不做 UI 自动化、不走 SIP、不点测试页面。工具在 Claude Code 里带 `mcp__plugin_huru_huru__` 前缀，按当前客户端工具列表里的名字调用。

## 三种 action

| action | 用途 | 关键参数 |
| --- | --- | --- |
| `probe` | 检查页面连接和登录态 | `robotId` 可省略，默认用当前页面 |
| `clean` | 清理当前机器人的进行中测试会话 | `robotId` 可省略 |
| `run_case` | 按顺序跑一个用例的指定轮次 | `robotId`、`turns` |

### probe

```json
{ "action": "probe", "robotId": "10312" }
```

返回 `{ ok, robotId, auth, authError, page }`。`auth` 为 `ok` 才能继续；`unauthorized` 表示登录态失效，让用户刷新页面重新登录；`error` 表示网络或扩展连接问题。

### clean

```json
{ "action": "clean", "robotId": "10312" }
```

清理该机器人正在进行的文本测试会话。平台同一时间只允许一个文本测试窗口，换用例前可以先清理。

### run_case

```json
{
  "action": "run_case",
  "robotId": "10312",
  "turns": [
    { "turnId": "CASE-001-T1", "userInput": "我家洗衣机坏了，想报修" },
    { "turnId": "CASE-001-T2", "userInput": "家用的滚筒洗衣机" }
  ],
  "timeoutMs": 30000,
  "pollIntervalMs": 1000,
  "quietPolls": 3,
  "readyDelayMs": 500,
  "readyTimeoutMs": 3000
}
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `robotId` | 当前页面 | 机器人 id |
| `turns` | 必填 | 按顺序发送的轮次，每项 `{ turnId, userInput }`；`userInput` 必须是评测集里的原文 |
| `timeoutMs` | 30000 | 每轮最多等待的毫秒数。机器人生成慢时可调到 45000，不要低于 20000 |
| `pollIntervalMs` | 1000 | 轮询间隔 |
| `quietPolls` | 3 | 连续多少次轮询无变化才算回复完成 |
| `readyDelayMs` | 500 | 开场白之后、发第一轮之前的等待 |
| `readyTimeoutMs` | 3000 | 等开场白的超时 |
| `totalTimeoutMs` | 按轮数估算 | 整个 `run_case` 的超时，由 MCP 服务器补齐 |
| `presetVariable` | 空 | 开始测试时传入的预设变量 |

- 内部顺序：`clean` → `startCall` → 等开场白 → 逐轮 `userSpeak` 并轮询对话 → `userHangup`。
- 不要自己另发 `clean` 或 `speak`；`run_case` 内部会清理旧会话、开新会话并等待就绪。

返回结构：

```json
{
  "ok": true,
  "robotId": "10312",
  "callId": "DEEPVOX_...",
  "recordId": 14355939,
  "turns": [
    {
      "turnId": "CASE-001-T1",
      "userInput": "...",
      "status": "replied",
      "recordId": 14355939,
      "messages": [],
      "allMessages": [],
      "dialogue": {},
      "ended": false,
      "reminderOnly": false,
      "waitedMs": 4200
    }
  ],
  "warnings": []
}
```

- `callId` 是 `DEEPVOX_...` 的通话 ID；`recordId` 是平台「测试记录」里的测试编号（测试记录列表的「通话id」列展示的就是它）。两者不是同一个值，都要保留。
- 在达芬奇（模型链路观测）里，`recordId` 就是「会话 SessionId」，`callId` 是「业务 BusinessId」，调用方 AppKey 是 `incall_real_deepvox`。未通过用例的模型链路用 `/huru:davinci` 按测试编号查。
- `turns[].status`：`replied`（正常回复）/ `ended`（会话结束）/ `send_failed` / `poll_failed` / `timeout` / `not_run`（前一轮失败或会话已结束，本轮没发出）。
- `turns[].messages` 是本轮新增的平台原始消息；`allMessages` 是截至本轮的全部消息。
- `turns[].reminderOnly: true` 表示只有沉默提醒、没有正式回复。
- `turns[].messages[]` 的字段：`speaker`、`type`、`context`、`subContext`（场景 / 类型 / 思考耗时）、`name`（场景名）、`diagnosis.thinkingTiming.totalMs`、`diagnosis.replyPartRole`。

## 什么算正式回复

- **算正式回复**：`response_stream`、`handoff`，或 `subContext` 含 `类型：正式回复` / `类型：转人工话术`。
- **不算**：沉默提醒（`reminder` 或 `类型：沉默提醒`）、开场白（`greeting`）、承接语（`type` 含 `ack` 或 `类型：承接语`）。它们不会触发下一轮。
- 同一轮的 `FIRST` + `CONTINUATION`（`diagnosis.replyPartRole`）是同一条正式回复的分段，按顺序拼接，不要当成两个轮次。
- 每轮要等新气泡出现、且连续 `quietPolls` 次轮询无变化，才算回复完成。
- 会话提前结束（`dialogue.callEndTime > 0`）时该轮 `status = ended`，后续轮 `not_run`。
- 任一轮超时、发送失败或轮询失败会停止，后续轮 `not_run`，错误写在该轮 `error`。

## 使用约束

- 同一机器人同一时间只能有一个文本测试会话，用例必须串行，不要并行调用 `run_case`。
- 只调用测试接口，不改场景或全局配置。

## 常见问题

- 工具不存在：重启会话；仍没有就升级插件后再重启。
- `ok: false` 且 `auth: unauthorized`：登录态失效，刷新页面重新登录。
- `ok: false` 且 `status: timeout`、`reminderOnly: true`：只有沉默提醒，没有正式回复。
- 拿不到 `recordId`：Chrome 扩展需要 0.2.10 以上，并在 `chrome://extensions` 重新加载、刷新配置页。
- 端口 47820 已被占用：已有服务器接管，通常不用处理。
