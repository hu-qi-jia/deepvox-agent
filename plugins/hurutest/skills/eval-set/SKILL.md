---
name: eval-set
description: 为呼入机器人生成评测集骨架。用户说“生成评测集 / 建评测集 / 补测试用例 / 按场景出题”时使用。读取场景配置快照，按场景流程生成单轮、多轮、跨场景和转人工用例，写成 schema 2.2 的 JSON 草稿，逐轮预期留给 eval-expect 补齐。
---

# eval-set：生成评测集骨架

## 输出

一份 schema 2.2 的评测集草稿，默认写到：

```
03-测试记录/评测集/DS-<YYYYMMDD>-<序号>.json
```

- `dataset.status = "draft"`。
- 每个用例有完整的对话剧本（`turns[].user_input`）和场景路径。
- 逐轮预期只填 `expected_scene` 骨架；`required_points`、`forbidden_points`、`expected_action`、`critical_checkpoints` 和用例级 criteria 留给 `eval-expect`。
- 生成后不要直接拿去跑评测；先交给 `eval-expect` 补齐并确认。

结构定义见 `${CLAUDE_PLUGIN_ROOT}/references/dataset-schema.md`，示例见 `${CLAUDE_PLUGIN_ROOT}/assets/example-dataset.json`。

## 前置

1. 能拿到目标机器人的场景配置：优先读本地定稿快照（`02-整合后材料/已定稿/场景配置/*.json`）；没有时用 `huru_pull` 以只读方式拉取。
2. 知道机器人的业务范围。场景列表就是出题边界，不要生成配置里不存在的业务。

## 流程

### 第 1 步：确定范围

1. 调用 `huru_status` 拿当前机器人和场景列表（如果连了页面）。
2. 找本地场景快照：
   - `02-整合后材料/已定稿/场景配置/`
   - `02-整合后材料/已定稿/`
   - 用户指定的目录
3. 本地没有快照时，对每个需要的场景调用 `huru_pull`（`scene` 指定场景名），读取返回的 Markdown 快照；不要修改任何配置。
4. 用 AskUserQuestion 问两项：
   - **覆盖重点**：全部场景（推荐）/ 指定场景 / 只测单个流程。
   - **规模**：快速 6–8 条（推荐首次）/ 标准 12–16 条 / 自定义。

场景配置缺失、读不出来时停止，不要凭空编造业务流程。

### 第 2 步：拆场景流程

对每个场景，从配置里提取：

- 场景目标与适用问题。
- 必问信息、判断条件、分支。
- 转人工条件。
- 禁止承诺、禁止动作。
- 与相邻场景的边界。

把每个场景整理成一条或多条“用户任务路径”，例如：

```
进线 → 识别故障 → 追问设备类型 → 追问故障现象 → 确认地址 → 转人工
```

### 第 3 步：生成用例

覆盖维度至少包括：

1. **单轮**：一句话能答完的咨询。
2. **两轮**：先追问再回答，或用户补充信息。
3. **三轮**：收集两项信息后给出结论/动作。
4. **四轮及以上**：跨场景、纠正、补充条件。
5. **转人工**：达到转人工条件时正确转人工，不虚构已受理。
6. **边界**：超出业务范围、信息不足、用户改口。
7. **口语**：重复、倒装、省略、错别字；`user_input` 保持口语原样，不要书面化。

每个场景至少 1 条正常路径用例；高风险场景至少 1 条转人工和 1 条禁止承诺用例。

轮数分布建议（标准规模）：

- 1 轮：约 25%
- 2 轮：约 30%
- 3 轮：约 25%
- 4 轮及以上：约 20%

不要为了凑轮数把一句话拆成多轮；每一轮都必须有真实的用户意图。

### 第 4 步：写 JSON

根对象：

```json
{
  "schema_version": "2.2",
  "dataset": {
    "id": "DS-20261208-01",
    "version": "1",
    "name": "演示机器人 · 首轮评测集",
    "profile": "standard",
    "status": "draft",
    "created_at": "2026-12-08T10:00:00+08:00",
    "robot_version": "v1",
    "judging_notes": []
  },
  "sources": [],
  "cases": []
}
```

`sources` 每条：

```json
{
  "source_id": "SRC-SCENE-FAULT",
  "type": "scene_rule",
  "name": "故障报修问答",
  "version": "V9",
  "location": "02-整合后材料/已定稿/场景配置/故障报修问答_配置快照_V9.json"
}
```

`type` 用 `scene_rule`、`prompt`、`faq`、`knowledge`、`business_confirmation` 之一。

用例必需字段：

- `case_id`：`CASE-001` 起，稳定不重复。
- `title`、`scene`、`category`、`risk`、`priority`。
- `source_ids`：至少一个。
- `preconditions`、`final_expected`、`expected_action`。
- `critical`、`repeat`、`side_effect`。
- `conversation`：`mode` 和 `expected_scene_path`，长度必须等于 `turns` 长度。
- `turns`：至少一轮。

每轮骨架：

```json
{
  "turn_id": "CASE-001-T1",
  "turn_no": 1,
  "user_input": "我家洗衣机坏了，想报修",
  "expected_scene": "故障报修问答",
  "judge_type": "hybrid"
}
```

- `user_input` 是用户原话，保留语气词和错别字。
- `expected_scene` 从 `expected_scene_path` 对应位置复制。
- 需要铺垫但不该判定的轮次（例如单纯打招呼）加 `"setup_only": true`。
- 不要编造 `required_points`、`forbidden_points` 或 `critical_checkpoints`；那是 `eval-expect` 的职责。
- `result_criteria` / `process_criteria` 先留空数组，由 `eval-expect` 补。

### 第 5 步：自检并交付

1. 检查 `case_id` 唯一、`expected_scene_path` 长度与 `turns` 一致、每条用例至少一轮。
2. 写文件后运行：

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/validate-dataset.mjs" "<评测集路径>"
```

草稿阶段只应出现 criteria 相关的 warning；`TURN_EXPECTATION`、`CASE_ID_DUP`、`SCENE_PATH_LEN` 等 error 必须修掉。
3. 向用户汇报：文件路径、用例数、轮数分布、覆盖了哪些场景、哪些场景没有覆盖。
4. 下一步提示：运行 `eval-expect` 补齐逐轮预期，确认后才能 `eval-run`。

## 不要做的事

- 不要修改机器人配置。
- 不要生成配置里不存在的场景、业务或承诺。
- 不要把所有用例都写成一两轮；多轮是评测集的核心。
- 不要在草稿里塞未经确认的预期。
- 不要覆盖已有评测集；新文件用新序号，除非用户明确要求改同一份。
