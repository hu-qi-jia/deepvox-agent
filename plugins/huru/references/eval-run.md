# 阶段三：执行评测

## 这个阶段做什么

按轮次评测呼入机器人：

- 第 r 轮新开一个文本会话，重放第 1..r 轮，等第 r 轮正式回复稳定后再判定。
- 只判当前轮；前 r-1 轮只用于重放和一致性检查。
- 任何非 `setup_only` 轮失败、待人工、阻塞或重放不稳定，该用例本遍立即停止，不进入后续轮次。
- `repeat=N` 表示 N 遍完整序列：`1-2-3-4 / 1-2-3-4`，每遍都从第 1 轮重新开始，互不继承淘汰结果。
- 每轮落盘，可中断续跑；结束后生成 Markdown 报告。

评测集结构见 `${CLAUDE_PLUGIN_ROOT}/references/dataset-schema.md`，`run.json` 结构见 `${CLAUDE_PLUGIN_ROOT}/references/run-state.md`，文本测试接口见 `${CLAUDE_PLUGIN_ROOT}/references/text-test.md`；外挂的评测 SOP（`docs.evalRules.path`，见 `addons.md`）存在时作为覆盖与判定口径的补充。

## 前置条件

1. 插件提供 `huru_test` MCP 工具（见 `text-test.md`）。
2. Chrome 扩展已连接，浏览器已登录平台，当前打开的是目标机器人的配置页。
3. 同一机器人同一时间只有一个文本测试会话，所以用例必须串行执行，不得并行调用 `huru_test`。
4. 评测集符合 schema 2.x，且已通过 `scripts/validate-dataset.mjs`。
5. 本阶段只读机器人配置，不修改任何场景或全局配置。

如果 `huru_test` 工具不存在，停止并告诉用户：重启 Claude Code 会话；仍没有则升级插件后再重启。

## 硬规则

1. **轮优先**：第 r 轮必须新开会话，按顺序重放 1..r；上一轮正式回复完成后才能发下一轮。
2. **只判正式回复**：`response_stream`、`handoff`、`类型：正式回复`、`类型：转人工话术` 参与主判定；`reminder`（沉默提醒）和 `greeting`（开场白）不算回复。判定细则见 `text-test.md`。
3. **承接语单独观察**：独立承接语气泡按五项三档记录，不改变用例状态。
4. **任何失败即停**：失败、待人工、阻塞、重放不稳定都淘汰该用例；不做恢复轮。
5. **`setup_only` 轮照常发送和重放**，但不判定、不淘汰。
6. **repeat 按遍执行**：表单 repeat 覆盖用例自带的 `repeat`。
7. **超时重试一次**：采集失败先清理会话再重试一次；仍失败记 `阻塞`。
8. **每轮一个独立 judge 子 agent**：它只接收本轮证据和预期，不接收执行过程、历史判分或你的推测。
9. **每轮结束立即落盘**：先写 `run.json`，再做通知或暂停。
10. **报告只从 `run.json` 生成**，不要手工拼报告。
11. **每次都弹表单**：任何一次执行（新建运行、复测、续跑）开始前都必须用 AskUserQuestion 问完第 1 步的四项。不得因为上一轮对话里讨论过、评测集里有默认 `repeat`、或 `run.json` 里已有旧值就跳过或自行替用户决定。

## 执行流程

### 第 0 步：找到并校验评测集

1. 用户给了路径就用用户的。
2. 否则在 `03-测试记录/评测集/` 下找 `*.json`，优先 `dataset.status === "confirmed"`，取修改时间最新的一个。
3. 有多个同等候选且无法判断时，用 AskUserQuestion 让用户选，不要把多个评测集混在一起跑。
4. 如果 `dataset.status` 存在且不是 `confirmed`：停止，告诉用户先走阶段二补齐并确认。用户明确要求“草稿也跑”时才继续，并把这条记入 `warnings`。
5. 校验：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/validate-dataset.mjs" "<评测集路径>"
```

- 有 `errors`：停止，逐条告诉用户，不自动补内容。补评测集属于阶段一 / 阶段二。
- 只有 `warnings`：继续，并把 warnings 写入 `run.json` 的 `warnings`。

### 第 1 步：表单

**这一步不能跳过，也不能替用户决定。** 每次执行都用 AskUserQuestion 把下面四项一次问完。

- 本次对话里用户已经说过的值、上一次运行的 `options`、评测集里的默认 `repeat`，都只能作为推荐项填进选项里让用户确认，不能拿来直接开跑。
- 找不到评测集需要用户选文件时，同样用 AskUserQuestion，不要自己挑一个就跑。
- 用户回答之前不要调用 `huru_test`，也不要初始化运行目录。

1. **重复次数（repeat）**
   - 标准 3（推荐）：稳定性优先，耗时约为快速的 3 倍。
   - 快速 1：首次冒烟或时间紧张。
   - 高级 5：上线前回归。
   - 自定义：用户输入任意正整数。
2. **目标轮次**
   - 全部轮次（推荐）：跑到评测集里的最大轮数 `N`。
   - 只测第 1 轮：只验证首轮接待。
   - 自定义：用户指定 1..N。若指定轮次之后还有轮次，跑完时再问是否继续测完。
3. **测试范围**
   - 全部用例（推荐）。
   - 按场景：追问场景名，只跑 `case.scene` 命中的用例。
   - 上次失败用例：在 `03-测试记录/评测运行/`（或 `.eval/`）里找最近一次 `completed` / `stopped` 的运行作为基线，读取它的 `run.json`，挑出所有出现过失败、待人工、阻塞或重放不稳定的用例；没有基线时不要提供这个选项。选中后把基线 `run_id` 记进 `scope.baseline_run`。
4. **测试通知**
   - 仅失败通知（推荐）：每轮结束后只有出现非通过用例才暂停。
   - 每轮通知：每轮结束都暂停，适合盯首轮表现。
   - 关闭通知：不暂停，直到跑完或全部淘汰。

表单答案换算成：

```json
{
  "repeat": 3,
  "target_round": 4,
  "scope": { "mode": "all" },
  "notify": "failure_only"
}
```

`scope` 还可能是 `{ "mode": "scenes", "scenes": ["故障报修问答"] }` 或 `{ "mode": "failed", "baseline_run": "20261208-153000-10312" }`。

### 第 2 步：预检与初始化

1. 调用 `huru_status` 确认扩展已连接，并拿到当前机器人 id。用户没指定机器人时使用当前页面的机器人，并在开场说明。
2. 调用 `huru_test` 的 `probe`（见 `text-test.md`）：

```json
{ "action": "probe", "robotId": "<id>" }
```

- `auth: "ok"`：继续。
- `auth: "unauthorized"`：停止，让用户刷新页面并确认登录。
- `auth: "error"` 或其他值：停止，把 `authError` 告诉用户，检查扩展连接后重试。

3. 如果范围是 `scenes` 或 `failed`，先过滤评测集：
   - 读取原评测集，只保留命中的 cases，写一份临时评测集（例如 `<项目>/.eval/.scope-dataset.json`）。
   - 原始评测集不要改动。
   - 过滤后为空：停止并告诉用户没有符合条件的用例。

4. 初始化运行：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/init-run.mjs" \
  --dataset "<评测集路径>" \
  --robot "<robotId>" \
  --repeat <n> \
  --target-round <n> \
  --scope '<scope-json>' \
  --notify <mode>
```

脚本会输出 `run_id`、`out_dir`、`run_json`。记下 `run_json`，后续所有状态都写这个文件。

5. 捕获配置指纹（用于续跑时判断配置是否变过）。按顺序找第一个存在的目录：

- `02-整合后材料/已定稿/场景配置`
- `02-整合后材料/已定稿`
- `场景配置`

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/fingerprint.mjs" "<目录>"
```

把输出的 `{captured_at, files, digest}` 合并进 `run.json`：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/update-run.mjs" merge "<run.json>" "<patch.json>"
```

没有配置快照目录时跳过，并在 `warnings` 里记一条“未捕获配置指纹”。

6. 状态改为 `running`：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/update-run.mjs" set-status "<run.json>" running
```

### 第 3 步：逐遍逐轮执行

外层按 pass，内层按 round。每一遍都从第 1 轮、全部用例重新开始。

```
for pass in 1..repeat:
  survivors = 范围内所有用例
  for round in 1..effective_target:
    participants = survivors 中 turns 长度 >= round 的用例
    if participants 为空: 结束本遍
    for case in participants:
      record = runCase(case, round)
    judgements = judgeRound(pass, round, records)   # 一个独立子 agent
    merge judgements, 落盘本轮
    survivors = 本轮通过且 turns 长度 > round 的用例
    通知/暂停
```

#### 3.1 跑一个用例（当前第 r 轮）

调用一次 `huru_test` 的 `run_case`，一次发送 1..r 轮：

```json
{
  "action": "run_case",
  "robotId": "<id>",
  "turns": [
    { "turnId": "CASE-001-T1", "userInput": "我家洗衣机坏了，想报修" },
    { "turnId": "CASE-001-T2", "userInput": "家用的滚筒洗衣机，昨天坏的" }
  ],
  "timeoutMs": 30000,
  "pollIntervalMs": 1000,
  "quietPolls": 3,
  "readyDelayMs": 500
}
```

- 只发送评测集里的原始 `user_input`，不要改写、不要补充标点。
- 每轮默认最多等 30 秒；机器人生成慢时可调到 45 秒，不要低于 20 秒。
- 不要自己另发 `clean` 或 `speak`，`run_case` 内部会清理旧会话、开新会话并等待就绪。
- 参数、返回结构和“什么算正式回复”见 `text-test.md`。返回里要取的是：每轮的 `status`、`messages`、`ended`、`reminderOnly`、`waitedMs`，以及 `callId` 和测试编号 `recordId`。

把每个 turn 的消息映射成运行记录：

```json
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
```

映射规则：

- `scene`：取 `message.name`；没有时从 `subContext` 里截取 `场景：` 到 ` |` 之间的文本。
- `message_type`：从 `subContext` 截取 `类型：` 后的值。
- `thinking_ms`：优先 `message.diagnosis.thinkingTiming.totalMs`，否则从 `subContext` 的 `思考耗时：(\d+)ms` 提取，没有就留空。
- `reply_part_role`：`message.diagnosis.replyPartRole`，没有就留空。
- `record_id`：取 `run_case` 返回的 `recordId`，写进每条轮次记录。它是平台「测试记录」里的测试编号（测试记录列表的「通话id」列展示的就是它），`call_id` 则是 `DEEPVOX_...` 的通话 ID，两者都保留。
- 用户消息也保留（`speaker: "USER"`），供 judge 对齐轮次。
- 同一轮的 `FIRST` + `CONTINUATION` 是多段正式回复，不要当成两个不同轮次。

采集结果处理：

- `status` 为 `replied` 或 `ended`：正常。
- `status` 为 `send_failed`、`poll_failed`、`timeout`：
  - 如果错误是登录失效，直接中止整个运行，状态记 `failed`。
  - 否则清理后重试整条用例一次（重新调用 `run_case`，从第 1 轮开始）。
  - 重试仍失败：用例记 `阻塞`，在记录里写 `note`（哪一轮、什么错误、重试结果），本轮不再判它。
  - `reminderOnly: true` 说明只有沉默提醒，没有正式回复，按采集失败处理。
- `status` 为 `not_run`：说明会话提前结束或前一轮失败，当前轮没有真正发出；按 `阻塞` 处理。
- `ended: true` 出现在第 r 轮：正常，机器人用转人工话术结束了会话，继续判第 r 轮。
- `ended: true` 出现在重放轮（< r）：说明本轮重放提前结束，记 `重放不稳定`，不判。

**重放一致性检查**（只检查第 1..r-1 轮）：

- 对照同一遍第 r-1 轮里同一 `turn_id` 的记录。
- 出现以下任一情况记 `replay_divergence`：
  - 实际场景与上一轮记录不同；
  - 上一轮该轮结束后会话仍在，本轮提前 `ended`，或反之；
  - 上一轮有正式回复，本轮该轮没有正式回复（在重试后仍然如此）。
- 不要因为回复文字不同就判重放不稳定：大模型措辞会变，文字差异本身不算，除非场景、动作或会话结束状态变了。
- 没有上一轮记录（例如异常续跑）时跳过检查，并在 `warnings` 里记一条。

用例本轮记录：

```json
{
  "case_id": "CASE-001",
  "status": "待判",
  "turns": [
    {
      "turn_id": "CASE-001-T1",
      "turn_no": 1,
      "user_input": "...",
      "call_id": "DEEPVOX_...",
      "record_id": 14355939,
      "status": "replied",
      "waited_ms": 4200,
      "reminder_only": false,
      "ended": false,
      "messages": []
    }
  ],
  "replay_divergence": null
}
```

#### 3.2 一轮判分

本轮所有采集完成后，先筛出本轮可判用例：`turns[round - 1].setup_only !== true`。

- 当前轮是 `setup_only` 的用例不进入 judge，直接记 `通过`（`judged: false`），有后续轮次就继续。
- 如果本轮没有可判用例，跳过 judge 调用，直接落盘本轮。

把可判用例一次性交给**一个独立 judge 子 agent**。

构造 payload：

```json
{
  "pass": 1,
  "round": 2,
  "cases": [
    {
      "case_id": "CASE-001",
      "title": "...",
      "conversation": { "mode": "single_scene", "expected_scene_path": ["...", "..."] },
      "turns": [ "评测集里第 1..r 轮的预期，原样传入" ],
      "history": [ "本轮采集的第 1..r 轮，含每轮消息" ],
      "current_turn": { "turn_id": "CASE-001-T2", "turn_no": 2 },
      "replay_divergence": null
    }
  ]
}
```

- `history[].messages` 用 3.1 映射后的消息。
- `turns` 传评测集原对象，保留 `required_points`、`forbidden_points`、`critical_checkpoints` 等字段。
- 用例级 `result_criteria` / `process_criteria` 一并传入；judge 只在最后一轮判它们。
- 不要把上一轮的判分结果、你的猜测或执行日志放进 payload。

派发方式：

1. 读取 `${CLAUDE_PLUGIN_ROOT}/references/judge-prompt.md` 的完整内容。
2. 把其中 `{{PAYLOAD}}` 替换成本轮 payload。
3. 用 Agent 工具起一个**新的** `general-purpose` 子 agent，description 写“第 X 遍第 Y 轮判分”。提示词就是替换后的全文，并要求它只返回 JSON、不写文件、不调用其他工具。
4. 不要用 fork，也不要复用上一轮的 judge；每轮都必须是独立上下文。

解析返回：

- 返回里可能包着解释或代码围栏，取第一个完整 JSON 对象。
- 解析失败：重发一次，明确要求“只输出 JSON”。
- 仍失败：这是判分基础设施故障，中止运行并记 `failed`，不要把用例判成失败。

合并判分：

- 按 `case_id` 和 `turn_id` 把 `turn_judgements` 写进对应轮次记录；每项里的 `ack` 写到该轮次的 `ack` 字段。
- 用例状态按以下优先级确定：
  1. `replay_divergence` 非空 → `重放不稳定`；
  2. 任一非 `setup_only` 轮 `main` 为 `失败` → `失败`；
  3. 任一非 `setup_only` 轮 `main` 为 `待人工` → `待人工`；
  4. `case_level.result` 为 `失败` / `待人工` → 同名状态；
  5. 其余 → `通过`。
- `setup_only` 轮即使 judge 给了判定也忽略。
- 用例状态为 `失败`、`待人工`、`阻塞`、`重放不稳定` 时，本遍后续轮次不再执行该用例。

落盘本轮：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/update-run.mjs" append-round "<run.json>" "<round.json>"
```

`round.json`：

```json
{
  "pass": 1,
  "round": 2,
  "started_at": "2026-12-08T15:32:00+08:00",
  "finished_at": "2026-12-08T15:35:10+08:00",
  "cases": []
}
```

#### 3.3 通知与暂停

先算本轮摘要：参与数、通过、失败、待人工、阻塞、重放不稳定，以及每条非通过用例的一句话原因（取 judge 的 `reason`）。

暂停条件：

- `notify = every_round`：每轮都暂停。
- `notify = failure_only`：本轮出现任一非通过用例才暂停。
- `notify = off`：不暂停。
- 没有幸存用例、或已到目标轮次且不再继续时，不暂停，直接收尾。

暂停前先把状态改成 `paused`，用户回答后再改回 `running`。

暂停问题（AskUserQuestion）：

- 继续测下一轮（推荐）
- 停止并出报告

用户选“停止”：

- 状态记 `stopped`。
- 生成报告，返回摘要。

用户选“继续”：进入下一轮。用户想先改配置再测，由用户自己操作；本阶段不代改配置，也不自动复测。

**目标轮次之后的处理**：

当 `round == target_round`、评测集还有更多轮次、且仍有幸存用例时，额外问一次：

- 停止并出报告（推荐）
- 继续测完剩余轮次

选“继续”后，把 `effective_target` 提到评测集最大轮数，并把 `options.continued_beyond_target` 记为 `true`；此后不再按通知模式暂停，直到跑完或全部淘汰。选“停止”则按目标轮次完成处理，状态记 `completed`。

**遍与遍之间**：当前遍结束（没有幸存用例或到达 `effective_target`）后，如果还有下一遍，直接从第 1 轮开始，不继承上一遍的淘汰结果。若通知模式要求，遍内每轮照常暂停。

### 第 4 步：收尾与报告

1. 状态改为 `completed`（跑完目标/全部轮次）或保持 `stopped`/`failed`。
2. 生成报告：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/build-report.mjs" "<run.json>"
```

默认写到 `run.json` 同目录的 `report.md` 和 `report.html`：前者是 Markdown 文本报告，后者是气泡对话视图（用户 / 机器人消息分列，带测试编号、场景、类型和思考耗时）。

3. 用简短中文向用户汇报：
   - `run_id`、机器人、评测集、repeat、目标轮次。
   - 每遍每轮的通过/失败数量。
   - 失败、待人工、阻塞、重放不稳定的用例清单和原因。
   - 报告路径（`report.md` 和气泡对话版 `report.html`）。
   - 如需复测，告诉用户可以用“复测失败用例”开一次新运行（`scope.mode = "failed"`，基线为本次 `run_id`）。
4. **展示非通过用例的对话轮次（必做）**：对每条失败 / 待人工 / 阻塞 / 重放不稳定的用例，取它在本遍最后一次落盘的记录，按下面格式逐轮列出。通过的用例不展开，只给 `report.html` 路径。

   ```
   CASE-003 · 家电与电器咨询 · 失败（第1遍第2轮）
     T1 用户：我家洗衣机坏了，想报修
        机器人：您好，请问是商用还是家用设备？
     T2 用户：家用的滚筒
        机器人：已经帮您安排上门。   ← 失败：未追问设备类型就承诺上门
   ```

   - 用户行写 `user_input` 原文；机器人行写该轮正式回复原文（`FIRST` + `CONTINUATION` 按顺序拼接），承接语、沉默提醒、开场白不写。
   - 判定不通过的轮次在机器人行末尾标 `← 失败：<reason>`；采集异常的轮次标 `← 采集：<status>`。
   - 原文照抄，不改写、不截断、不用“等 N 条”代替。
5. **更新台账（必做）**：项目根目录 `台账.md` 的「评测」表里更新「最近一次评测」（`run_id`、通过率、报告路径）和「已知问题」（本次非通过用例的一句话原因）；本次新发现的限制追加到「未决问题与已知限制」。台账不存在时按 `${CLAUDE_PLUGIN_ROOT}/templates/台账.md` 新建（`{{CLIENT}}` 换成客户名，`{{DATE}}` 换成当天日期）。只改对应的行，不重写整页。
6. **询问是否走达芬奇排查（每次都问）**：报告和台账更新完后，用 AskUserQuestion 问用户「是否通过达芬奇排查？」，选项「排查未通过用例」和「不用」。选排查就按 `${CLAUDE_PLUGIN_ROOT}/skills/davinci/SKILL.md` 的流程，对本次未通过用例的测试编号逐个查询并汇报；选不用就结束。本次没有未通过用例时也照问一句，并说明可以按测试编号查任意用例的模型链路。

通过的用例不要逐条粘贴完整对话；非通过用例按上面的格式展示轮次，完整细节仍在报告里。

## 续跑

用户说“继续上次评测”或给出 `run_id` 时：

1. 在 `03-测试记录/评测运行/<run_id>/run.json`（或 `.eval/<run_id>/run.json`）找到状态文件。
2. 状态是 `completed`：告诉用户已跑完，建议用“复测失败用例”开新运行，不要直接续跑。
3. 校验评测集文件仍存在。
4. 如果 `config_fingerprint` 非空，重新计算并比对：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/fingerprint.mjs" --check "<run.json>" "<配置目录>"
```

- 不一致：列出变化文件，问用户“配置已变化，仍继续 / 停止”。继续则把新指纹写回，并记一条 warning。
- 一致：直接继续。

5. 找到断点：
   - 最后一个已落盘的 pass/round。
   - 如果最后一条 round 已完整，下一轮从 `round + 1` 开始，幸存者取该轮 `通过` 且还有后续轮次的用例。
   - 如果最后一轮存在但明显不完整（缺 `finished_at` 或有用例仍为 `待判`），重跑该轮。
   - 没有任何 pass：从第 1 遍第 1 轮开始。
6. 弹表单确认：用 AskUserQuestion 问第 1 步的四项，推荐项填 `run.json` 里的原 `options`，用户可以照旧或改成新值。用户确认后把最终 `options` 写回 `run.json`，状态改为 `running`，从断点继续。续跑同样不跳过表单。

## 异常处理

- **`huru_test` 工具不存在**：停止，让用户重启会话；仍没有则升级插件后再重启。
- **`unauthorized`**：登录态失效。停止本次运行，状态 `failed`，让用户刷新页面重新登录。
- **扩展未连接**：停止，让用户打开配置页并确认扩展图标状态。
- **页面机器人 id 与 `run.robot_id` 不一致**：停止，避免测错机器人。
- **MCP 调用超时**：先调用 `huru_test {action:"clean"}` 清理可能残留的会话，再重试一次；仍失败记 `阻塞`。
- **采集只有沉默提醒**：按未回复处理，重试一次；仍只有提醒记 `阻塞`。
- **judge 输出无法解析**：重发一次；仍失败中止运行，记 `failed`，不要把所有用例判失败。
- **用户中断**：`run.json` 已按轮落盘，下次可续跑。

## 不要做的事

- 不要跳过第 1 步的表单直接开跑；不要用旧配置、默认值或自己的推测替用户填表。
- 不要用 UI 自动化、SIP 或测试页面点击；只走 `huru_test`。
- 不要并行跑多个用例；平台只有一个文本测试会话。
- 不要在评测过程中修改机器人配置。
- 不要把承接语、沉默提醒、开场白算进主判定。
- 不要记录达芬奇耗时；只记录平台返回的思考耗时。
- 不要用上一遍的结果影响下一遍；每一遍都是独立完整序列。
