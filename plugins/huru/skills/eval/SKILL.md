---
name: eval
description: 生成评测集并执行按轮评测。
---

# eval：呼入机器人评测

三个阶段按顺序推进。每个阶段的详细规则在对应的 reference 里，开始前先读那一份。

| 阶段 | 做什么 | 详细规则 | 产物 |
| --- | --- | --- | --- |
| 一、生成骨架 | 读场景配置，按场景并行盲出题，再并行补期望，汇总成多轮剧本草稿 | 外挂的出题指南（`docs.evalSetGuide.path`） | `03-测试记录/评测集/DS-<日期>-<序号>.json`，`status=draft`；同目录的 `<数据集ID>.md`（给人看的文档） |
| 二、补预期并确认 | 逐轮补预期和用例级判据，校验后确认 | `${CLAUDE_PLUGIN_ROOT}/references/eval-expect.md` | 同一份 JSON，`status=confirmed` |
| 三、执行评测 | 弹表单、用脚本逐遍逐轮重放（脚本只采集不判分）、分块交子代理并行判分、出报告 | `${CLAUDE_PLUGIN_ROOT}/references/eval-run.md` | `03-测试记录/评测运行/<run_id>/run.json`、`report.md`、`report.html` |

## 进哪个阶段

- “生成评测集 / 建评测集 / 补测试用例 / 按场景出题” → 阶段一。
- “补评测预期 / 规划评测结果 / 把评测集确认下来” → 阶段二。
- “跑评测 / 执行评测 / 回归测试 / 复测失败用例 / 继续上次评测” → 阶段三。
- 用户要跑评测但没有 `confirmed` 的评测集：先走阶段一、阶段二，再进阶段三；不要拿草稿直接跑。
- 用户一句话里要连续做几件事（例如“生成评测集然后跑一下”）：按阶段顺序推进，每个阶段结束时按该阶段的交付要求汇报。

## 共享硬规则

1. 只读机器人配置，不修改任何场景或全局配置。
2. 场景配置以本地定稿快照为准；没有快照时用 `huru_pull` 只读拉取。
3. 用户输入按原话保存和发送，不做书面化改写。
4. 每个阶段开始前先读该阶段的 reference。执行流程以 `eval-run.md` 为准（轮优先重放、由 `run-cases.mjs` 批量执行、需要语义判断的用例分块交子代理并行判、`repeat` 是整遍重复）；外挂的评测 SOP（`docs.evalRules.path`）存在时，它的覆盖要求和判定维度作为补充；思考耗时只记录平台返回的 `thinkingTiming.totalMs`，不采集达芬奇响应时长。
5. 文本测试只走 `huru_test` 工具（见 `text-test.md`），不做 UI 自动化、不走 SIP。
6. 配套文档：`dataset-schema.md`（评测集结构）、`run-state.md`（运行状态）、`judge-prompt.md`（judge 子 agent 提示词）、`judge-chunks.md`（分块评判和写回）。
7. 脚本在 `${CLAUDE_PLUGIN_ROOT}/scripts/`：`validate-dataset.mjs`、`init-run.mjs`、`update-run.mjs`、`fingerprint.mjs`、`build-report.mjs`、`build-dataset-doc.mjs`（阶段一交付前用它把评测集生成给人看的 `<数据集ID>.md`）、`run-cases.mjs`（阶段三跑一轮、切块、写回评判结果）。
8. 展示轮次：阶段一交付时列出全部用例的轮次表；阶段三结束时逐轮展示非通过用例的对话。格式见各自的 reference，必做。
9. 外挂路径用 `node "${CLAUDE_PLUGIN_ROOT}/scripts/addons.mjs" show` 查，机制见 `references/addons.md`。阶段一没有出题指南时，先问用户要出哪些用例（场景、轮数、每轮用户原话），只按 `dataset-schema.md` 的结构写骨架，不套用默认配额或口语规则；没有评测 SOP 就按 `eval-run.md` 和 `judge-prompt.md` 执行。
10. 阶段一按场景并行：每个场景一个子代理盲出用户原话（不看处理流程原文），写完再由另一批子代理对着流程写期望；主流程负责汇总、覆盖检查、补漏、校验和出文档。

## 产物路径

- 评测集：`03-测试记录/评测集/DS-<YYYYMMDD>-<序号>.json`；项目里没有 `03-测试记录/` 时用 `.eval/`。
- 运行：`03-测试记录/评测运行/<run_id>/`；没有 `03-测试记录/` 时用 `.eval/<run_id>/`。

## 报告之后

阶段三出完报告后，每次都用 AskUserQuestion 问用户是否通过达芬奇排查；选排查就按 `${CLAUDE_PLUGIN_ROOT}/skills/davinci/SKILL.md`（`/huru:davinci`）的流程，按测试编号查未通过用例的模型链路。
