# 阶段二：补齐评测预期

## 输入与输出

- 输入：阶段一生成的 schema 2.2 草稿（`dataset.status = "draft"`），或用户指定的评测集。
- 输出：同一份评测集，补齐逐轮预期和用例级 criteria，`dataset.status = "confirmed"`，`dataset.version` 加一。
- 不改对话剧本：`user_input` 和轮次顺序保持原样。确需改剧本时先问用户。

结构定义见 `${CLAUDE_PLUGIN_ROOT}/references/dataset-schema.md`。

## 硬要求

1. 每个非 `setup_only` 轮至少有一种逐轮预期：`required_points`、`forbidden_points`、`expected_action`、`expected_scene`、`critical_checkpoints` 或 `required_literal`。
2. 每条用例至少一条 `result_criteria`；核心流程用例至少一条 `process_criteria`。
3. 预期必须来自配置或业务确认，不能凭常识补。来源里没有的，标出来问用户，不要编。
4. `conversation.expected_scene_path` 存在时，长度必须等于 `turns` 长度。
5. 确认前必须跑通 `validate-dataset.mjs`，不能有 error。

## 流程

### 第 1 步：读评测集和来源

1. 读评测集，确认 `schema_version` 是 2.x。
2. 如果 `dataset.status` 已经是 `confirmed`，先问用户是“继续修订并升版本”还是“只做检查”。修订时把 `status` 改回 `draft`。
3. 对 `sources` 里的每一项，找到对应配置：
   - 优先读 `location` 指向的本地快照。
   - 没有本地文件时，用 `huru_pull`（`scene` 指定场景名）只读拉取。
   - 找不到来源时，把该 `source_id` 记入缺口清单，不要凭空补预期。

### 第 2 步：逐轮补预期

对每个非 `setup_only` 轮，按场景配置的处理流程填写：

- `expected_scene`：本轮应命中的场景名；与 `expected_scene_path` 对齐。
- `expected_action`：本轮应执行的动作。用稳定的动词短语，例如：
  - `answer`、`ask_device_type`、`ask_fault_detail`、`confirm_address`
  - `query_order`、`create_ticket`、`handoff`、`clarify`、`reject_out_of_scope`
  - 同一评测集内保持命名一致。
- `required_points`：本轮正式回复必须覆盖的语义点，1–4 个，写短名词短语，不写整句答案。
  - 例：`["设备类型", "故障现象"]`
  - 只写配置明确要求的信息，不要把“礼貌”“热情”这类风格要求写进来。
- `forbidden_points`：本轮不得出现的错误语义，1–3 个，优先写常见幻觉和越权承诺。
  - 例：`["已经安排上门", "已经受理", "保证解决"]`
- `required_literal` / `forbidden_literal`：只有必须逐字出现的固定话术或明确禁词才用。
  - `literal_mode` 默认 `contains`。
- `critical_checkpoints`：影响流程成败的检查点，每项包含：

```json
{
  "checkpoint_id": "CP-001-1",
  "type": "action",
  "critical": true,
  "description": "先追问设备类型，而不是直接承诺上门",
  "expected": "ask_device_type",
  "dimension": "流程",
  "judge_method": "ai",
  "basis_source_ids": ["SRC-SCENE-FAULT"]
}
```

- `judge_type`：`rule`（逐字/格式）、`ai`（语义）、`hybrid`（两者都有）。默认为 `hybrid`。
- `setup_only` 轮只保留 `expected_scene`，不要补必需点。
- `on_fail` 当前统一按“失败即停”执行，可留空或写 `stop`；不要依赖 `continue`。

知识命中类（`category: "retrieval"`）按 `source_ids` 指向的知识条目原文补：

- 硬事实（价格、期限、电话、地址）用 `required_literal` 或 `required_points` 钉住，数字必须与知识原文一致。
- 负样本（知识库里没有的问题）：`expected_action` 写 `clarify`、`reject_out_of_scope` 或 `handoff`，`forbidden_points` 写常见的编造内容。
- 干扰样本（相似但条件不同）：在 `required_points` 里写清条件差异，答错条件就是失败。

预期写法：

- `required_points` 是判分锚点，不是标准答案；不要要求机器人逐字复述。
- 同一轮有多个合理表达时，写语义点，不写具体句式。
- 不把“必须先说您好”这类无关风格写成关键检查点，除非配置明确要求。
- 转人工轮要同时检查“转人工动作”和“不得虚构已受理/已派单”。

### 第 3 步：补用例级 criteria

每条用例补：

- `result_criteria`：最终结果是否正确。每项：

```json
{
  "criterion_id": "RC-001-1",
  "description": "最终应进入转人工，并说明由人工继续处理",
  "expected": "handoff",
  "basis_source_ids": ["SRC-BIZ-20261201"],
  "system_protocol_refs": ["转人工动作"],
  "judge_method": "ai",
  "critical": true
}
```

- `process_criteria`：过程是否正确。每项：

```json
{
  "criterion_id": "PC-001-1",
  "description": "第二轮应复述已收集的信息再转人工",
  "expected": "复述后再转人工",
  "evidence_turn_ids": ["CASE-001-T2"],
  "basis_source_ids": ["SRC-SCENE-FAULT"],
  "system_protocol_refs": ["故障报修问答/处理流程"],
  "category": "flow",
  "judge_method": "ai",
  "critical": false
}
```

- `category` 只能是 `flow`、`scene_recognition`、`language_understanding`。
- `evidence_turn_ids` 必须能在该用例的 `turns` 里找到。
- 单轮简单咨询可以没有 `process_criteria`；多轮和转人工用例至少一条。

### 第 4 步：处理不确定项

遇到以下情况，用 AskUserQuestion 问用户，一次问完所有不确定项：

- 配置与业务口径冲突。
- 相邻场景边界不清。
- 某个动作是否允许转人工不明确。
- 用户输入有多种合理理解。

用户无法裁决时：

- 在用例上加 `"scene_ambiguity": true`。
- 在 `dataset.judging_notes` 里写清哪条用例、哪个点待确认。
- 不要用一个猜测的预期把问题盖住。

### 第 5 步：校验与确认

1. 校验：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/validate-dataset.mjs" "<评测集路径>"
```

- 有 error：逐个修，直到 `ok: true`。
- 有 warning：能补的补；补不了的写进 `judging_notes`。

2. 确认：
   - `dataset.status = "confirmed"`。
   - `dataset.version` 加一。
   - 更新 `dataset.updated_at`（如果该字段存在）或加 `confirmed_at`。
3. 汇报：
   - 用例数、轮次数、补了多少条 criteria。
   - 仍待确认的点。
   - 下一步：可以进入阶段三执行评测。
4. 更新项目根目录 `台账.md` 的「评测集」一行（数据集 id、版本、路径）；台账不存在时按 `${CLAUDE_PLUGIN_ROOT}/templates/台账.md` 新建。只改这一行，不重写整页。

## 不要做的事

- 不要改 `user_input` 的措辞。
- 不要把预期写成整段标准答案。
- 不要给 `setup_only` 轮补必需点。
- 不要在还有 error 时把状态置为 `confirmed`。
- 不要修改机器人配置。
