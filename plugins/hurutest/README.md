# hurutest

呼入机器人文本评测插件。评测全程在 Claude Code 中完成，通过 Huru MCP → Chrome 扩展 → 平台文本测试接口执行，不做 UI 自动化、不走 SIP。

## 三个技能

| 技能 | 作用 | 产出 |
| --- | --- | --- |
| `eval-set` | 读场景配置快照，生成多轮评测剧本 | `03-测试记录/评测集/DS-*.json` 草稿 |
| `eval-expect` | 补逐轮预期、关键检查点和用例级 criteria，确认评测集 | 同一份 JSON，`status=confirmed` |
| `eval-run` | 弹表单、逐遍逐轮重放、独立 judge 判分、淘汰、落盘、出报告 | `03-测试记录/评测运行/<run_id>/run.json` + `report.md` + `report.html` |

推荐顺序：`eval-set` → `eval-expect` → `eval-run`。

## 评测方式

- **轮优先**：第 r 轮新开文本会话，按顺序重放第 1..r 轮，等第 r 轮正式回复稳定后再判定。
- **失败即停**：任何非 `setup_only` 轮失败、待人工、阻塞或重放不稳定，该用例本遍不再进入后续轮次。
- **repeat 是整遍重复**：`repeat=3` 的执行顺序是 `1-2-3-4 / 1-2-3-4 / 1-2-3-4`，每遍都从第 1 轮重新开始，所有用例重新参与。
- **只判正式回复**：沉默提醒和开场白不算回复；独立承接语单独做体验观察，不影响通过。
- **独立判分**：每轮一个独立 judge 子 agent，只看本轮证据和预期。
- **可续跑**：每轮落盘 `run.json`；续跑前校验配置指纹。

## 依赖

1. Huru 插件 `>= 0.1.17`，提供 `huru_test` MCP 工具：

   - `probe`：检查登录态。
   - `clean`：清理当前机器人的文本测试会话。
   - `run_case`：按顺序发送多轮、等待正式回复、返回每轮消息、`callId` 和测试编号 `recordId`。

2. Chrome 扩展 `>= 0.2.10`：已加载并连接，页面已登录并打开目标机器人配置页。更新扩展文件后要在 `chrome://extensions` 点一次“重新加载”，再刷新配置页。
3. 平台同一时间只允许一个文本测试会话，评测用例必须串行执行。

## 安装

```bash
claude plugin marketplace add ~/.claude/plugins/marketplaces/huru-marketplace
claude plugin install huru@huru-marketplace
claude plugin install hurutest@huru-marketplace
```

安装或升级后重启 Claude Code 会话，新的 MCP 工具和技能才会生效。

## 目录

```
hurutest/
├── assets/example-dataset.json     # schema 2.2 完整示例
├── references/
│   ├── dataset-schema.md           # 评测集结构
│   ├── judge-prompt.md             # judge 子 agent 提示词模板
│   └── run-state.md                # run.json 结构与写状态命令
├── scripts/
│   ├── validate-dataset.mjs        # 校验评测集
│   ├── init-run.mjs                # 初始化运行目录和 run.json
│   ├── update-run.mjs              # merge / append-round / set-status
│   ├── fingerprint.mjs             # 配置快照指纹与续跑校验
│   └── build-report.mjs            # 从 run.json 生成 Markdown 报告
└── skills/
    ├── eval-set/SKILL.md
    ├── eval-expect/SKILL.md
    └── eval-run/SKILL.md
```

## 常用命令

```bash
node scripts/validate-dataset.mjs <dataset.json>
node scripts/init-run.mjs --dataset <dataset.json> --robot <robotId> --repeat 1 --target-round 2 --scope '{"mode":"all"}' --notify failure_only
node scripts/update-run.mjs append-round <run.json> <round.json>
node scripts/build-report.mjs <run.json>
node scripts/fingerprint.mjs --check <run.json> <配置目录>
```

## 报告内容

- 每遍每轮的通过 / 失败 / 待人工 / 阻塞 / 重放不稳定统计。
- 用例状态矩阵和首次失败轮次。
- 失败轮次的原因、证据、本轮预期和实际回复。
- 承接语五项观察结果。
- 平台思考耗时（`thinkingTiming.totalMs`），不含网络与轮询开销。
- 测试编号（`recordId`）和通话 ID（`callId`）；`report.html` 里按用例做对话气泡回放，带场景、消息类型和思考耗时。
