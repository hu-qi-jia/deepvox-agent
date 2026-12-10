# {{CLIENT}}

呼入机器人实施项目。脚手架、配置、评测、知识库都在 huru 插件里：`/huru:init`、`/huru:build`、`/huru:eval`、`/huru:kb`。

## 每次开始

- 先读 `.agent/memory/MEMORY.md`、`.agent/SPEC.md` 和 `.agent/tasks.json`。
- `.agent/memory/MEMORY.md` 是项目工作记忆，不是 Claude 自动记忆，必须显式读取。

## 配置与接线

- 客户、机器人和默认机器人只读 `.claude/inbound-bot.json`。
- 知识库路径只读 `.claude/sessions.local.json`；该文件是本机配置，不提交 Git。
- 配置机器人前先确认 Huru 已连上目标页面：`huru_status` 能返回机器人、场景和字段字数。

## 材料与配置

- `01-原始材料/` 只读，只放客户提供的材料，不建子文件夹。
- `02-整合后材料/` 设 `会议纪要/`、`知识库/`、`流程图/`、`已定稿/`；配置输入取 `知识库/`，流程图取 `流程图/`，`会议纪要/` 只作背景。
- `02-整合后材料/已定稿/场景配置/` 只放归档脚本生成的 JSON 测试基线（含 `.sha256`），不手写、不改写。
- `05-Huru配置/` 是写入后的版本档案；只通过 `huru-snapshot.mjs` 新增版本，不手改历史版本。
- `03-测试记录/`：`评测集/` 放评测集 JSON，`评测运行/` 放每次运行的 `run.json`、`report.md`、`report.html`；都只追加，不覆盖。
- 验收标准写在 `.agent/SPEC.md`，未写清不准开工。

## 配置门禁

- 配置内容以插件 `references/config-manual.md` 为主；新建机器人必须同时用 `references/framework-template.md`；涉及 USER Prompt、ACTION 或协议字段时必须核对 `references/system-prompt.md`。平台 SYSTEM Prompt 只读。
- 配置只在 Claude 中定稿，再用 MCP 工具写入。
- 每次 `huru_push` 后必须确认发布状态，并用返回的新版本文件归档到 `05-Huru配置/`，同步生成 `02-整合后材料/已定稿/场景配置/` 测试基线。
- 配置前看 `huru_status` 的 `readMode`；建立/更新测试基线必须用 `live` 的全量快照，按字段拉取的局部快照（文件头有 `fields:`）不能归档。
- `saved: true` 只代表页面保存，不代表平台已发布；未确认发布时必须标明。

## 结构化输出门禁

- 处理流程逐步骤书写：`### 流程N：标题` 顶格；进入条件、动作、话术引用、成功分支、失败分支五个字段名各占一行；字段内容一条一行；流程内部不空行，流程之间空一行。
- 场景知识按四个固定模块分块：处理流程话术、场景知识库、场景经验、Few-shot 示例；条目之间空一行。处理流程话术的每个条目只写话术名称、话术详情、被引用情况三个字段。
- 处理流程与场景知识使用独立标题分区，不得混写；不得连续保留多个空行。
- 详细规则以插件 `references/config-manual.md` 5.3.3、5.3.4 和 `/huru:build` 为准。

## 状态记录

- 当前进展写入 `MEMORY.md`，每日过程追加到 `.agent/worklogs/YYYY-MM-DD.md`。
- 任务状态只写 `.agent/tasks.json`；完成必须有证据，阻塞必须有原因。
