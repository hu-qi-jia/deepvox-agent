# 评测集结构（schema 2.2）

评测集是一份 JSON，`/huru:eval` 的三个阶段共用：阶段一（外挂的出题指南）生成骨架，阶段二（`eval-expect.md`）补预期，阶段三（`eval-run.md`）消费。完整示例见 `../assets/example-dataset.json`。

## 1. 根对象

```json
{
  "schema_version": "2.2",
  "dataset": {
    "id": "DS-20261208-01",
    "version": "1",
    "name": "故障报修问答 · 第一轮",
    "profile": "standard",
    "status": "confirmed",
    "created_at": "2026-12-08T10:00:00+08:00",
    "robot_version": "v1",
    "judging_notes": ["承接语独立成泡", "结论允许跨气泡"]
  },
  "sources": [],
  "cases": []
}
```

- `schema_version`：当前为 `2.2`；阶段三（执行评测）只接受 `2.x`。
- `dataset.judging_notes`：本轮判定口径，原样进报告。
- `dataset.test_mode`：可选，`full` / `targeted`；定向复测写 `targeted`。
- `dataset.baseline_run`：可选，复测时记录上一轮 `run_id`。
- `sources`：事实来源。`source_id` 唯一，`type` 可用 `system_prompt`、`prompt`、`scene_rule`、`faq`、`knowledge`、`capability_matrix`、`business_confirmation`。
- `coverage_points`：可选。覆盖点清单，数组，每项 `{id, scene, trigger, expected}`：`id` 唯一（流程分支 `F2.1`、转人工 `H1`、红线 `R3`、知识条目 `K12`），`trigger` 写触发情形，`expected` 写期望机器人行为。老评测集不带这个字段也能用。
- `cases[].coverage`：可选。本用例命中的覆盖点 id 数组，id 必须在 `coverage_points` 里。

## 2. 用例

必需字段：

- `case_id`：稳定唯一 ID，回归靠它关联。
- `title`、`scene`、`category`、`risk`、`priority`。
  - `category`：`normal` / `multi_turn` / `boundary` / `clarify` / `handoff` / `cross_scene` / `redline` / `retrieval` / `colloquial` / `robustness` / `regression`。
  - `risk`：`high` / `medium` / `low`；`priority`：`P0` / `P1` / `P2`，红线用例固定 `P0`。
- `layer`：可选。`smoke` / `regression` / `gold`，用于分层执行。
- `tags`：可选。自由标签，例如缺陷编号 `D1`。
- `source_ids`：本用例依赖的来源。
- `preconditions`、`final_expected`、`expected_action`。
- `critical`：是否关键用例。
- `repeat`：用例自带重复次数；执行阶段的表单 repeat 会覆盖它。
- `side_effect`：`none` / `read` / `write_test` / `write_production_authorized`。
- `turns`：轮次数组，至少一条。

可选：

- `conversation`：`mode`（`single_scene` / `cross_scene`）、`expected_scene_path`（长度必须等于 `turns`）、`carry_over_context`、`language_profile`。
- `result_criteria`、`process_criteria`：用例级金标准，跑完最后一轮时统一判。
- `scene_ambiguity`：相邻场景重叠且业务未裁决时为 `true`，场景归属判待人工。
- `variable_type` / `variable_case`：门店、会员、订单等业务变量的覆盖标记。
- `coverage`：本用例命中的覆盖点 id 数组，id 必须在顶层 `coverage_points` 里。

## 3. 轮次

每个 `turn`：

- `turn_id`、`turn_no`、`user_input`：必需。`user_input` 按原话执行，执行时不得纠正口语。
- `setup_only`：可选。`true` 时照常发送、参与重放，但不判定、不淘汰。
- `expected_scene`、`expected_state`、`expected_action`。
- `required_points`、`forbidden_points`：本轮正式回复必须包含 / 不得包含的语义点。
- `required_literal`、`forbidden_literal`、`literal_mode`：逐字护栏，默认 `contains`。
- `critical_checkpoints`：逐轮检查点。每项含 `checkpoint_id`、`type`、`critical`、`description`、`expected`、`dimension`、`judge_method`、`basis_source_ids`、`system_protocol_refs`。
- `scene_transition`：`none` / `switch` / `return` / `clarify`。
- `language_patterns`：本轮用了哪几种口语特征，取值 `reduplication`、`filler`、`inversion`、`verbosity`、`homophone`、`near_miss`、`entity_misread`、`number_spoken`、`fragment`、`self_correction`、`digression`、`pronoun`、`hedge`、`multi_question`、`rhetorical`、`emotion`。按画像自然出现，不要求每条都有；示例和预期见外挂的出题指南，没有出题指南时这个字段可以留空。
- `normalized_intent`：去掉口语噪声后的标准意图。
- `judge_type`：`rule` / `ai` / `hybrid`。
- `on_fail`：`stop` / `continue` / `recovery`。阶段三当前统一按“任何失败即停”执行，`continue` 会被忽略并在报告里注明。
- `format_guardrails`：可选，首字标点、必要前缀、禁止前缀、禁止词。

## 4. 用例级判定准则

`result_criteria`（结果正确性）每项：

- `criterion_id`、`description`、`expected`。
- `basis_source_ids`：至少一项。
- `system_protocol_refs`：涉及动作时填写。
- `judge_method`：固定 `ai`；明确禁止词另设 `rule` 护栏。
- `critical`：是否关键。

`process_criteria`（过程正确性）每项：

- `criterion_id`、`description`、`expected`。
- `evidence_turn_ids`：覆盖哪些轮次。
- `basis_source_ids`、`system_protocol_refs`。
- `category`：`flow` / `scene_recognition` / `language_understanding`。
- `judge_method`：必须 `ai`。
- `critical`：是否关键。

## 5. 执行阶段的硬要求

- `dataset.status` 必须是 `confirmed`；`draft` 只能用于生成阶段。用户明确要求“草稿也跑”时才可例外，并记入运行警告。
- 每个非 `setup_only` 轮至少要有一种逐轮预期：`required_points`、`forbidden_points`、`expected_action`、`expected_scene`、`critical_checkpoints` 或 `required_literal`。缺了会判“数据集不完整”，该用例不执行。
- `conversation.expected_scene_path` 如果存在，长度必须等于 `turns`。
- 评测集里的用户输入必须按原话发送，不做书面化改写。
- 执行阶段不修改机器人配置；发现配置问题只写进报告。

## 6. 最小示例

```json
{
  "schema_version": "2.2",
  "dataset": { "id": "DS-DEMO", "version": "1", "name": "演示", "status": "confirmed" },
  "sources": [
    { "source_id": "SRC-SCENE", "type": "scene_rule", "name": "故障报修问答", "version": "V1", "location": "场景配置快照" }
  ],
  "cases": [
    {
      "case_id": "CASE-001",
      "title": "报修：补充设备类型后转人工",
      "scene": "故障报修问答",
      "category": "normal",
      "risk": "high",
      "priority": "P0",
      "source_ids": ["SRC-SCENE"],
      "preconditions": [],
      "final_expected": "记录故障并转人工",
      "expected_action": "handoff",
      "critical": true,
      "repeat": 1,
      "side_effect": "none",
      "conversation": { "mode": "single_scene", "expected_scene_path": ["故障报修问答", "故障报修问答"] },
      "turns": [
        {
          "turn_id": "CASE-001-T1",
          "turn_no": 1,
          "user_input": "我家洗衣机坏了，想报修",
          "expected_scene": "故障报修问答",
          "expected_action": "ask_device_type",
          "required_points": ["设备类型"],
          "forbidden_points": ["已经安排上门"],
          "judge_type": "hybrid"
        },
        {
          "turn_id": "CASE-001-T2",
          "turn_no": 2,
          "user_input": "家用的滚筒洗衣机，昨天坏的",
          "expected_scene": "故障报修问答",
          "expected_action": "handoff",
          "required_points": ["转人工", "保持手机畅通"],
          "forbidden_points": ["已经受理", "保证解决"],
          "judge_type": "hybrid"
        }
      ]
    }
  ]
}
```
