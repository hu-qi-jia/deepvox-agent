# 分块评判：把需要语义判断的用例交给多个子代理

阶段三每一轮：`run-cases.mjs` 跑完一轮后，汇总里的 `needs_semantic` 就是需要语义判断的用例。本文只讲怎么把它们分块、交给谁、拿回什么。判定规则在 `judge-prompt.md`，不要在这里另写一套。

## 什么时候分块

- 汇总里 `needs_semantic` 为空（本轮没有采集成功的用例）：不需要子代理，直接进入通知 / 暂停。
- 汇总里 `aborted` 非空：先处理中止原因（登录态失效等），不分块。
- 其余情况：每轮结束后分块一次；不要把好几轮的用例攒在一起判。

## 怎么切

用脚本切，不要手工数：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/run-cases.mjs" chunks "<run.json>" --pass <p> --round <r>
```

- 脚本只取本轮状态为 `待判` 的用例，按场景归组，每块 6 ~ 8 条：同一个场景的用例尽量放在同一块；场景太大时均分成几块，太小的场景合在一块。
- 每块写一份 payload 文件：`<run.json 同目录>/judge/pass<p>-round<r>/chunk-<序号>.json`。文件格式就是 `judge-prompt.md` 里的 `{{PAYLOAD}}`（`pass`、`round`、`cases`）。
- 脚本输出每块的 `file`、`case_ids`、`scenes`。一块超过 8 条时用 `--size` 调小上限。

## 每个子代理拿到什么

每块起一个**新的** `general-purpose` 子代理，同一条消息里一起发，让它们并行判。不要用 fork，不要复用上一轮的子代理。

| 给什么 | 内容 |
| --- | --- |
| 判定规则 | `judge-prompt.md` 的完整路径；要求它先读全文，按其中的规则和输出格式执行 |
| 本块数据 | 分块文件路径；说明它就是 `{{PAYLOAD}}`，`pass`、`round` 以文件里的为准 |
| 本块用例 | `case_ids` 清单；只判这些用例的当前轮 |
| run.json | 路径；只在需要核对原始记录时读 |
| 边界 | 逐条独立判，不互相参考；不读其他分块文件；不写文件；除读上面两个文件外不调用其他工具 |

子代理任务说明模板：

```
你是呼入机器人文本评测的独立判分员，这一轮只判下面这一块用例。

1. 读 <CLAUDE_PLUGIN_ROOT>/references/judge-prompt.md 全文，按它的判定规则和输出格式执行。
2. 读分块文件 <chunk.json>，它就是 {{PAYLOAD}}：pass=<p>，round=<r>，本块 case_id：<id、id、…>。
3. 只判这些用例的当前轮（第 <r> 轮）；逐条独立判，不互相参考，不读其他分块。
4. 只输出一个 JSON 对象，格式同 judge-prompt.md 的「输出」一节：pass、round 原样带上，cases 里每条用例一个结论。不写文件，除读上面两个文件外不调用其他工具。
5. run.json 在 <run.json>，只在需要核对原始记录时读。
```

## 每个子代理交回什么

一个 JSON 对象（可能带代码围栏或前后解释，写回时会取第一个完整 JSON 对象）：

```json
{
  "pass": 1,
  "round": 2,
  "cases": [
    {
      "case_id": "CASE-001",
      "turn_judgements": [
        {
          "turn_id": "CASE-001-T2",
          "main": "通过",
          "reason": "一句话说明为什么",
          "evidence": "正式回复原文",
          "confidence": 0.9,
          "guardrail": "",
          "ack": { "level": "无独立承接语", "items": {}, "note": "本轮没有独立承接语气泡" }
        }
      ],
      "case_level": { "result": "不适用", "reason": "未到最后一轮" },
      "overall": "通过"
    }
  ]
}
```

- 每条用例一个结论，`turn_judgements` 只给当前轮；`main` 只能是 `通过` / `失败` / `待人工`（`setup_only` 轮记 `不适用`），`overall` 只能是 `通过` / `失败` / `待人工` / `重放不稳定`。
- `overall` 就是这条用例本轮的状态，由你决定：`main` 是 `失败` / `待人工` 时 `overall` 必须是同一个值；`replay_divergence` 非空时 `overall` 必须是 `重放不稳定`。脚本只做一致性校验，矛盾的结果不会写回，会退回让你重判。
- 不是最后一轮（`current_turn.is_last_turn` 为 `false`）时，`case_level.result` 必须写 `不适用`。
- 证据必须来自分块文件里的消息原文；证据不足记 `待人工`，不要猜。
- 逐条独立判：一条用例的结论只取决于它自己的预期和会话记录，不拿同块其他用例的结果来校准。

## 写回

把每个子代理的返回存成文件（建议放在 `<run.json 同目录>/judge/pass<p>-round<r>/judge-<序号>.json`），逐个写回：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/run-cases.mjs" apply "<run.json>" "<judge-1.json>" --pass <p> --round <r>
```

- `apply` 把 `turn_judgements` 写进对应轮次记录的 `judgement` 和 `ack`，用例状态取子代理给的 `overall`（一致性校验见 `eval-run.md` 的「写回规则」），并把本遍淘汰的用例记进该遍的 `eliminated`。
- `apply` 的 `errors` 非空（评判结果自相矛盾、缺当前轮判定）：只重发那一块让子代理重判，不要自己替它填结论。
- `apply` 的 `pending` 非空：本轮还有用例没判，先补齐再进入下一轮。
- 某个子代理的返回解析不了：只重发那一块，要求“只输出 JSON”；仍失败则中止运行并记 `failed`，不要把用例判成失败。
- `apply` 输出的 `survivors` 是下一轮的参与者；为空时本遍结束。

## 不要做的事

- 不要自己读 `run.json` 手工拼 payload；用 `chunks` 生成的块。
- 不要替子代理判分或改它的结论；`apply` 报矛盾时只重发那一块。
- 不要把上一轮的判分结果、执行日志或你的推测放进子代理的输入。
- 不要让一个子代理判多块，也不要把同一块发给多个子代理各判一遍再挑一个。
- 不要在子代理还没全部返回时进入下一轮。
