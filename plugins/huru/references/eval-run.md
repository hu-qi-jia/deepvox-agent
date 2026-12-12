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

1. 插件提供 `huru_test` MCP 工具（见 `text-test.md`）。批量执行脚本 `run-cases.mjs` 通过本机桥接（`http://127.0.0.1:47820/rpc`）调用它；扩展没连上时脚本会停下并报告。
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
8. **每块一个独立 judge 子 agent**：本轮采集成功的用例按 6 ~ 8 条一块切开（尽量同场景一块），每块交给一个新的子 agent 并行判；每个子 agent 只接收本块证据和预期，不接收执行过程、历史判分或你的推测。分块和写回见 `judge-chunks.md`。
9. **每轮结束立即落盘**：先写 `run.json`，再做通知或暂停。
10. **报告只从 `run.json` 生成**，不要手工拼报告。
11. **每次都弹表单**：任何一次执行（新建运行、复测、续跑）开始前都必须用 AskUserQuestion 问完第 1 步的四项。不得因为上一轮对话里讨论过、评测集里有默认 `repeat`、或 `run.json` 里已有旧值就跳过或自行替用户决定。
12. **脚本不判分**：脚本只负责跑测评和记录。所有判分（通过 / 失败 / 待人工 / 重放不稳定）都由子代理给出；脚本的机械检查只作参考。采集不到回复（阻塞）和重放不一致由脚本如实记录，它们是采集结果，不是对机器人回复的判分。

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

脚本每轮开始还会再预检一次；这里只是提前确认，避免初始化完才发现没登录。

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

外层按 pass，内层按 round。每一遍都从第 1 轮、全部用例重新开始。每一轮固定三步：**脚本跑一轮 → 分块交子代理并行判 → 写回**，然后才通知 / 暂停、进入下一轮。

```
for pass in 1..repeat:
  for round in 1..effective_target:
    summary = run-cases.mjs <run.json> --round <round> --pass <pass>    # 3.1 采集 + 机械检查 + 落盘
    if summary.aborted: 按「异常处理」停下
    if summary.needs_semantic 非空:                                      # 3.2
      chunks = run-cases.mjs chunks <run.json> --pass <pass> --round <round>
      每块起一个子 agent，并行判（见 judge-chunks.md）
      run-cases.mjs apply <run.json> <judge.json> ...
    通知 / 暂停                                                          # 3.3
```

参与下一轮的用例由脚本按规则算：本轮 `通过` 且 `turns` 长度大于当前轮次的用例进入下一轮；状态为 `失败`、`待人工`、`阻塞`、`重放不稳定` 的用例本遍不再执行。`participants` 为空时本遍结束。

#### 3.1 脚本跑一轮（由 run-cases.mjs 执行）

这一步不要自己逐条调用 `huru_test`，交给脚本：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/run-cases.mjs" "<run.json>" --round <r> --pass <p>
```

脚本按本文的规则执行，下面这些不要再手工做一遍：

- **轮优先**：每条用例新开一个会话，一次 `run_case` 重放第 1..r 轮，只发送评测集里的原始 `user_input`；一次只跑一个会话，用例顺序执行。
- **只认正式回复**：`response_stream`、`handoff`、`类型：正式回复`、`类型：转人工话术` 算回复；沉默提醒、开场白、承接语不算。
- **只判当前轮**：第 1..r-1 轮只用于重放，并和上一轮记录做一致性检查（场景、会话结束状态、有没有正式回复；文字不同不算）。判分由子代理做。
- **失败即停**：子代理判为失败、待人工、重放不稳定的用例，本遍立即淘汰。
- **重试一次**：某一轮发送 / 轮询失败、超时或没有正式回复时，先 `clean` 再整条重试一次；仍不行记 `阻塞`（重放轮没有正式回复而上一轮有时记 `重放不稳定`）。
- **登录态失效**（`auth: unauthorized` 或 HTTP 401 / 403）：立刻停下，状态记 `failed`，退出码 3。
- **每条落盘**：每条用例跑完立即写回 `run.json`；同一遍同一轮重跑时替换旧记录。默认断点续跑：本轮已有记录的用例不重跑，要整轮重采加 `--rerun`。
- **机械检查（只作参考）**：`required_literal` / `forbidden_literal` 逐字护栏、场景路径（`expected_scene` / `expected_scene_path`）按规则核对，结果写进当前轮的 `mechanical`，并带进分块数据。脚本不据此下结论。
- **不判分**：当前轮有正式回复的用例一律记 `待判`，全部交给子代理。脚本不给出「通过 / 失败 / 待人工」。
- **预检**：每轮开始先 `probe` 一次；登录态不对、扩展没连上、页面机器人 id 与 `run.robot_id` 不一致时停下并报告。

脚本把消息映射成运行记录（`scene`、`message_type`、`thinking_ms`、`reply_part_role`、`record_id`、`call_id`），结构见 `run-state.md`。

可选参数：`--cases <id,id>` 只跑指定用例；`--rpc <url>` 换桥接地址；`--turn-timeout <ms>` 调每轮等待（不低于 20000）；`--no-probe` 跳过预检。

脚本输出一份 JSON 汇总：

| 字段 | 含义 |
| --- | --- |
| `participants` | 本轮参与的用例 |
| `ran` / `resumed` | 本次实际跑的 / 续跑跳过的用例 |
| `already_judged` | 本轮已经有结论的用例（续跑时跳过；`case_id`、`turn_id`、`status`、`reason`） |
| `needs_semantic` | 本轮待判、交给子代理的用例（`case_id`、`turn_id`、`mechanical_issues`、`scene_note`、`replay_divergence`） |
| `eliminated` | 本轮已淘汰的用例（`case_id`、`status`、`reason`），只可能是采集问题（阻塞、重放不稳定） |
| `errors` | 没能跑的用例和原因（例如上一轮还没判完） |
| `warnings` | 提示（例如跳过重放一致性检查） |
| `aborted` | 非空表示本轮中止（`reason`、`message`） |

`errors` 非空时先处理，不要当作本轮已完成。

#### 3.2 分块评判与写回

`needs_semantic` 非空时，把这些用例交给子代理判。分块、派发和输出格式见 `${CLAUDE_PLUGIN_ROOT}/references/judge-chunks.md`：

1. 切块：`node "$CLAUDE_PLUGIN_ROOT/scripts/run-cases.mjs" chunks "<run.json>" --pass <p> --round <r>`。脚本按场景切成 6 ~ 8 条一块，每块写一份 payload 文件。
2. 派发：每块起一个新的 `general-purpose` 子 agent，同一条消息里一起发，并行判。子 agent 拿到 `judge-prompt.md` 的规则、本块 payload 文件路径、`pass`、`round`、本块 `case_id`，只判这些用例的当前轮，逐条独立判。
3. 写回：把每个子 agent 的返回存成文件，逐个执行 `node "$CLAUDE_PLUGIN_ROOT/scripts/run-cases.mjs" apply "<run.json>" "<judge.json>" --pass <p> --round <r>`。

写回规则（由 `apply` 执行）：

- 按 `case_id` 和 `turn_id` 把 `turn_judgements` 写进当前轮次记录的 `judgement`；每项里的 `ack` 写到该轮次的 `ack`。
- **用例状态就是子代理给的 `overall`**（`通过` / `失败` / `待人工` / `重放不稳定`）。脚本只做一致性校验，不替子代理改结论：
  - `main` 是 `失败` / `待人工` 而 `overall` 不是同一个值 → 矛盾；
  - `overall` 是 `重放不稳定` 而记录里没有重放不一致，或反过来 → 矛盾；
  - 最后一轮用例级判定是 `失败` / `待人工` 而 `overall` 不是同一个值 → 矛盾。
- 矛盾时这条用例不写回，`apply` 的 `errors` 里写明原因；只重发那一块让子代理重判，不要自己替它填结论。
- 不是最后一轮时用例级判定一律忽略（`apply` 记一条警告）；最后一轮没给用例级判定也记一条警告。
- 状态为 `失败`、`待人工`、`阻塞`、`重放不稳定` 的用例记进该遍的 `eliminated`，本遍后续轮次不再执行。
- `apply` 输出的 `pending` 是本轮还没判的用例，非空时先补齐；`survivors` 是下一轮的参与者。
- 本轮没有 `待判` 用例后 `finished_at` 才写。

子 agent 返回解析不了时，只重发那一块并要求“只输出 JSON”；仍失败则中止运行并记 `failed`，不要把用例判成失败。`apply` 的 `errors` 非空时先补齐缺的判定，不要进入下一轮。

#### 3.3 通知与暂停

先算本轮摘要：参与数、通过、失败、待人工、阻塞、重放不稳定，以及每条非通过用例的一句话原因（取记录里的 `note` 或判分 `reason`）。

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
   - 如果最后一轮存在但明显不完整（缺 `finished_at` 或有用例仍为 `待判`），重新执行第 3 步的这一轮：脚本会跳过已采集的用例，只把仍为 `待判` 的重新分块评判；要整轮重采加 `--rerun`。
   - 没有任何 pass：从第 1 遍第 1 轮开始。
6. 弹表单确认：用 AskUserQuestion 问第 1 步的四项，推荐项填 `run.json` 里的原 `options`，用户可以照旧或改成新值。用户确认后把最终 `options` 写回 `run.json`，状态改为 `running`，从断点继续。续跑同样不跳过表单。

## 异常处理

- **`huru_test` 工具不存在**：停止，让用户重启会话；仍没有则升级插件后再重启。
- **`unauthorized`**：登录态失效。脚本会停下（退出码 3，`aborted.reason = auth_unauthorized`），状态 `failed`；让用户刷新页面重新登录。
- **扩展未连接**：脚本会停下（`aborted.reason = extension_not_connected` 或 `bridge_unreachable`）；让用户打开配置页并确认扩展图标状态。
- **页面机器人 id 与 `run.robot_id` 不一致**：脚本预检时停下（`aborted.reason = robot_mismatch`），避免测错机器人。
- **采集失败或超时**：脚本先 `clean` 再整条重试一次；仍失败记 `阻塞`。
- **采集只有沉默提醒**：按未回复处理，重试一次；仍只有提醒记 `阻塞`。
- **桥接只回了一句错误**：某一轮发送 / 轮询失败或超时时，桥接会丢掉逐轮明细，只返回一句错误。脚本照样按采集失败处理（清理后整条重试一次，仍失败记 `阻塞`），但 `note` 里写不出是哪一轮、什么状态。
- **judge 输出无法解析**：只重发那一块；仍失败中止运行，记 `failed`，不要把所有用例判失败。
- **用户中断**：`run.json` 已按条落盘，下次可续跑。

## 不要做的事

- 不要跳过第 1 步的表单直接开跑；不要用旧配置、默认值或自己的推测替用户填表。
- 不要用 UI 自动化、SIP 或测试页面点击；只走 `huru_test`。
- 不要自己逐条调用 `huru_test` 跑用例；交给 `run-cases.mjs`，你只负责分块派发、写回和通知。
- 不要让脚本或你自己替子代理判分；`apply` 报矛盾时只重发那一块，不要自己填结论。
- 不要并行跑多个用例；平台只有一个文本测试会话。
- 不要在评测过程中修改机器人配置。
- 不要把承接语、沉默提醒、开场白算进主判定。
- 不要记录达芬奇耗时；只记录平台返回的思考耗时。
- 不要用上一遍的结果影响下一遍；每一遍都是独立完整序列。
