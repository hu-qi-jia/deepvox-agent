---
name: huru-test
description: 呼入机器人文本测试：检查登录态、清理测试会话、按轮发送用户输入并等待正式回复。只调用平台测试接口，不改机器人配置。
---

# huru-test — 文本测试

依赖同插件里的 MCP 工具 `huru_test`（Claude Code 里带 `mcp__plugin_huru_huru__` 前缀；按当前客户端工具列表里的名字调用）。`/huru:huru-test` 是命令入口，真正执行的是 `huru_test` 工具。

## 三种动作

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
    { "turnId": "T1", "userInput": "我家洗衣机坏了，想报修" },
    { "turnId": "T2", "userInput": "家用的滚筒洗衣机" }
  ],
  "timeoutMs": 30000,
  "pollIntervalMs": 1000,
  "quietPolls": 3,
  "readyDelayMs": 500,
  "readyTimeoutMs": 3000
}
```

- 内部顺序：`clean` → `startCall` → 等开场白 → 逐轮 `userSpeak` 并轮询对话 → `userHangup`。
- 每轮只有出现**正式回复**（`response_stream`、`handoff`、`类型：正式回复`、`类型：转人工话术`）并连续 `quietPolls` 次轮询无变化，才算回复完成。
- 沉默提醒、开场白、承接语不算正式回复，不会触发下一轮。
- 会话提前结束（`callEndTime > 0`）时该轮 `status=ended`，后续轮 `not_run`。
- 任一轮超时、发送失败或轮询失败会停止，后续轮 `not_run`，错误写在该轮 `error`。
- 返回 `{ ok, robotId, callId, recordId, turns, warnings }`。`recordId` 是平台「测试记录」里的测试编号，`callId` 是 `DEEPVOX_...` 的通话 ID，两者不是同一个值。
- `turns[].messages` 是平台原始消息，含 `name`（场景名）、`subContext`（类型 / 思考耗时）、`diagnosis.thinkingTiming.totalMs`。

## 使用约束

- 同一机器人同一时间只能有一个文本测试会话，用例必须串行，不要并行调用 `run_case`。
- 只调用测试接口，不改场景或全局配置。
- 完整的多轮评测（表单、逐轮重放、独立判分、报告）用 `hurutest` 插件的 `eval-run`，不要在本技能里手工拼流程。
- 工具不存在时，把 Huru 插件升级到 0.1.17 以上并重启会话；要拿到 `recordId` 还需要 Chrome 扩展 0.2.10 以上。

## 常见问题

- `ok:false` 且 `auth:unauthorized`：登录态失效，刷新页面重新登录。
- `ok:false` 且 `status:timeout`、`reminderOnly:true`：只有沉默提醒，没有正式回复。
- `端口 47820 已被占用`：已有服务器接管，通常不用处理。
