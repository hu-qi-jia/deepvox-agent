# 评测运行状态（run.json）

一次评测一个 `run_id`，状态每轮落盘，支持暂停/续跑和复测对比。

## 1. 根对象

```json
{
  "schema_version": "1.0",
  "run_id": "20261208-153000-10312",
  "created_at": "2026-12-08T15:30:00+08:00",
  "updated_at": "2026-12-08T15:42:00+08:00",
  "robot_id": "10312",
  "dataset": {
    "path": "03-测试记录/评测集/DS-01.json",
    "schema_version": "2.2",
    "case_count": 12,
    "copied_to": "03-测试记录/评测运行/20261208-153000-10312/dataset.json"
  },
  "options": {
    "repeat": 1,
    "target_round": 4,
    "scope": { "mode": "all" },
    "notify": "failure_only",
    "continued_beyond_target": false
  },
  "config_fingerprint": {
    "captured_at": "2026-12-08T15:30:05+08:00",
    "files": [{ "path": "02-整合后材料/已定稿/场景配置/故障报修问答_配置快照_V9.json", "sha256": "..." }],
    "digest": "..."
  },
  "status": "prepared",
  "current": { "pass": 1, "round": 0 },
  "passes": [],
  "warnings": []
}
```

`status`：`prepared` / `running` / `paused` / `stopped` / `completed` / `failed`。

`notify`：`every_round` / `failure_only` / `off`。

`scope`：`{ "mode": "all" }`、`{ "mode": "scenes", "scenes": ["故障报修问答"] }`、`{ "mode": "failed", "baseline_run": "..." }`。

## 2. passes / rounds / cases

```json
{
  "pass": 1,
  "started_at": "2026-12-08T15:30:10+08:00",
  "finished_at": "2026-12-08T15:36:00+08:00",
  "rounds": [
    {
      "round": 1,
      "started_at": "...",
      "finished_at": "...",
      "cases": [
        {
          "case_id": "CASE-001",
          "status": "通过",
          "turns": [
            {
              "turn_id": "CASE-001-T1",
              "user_input": "我家洗衣机坏了，想报修",
              "call_id": "DEEPVOX_...",
              "record_id": 14355939,
              "messages": [
                {
                  "speaker": "BOT",
                  "type": "response_stream",
                  "context": "您好，请问是商用还是家用设备？",
                  "subContext": "场景：故障报修问答 | 类型：正式回复 | 思考耗时：1653ms",
                  "scene": "故障报修问答",
                  "message_type": "正式回复",
                  "thinking_ms": 1653,
                  "reply_part_role": "FIRST"
                }
              ],
              "scene": "故障报修问答",
              "status": "replied",
              "waited_ms": 4044,
              "reminder_only": false,
              "judgement": {
                "main": "通过",
                "reason": "正确识别场景并追问设备类型",
                "evidence": "回复含「商用还是家用设备」",
                "confidence": 0.9
              },
              "ack": {
                "level": "无独立承接语",
                "items": {},
                "note": "本轮没有独立承接语气泡"
              }
            }
          ],
          "judgement": {
            "overall": "通过",
            "case_level": { "result": "不适用", "reason": "未到最后一轮" }
          },
          "replay_divergence": null
        }
      ]
    }
  ]
}
```

用例 `status`：`待判` / `通过` / `失败` / `待人工` / `阻塞` / `未执行` / `重放不稳定`。

`待判`：脚本采集到了正式回复，等子代理判分。脚本不给出「通过 / 失败 / 待人工」。

`record_id`：平台「测试记录」里的测试编号（列表的「通话id」列展示的就是它）；`call_id` 是 `DEEPVOX_...` 的通话 ID。两者都从 `run_case` 返回，写进每条轮次记录。

`replay_divergence`：非空时写 `{ "turn_id": "...", "expected": "...", "actual": "...", "reason": "..." }`。

`mechanical`（轮次记录里）：脚本的机械检查结果，只作参考，不是判定。`{ "text": "正式回复拼接原文", "scene": { "expected": "...", "actual": "...", "note": "不一致时写原因" }, "issues": [{ "type": "forbidden_literal" | "required_literal", "literal": "...", "message": "..." }], "setup_only": false }`。

`note`：可选。`阻塞` 等没有 judge 结果的用例写一句原因（哪一轮、什么错误、重试结果）。

`judged_by`：`semantic`（子代理判分后写回，用例状态取子代理给的 `overall`）或 `collection`（脚本记录的采集结果：阻塞、重放不稳定）。

每遍的 `eliminated`：本遍被淘汰的用例清单，每项 `{ "case_id", "round", "status", "reason" }`，取该用例第一次被淘汰的那一轮。由 `run-cases.mjs` 维护。

## 3. 判定 JSON（judge 子 agent 返回）

```json
{
  "pass": 1,
  "round": 1,
  "cases": [
    {
      "case_id": "CASE-001",
      "turn_judgements": [
        {
          "turn_id": "CASE-001-T1",
          "main": "通过",
          "reason": "回答符合预期",
          "evidence": "正式回复原文…",
          "confidence": 0.9,
          "guardrail": "",
          "ack": {
            "level": "自然",
            "items": {
              "承接问题": "自然",
              "不重复": "自然",
              "不空洞": "一般",
              "不承诺": "自然",
              "不与正式回复冲突": "自然"
            },
            "note": "首句承接较自然"
          }
        }
      ],
      "case_level": { "result": "不适用", "reason": "未到最后一轮" },
      "overall": "通过"
    }
  ]
}
```

`main`：`通过` / `失败` / `待人工`（`setup_only` 轮记 `不适用`）。`overall`：`通过` / `失败` / `待人工` / `重放不稳定`，就是这条用例本轮的状态。`ack.level`：`自然` / `一般` / `生硬` / `无独立承接语`。承接语只做体验观察，不改变用例状态。

## 4. 写状态的方式

- `node scripts/init-run.mjs --dataset <path> --robot <id> --repeat <n> --target-round <n> --scope '<json>' --notify <mode>`
- `node scripts/run-cases.mjs <run.json> --round <r> [--pass <p>] [--cases <id,id>] [--rerun]`（跑一轮：采集、机械检查、落盘，不判分；`--rerun` 才重跑本轮已有记录的用例）
- `node scripts/run-cases.mjs chunks <run.json> --pass <p> --round <r>`（把本轮 `待判` 的用例切块，每块写一份 judge payload）
- `node scripts/run-cases.mjs apply <run.json> <评判结果.json> --pass <p> --round <r>`（写回子代理的评判结果；用例状态取 `overall`，自相矛盾的结果不写回并报错）
- `node scripts/update-run.mjs merge <run.json> <patch.json>`
- `node scripts/update-run.mjs append-round <run.json> <round.json>`
- `node scripts/update-run.mjs set-status <run.json> <status>`
- `node scripts/build-report.mjs <run.json>`
- `node scripts/fingerprint.mjs --check <run.json> <配置目录>`

`continued_beyond_target`：目标轮次跑完后用户选择“继续测完剩余轮次”时为 `true`，此后不再按通知模式暂停。

`append-round` 的 `round.json` 形如 `{ "pass": 1, "round": 1, "cases": [...] }`；同一 pass/round 已存在时替换。
