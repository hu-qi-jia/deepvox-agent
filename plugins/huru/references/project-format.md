# 客户项目脚手架格式规范

- 版本：2.3.0
- 日期：2026-12-10
- 状态：active

本文中的“必须 / 不得 / 应当 / 可以”是本项目约定，不代表所有 agent 工具的统一标准。

## 1. 规范目标

1. 同一事实只有一个权威来源，其他文件通过名称、ID 或相对路径引用。
2. 将长期规则、项目状态、本机运行状态和执行证据分开，避免互相覆盖。
3. 人和工具都能判断：当前要做什么、由谁执行、做到哪一步、结果在哪里。
4. 把“配置机器人”和“评测机器人”分成两个互不越界的技能：`/huru:build` 只改配置，`/huru:eval` 只测不改。
5. 保留客户材料目录，不把工程状态塞进客户材料。

## 2. 外部约定与本项目边界

- `CLAUDE.md` 是 Claude 的指令入口，只放稳定、短小的规则。Claude 官方将 CLAUDE.md 定位为“你编写的持久指令”（[Claude Memory](https://code.claude.com/docs/en/memory)）。
- Claude 官方区分共享 `.claude/settings.json` 与本机 `.claude/settings.local.json`；本项目借用这个“共享 / 本机”边界，但不把自己的 JSON 冒充官方 settings 键（[Claude Settings](https://code.claude.com/docs/en/settings)）。
- `.agent/` 不是 Claude Code、Codex 或 AGENTS.md 的通用标准目录；本规范把它定义为 **huru 插件自有工作区**。
- Spec Kit 将 spec、plan、tasks 放在功能目录中，OpenSpec 将当前 specs 与进行中的 changes 分开并归档，Kiro 将需求、设计、任务拆成三个阶段。它们的任务文件通常是 Markdown；本项目为了关联任务状态和证据，自定义使用 `tasks.json`，不声称这是行业通用格式（[Spec Kit](https://github.com/github/spec-kit/blob/main/spec-driven.md)、[OpenSpec](https://github.com/Fission-AI/OpenSpec)、[Kiro Specs](https://kiro.dev/docs/specs/)）。
- `.agent/memory/MEMORY.md` 不是 Claude 官方 auto memory，不会因为文件名相同就自动加载；必须由 `CLAUDE.md` 或工作流显式读取。
- huru 插件自带 MCP 服务器。本规范只约定 `/huru:build` 如何调用它的 `huru_status / huru_scan / huru_pull / huru_push / huru_mode / huru_create_scene / huru_delete_scene`，以及如何归档它产出的版本文件。
- 官方资料与逐项对照见 [scaffold-research.md](scaffold-research.md)。

## 3. 角色与权威来源

| 环节 | 执行者 | 权威依据 | 产物 |
|---|---|---|---|
| 项目初始化 | Claude | `/huru:init` | 客户项目骨架 |
| 场景配置 | Claude | `/huru:build`、配置手册、框架模板、系统提示词参考标准 | 平台配置 + `05-Huru配置/` + `02-整合后材料/已定稿/场景配置/` |
| 评测 | Claude | `/huru:eval`、SPEC | `03-测试记录/评测集/`、`03-测试记录/评测运行/` |
| 经验沉淀 | Claude（用户触发） | `/huru:kb` | 知识库新文档 |

- **评测只读机器人配置**，不改配置、不发布配置；配置只在 `/huru:build` 里改。
- 平台上的当前配置是运行时事实；`05-Huru配置/` 是本地版本档案；`02-整合后材料/已定稿/场景配置/` 是从档案派生的测试基线。三者冲突时先以平台为准，再重新拉取、推送、归档，不手改档案去“对齐”。

## 4. 目标目录

```text
<客户项目>/
├── CLAUDE.md
├── 台账.md                      # 一页状态索引：当前版本、评测集、最近一次评测、未决问题
├── .claude/
│   ├── inbound-bot.json          # 可随项目保留的稳定配置
│   └── sessions.local.json       # 本机知识库路径，不入 Git
├── .agent/
│   ├── SPEC.md                   # 当前实施范围与验收标准
│   ├── tasks.json                # 机器可读任务状态
│   ├── memory/
│   │   ├── MEMORY.md             # 当前位置与记忆索引
│   │   ├── decisions.md          # 非显然决策
│   │   └── pitfalls.md           # 已定位的问题与修法
│   ├── worklogs/
│   │   └── YYYY-MM-DD.md         # 按天追加的工作日志
│   └── research/
│       └── FINDINGS.md           # 调研结论与证据
├── 01-原始材料/
├── 02-整合后材料/
│   ├── 会议纪要/
│   ├── 知识库/
│   ├── 流程图/
│   └── 已定稿/
│       └── 场景配置/
│           └── <机器人>/
│               ├── <场景>_配置快照_V001.json
│               └── <场景>_配置快照_V001.json.sha256
├── 03-测试记录/
│   ├── 评测集/
│   ├── 评测运行/
│   └── 测试报告/                 # 历史报告，只追加
├── 04-脚本/
├── 05-Huru配置/
│   ├── README.md
│   └── <机器人>/
│       ├── 版本记录.md
│       ├── 版本记录.json
│       ├── 全局配置/
│       │   └── 全局配置_V001_<时间>.md
│       └── 场景/
│           └── <场景>/
│               └── <场景>_V001_<时间>.md
├── 99-归档/                     # 不再活跃的内容：一次性脚本、被取代的资料、旧运行
└── .huru/                        # Huru 工作缓存，不入 Git
```

`AGENTS.md`、`.agent/dispatch/`、`.agent/templates/` 是旧版遗留：已有项目里保留不动，新项目不再生成。

`台账.md` 只回答“现在是什么、去哪找”：机器人与场景的当前版本和发布状态、当前评测集、最近一次评测、未决问题、归档入口。`/huru:build` 和 `/huru:eval` 收尾时各改自己那一行，不重写整页；已有项目没有这个文件时按插件模板补建。

`99-归档/` 只移入不删除，保留原来的相对路径（`04-脚本/x.py` → `99-归档/04-脚本/x.py`）。交付收尾时把一次性脚本、被取代的资料和旧运行移进来，活跃目录只留当前和最近。

`.agent/sessions/` 已改名为 `.agent/worklogs/`。前者的“session”指工作日志，后者的“session”指 codex 执行端点，不能继续共用同一个词。

## 5. 数据分类与写入权

| 数据 | 权威文件 | 主要写入者 | 生命周期 |
|---|---|---|---|
| Claude 工作边界 | `CLAUDE.md` | 用户 / 脚手架升级 | 稳定，少改 |
| 客户、机器人、活动机器人 | `.claude/inbound-bot.json` | `init`，之后用户确认 | 随项目保留 |
| 本机知识库路径 | `.claude/sessions.local.json` | Claude 经用户确认 | 本机、可刷新 |
| 当前验收标准 | `.agent/SPEC.md` | Claude 规划，用户确认 | 当前实施周期 |
| 任务状态 | `.agent/tasks.json` | Claude | 持续更新，不删已完成项 |
| 当前进展 | `.agent/memory/MEMORY.md` | Claude | 滚动压缩 |
| 工作日志 | `.agent/worklogs/` | Claude | 只追加 |
| 原始客户材料 | `01-原始材料/` | 用户 | 只读，不改写 |
| 整合材料 | `02-整合后材料/` | 用户 / Claude | 经确认后作为执行输入 |
| 测试基线 | `02-整合后材料/已定稿/场景配置/` | `huru-snapshot.mjs` | 每次归档新增，不手改 |
| Huru 版本档案 | `05-Huru配置/` | `huru-snapshot.mjs` | 每次推送新增，不手改 |
| Huru 工作缓存 | `.huru/` | Huru 插件 | 本机、可清理、不入 Git |
| 评测集与评测运行 | `03-测试记录/` | `/huru:eval` | 每轮追加，不覆盖 |
| 项目状态索引 | `台账.md` | `/huru:build`、`/huru:eval` 收尾 | 滚动更新，只改对应行 |
| 不再活跃的内容 | `99-归档/` | 用户，或 Claude 经用户确认 | 只移入不删除 |

## 6. 指令入口文件

### 6.1 `CLAUDE.md`

必须只包含：

- 四个命令的分工：`/huru:init` 脚手架、`/huru:build` 配置、`/huru:eval` 评测、`/huru:kb` 知识库。
- 材料目录的读写边界。
- 配置和结构化输出的硬性门禁。
- 指向配置文件、SPEC 和权威规则文档的路径。

不得包含当前任务清单、每日进展、完整指导手册正文或大段评测规则。机器人 URL 不在这里重复维护；当前阶段只记在 `MEMORY.md`。

### 6.2 规则文档引用门禁

- `/huru:init` 只创建客户项目，不是机器人初始化，不要求读取机器人配置手册。
- 机器人配置以插件 `references/config-manual.md` 为业务主依据；`/huru:build` 负责在 Claude 中定稿，并通过 MCP 工具写入。
- 第一次在平台新建机器人时，必须同时读取 `references/framework-template.md`，先建立完整骨架；材料不足标“待补”，不得编造。
- 涉及 USER Prompt、ACTION、输出协议、转人工条件组、工具或知识白名单时，必须核对 `references/system-prompt.md`。SYSTEM Prompt 逐字原文在该文档第 5 章，只读，不得修改。
- 评测按 `/huru:eval` 执行，规则在插件的 `references/` 里，项目文档不复制其流程。

## 7. 项目配置

### 7.1 `.claude/inbound-bot.json`

```json
{
  "schema_version": "wtf-project/v1",
  "client": "客户名",
  "bots": [
    { "name": "售前", "url": "https://example.invalid/bot?id=10303" }
  ],
  "active_bot": "售前"
}
```

规则：

- `client`、`bots` 必填；`active_bot` 必须等于某个 `bots[].name`。
- 同一配置内机器人名称唯一；URL 是项目地址快照，配置和评测时仍需显式携带。
- URL 建议保留 `id` 查询参数，`huru-snapshot.mjs` 用它把 Huru 的机器人 ID 映射到机器人名称；映射不到时退回 `机器人-<ID>`。
- 初始化可以暂缓登记机器人，但配置或评测前必须存在真实名称和 URL，不得使用 `<待指定>` 占位值。
- 不保存 Cookie、token、账号、密码或带凭据的 URL。
- 本文件不含 session，也不含本机知识库路径。

### 7.2 `.claude/sessions.local.json`

```json
{
  "schema_version": "wtf-sessions/v1",
  "knowledge_base": "D:\\个人知识沉淀",
  "updated_at": "2026-12-07T10:00:00+08:00"
}
```

规则：

- 只维护 `knowledge_base` 和 `updated_at`。
- 旧项目里可能残留 `sessions`（含 `test` / `build`）和 `legacy_sessions`，已废弃，技能不读取也不写入。
- 若项目使用 Git，`.claude/*.local.json` 和 `.huru/` 必须加入 `.gitignore`。

## 8. 规格与任务

### 8.1 `.agent/SPEC.md`

文件头使用 YAML：

```yaml
---
spec_id: SP-001
status: draft
bots: [售前]
updated_at: 2026-12-07T10:00:00+08:00
---
```

`status` 只允许 `draft | active | accepted | superseded`。正文固定包含：目标、非目标、范围、输入、约束、验收标准、待确认项。输入至少列出 `02-整合后材料/知识库/`；评测相关任务再加 `02-整合后材料/已定稿/场景配置/`。

每条验收标准必须有稳定 ID、可观察条件和验证方式：

```text
- [ ] AC-1：<条件>；验证：<方法>；证据：<产出路径或待填>
```

AC ID 不复用。没有验收标准的任务不得开工；`accepted` 只能由用户确认。

### 8.2 `.agent/tasks.json`

```json
{
  "schema_version": "wtf-tasks/v1",
  "project": "客户名",
  "updated_at": "2026-12-07T10:00:00+08:00",
  "tasks": [
    {
      "id": "T-001",
      "title": "配置售前场景并归档",
      "kind": "build",
      "status": "todo",
      "owner": "claude",
      "spec_ref": ["AC-1"],
      "dependencies": [],
      "dispatch_id": null,
      "evidence": [],
      "blocked_reason": null
    }
  ]
}
```

- `kind`：`build | test | document | other`。`build` 指“配置机器人”。
- `status`：`todo | doing | blocked | done | cancelled`。
- `owner`：`claude | user`。旧任务里的 `codex` 保留不删，不再新增。
- `spec_ref` 必须引用 SPEC 中存在的 AC ID；`dependencies` 引用其他任务 ID。
- `dispatch_id` 是旧版派活单字段，新任务写 `null`；旧任务保留原值。
- `done` 必须至少有一项证据；`blocked` 必须填写 `blocked_reason`。
- 配置任务完成时，证据至少包含 `05-Huru配置/` 版本路径、`02-整合后材料/已定稿/场景配置/` 快照路径和发布状态。
- ID 不复用，完成或取消的任务不删除；JSON 不写注释，说明放本规范。
- 更新采用完整读取后修改，并保留未知字段，避免不同技能相互删字段。

## 9. 记忆、调研与工作日志

### 9.1 `memory/MEMORY.md`

最多 150 行，只保留：当前阶段、当前任务 ID、最近已验证结论、阻塞项、下一步、详细文件索引。机器人 URL 和 Huru 版本等只引用权威文件，不复制值。

### 9.2 `memory/decisions.md`

每条使用 `D-<序号>`，包含日期、背景、决定、理由、被否方案、代价、状态和证据链接。只记非显然决策，不记流水账。

### 9.3 `memory/pitfalls.md`

每条使用 `P-<序号>`，包含日期、现象、原因、修法、验证和证据。报错可在脱敏后引用；大段日志放 `04-脚本/` 或明确的证据文件，不堆进记忆。

### 9.4 `research/FINDINGS.md`

每条使用 `F-<序号>`，包含结论、置信度（`high | medium | low`）、证据路径或 URL、状态（`open | confirmed | rejected`）和下一步。调研结论不得无证据升级为项目规则。

### 9.5 `worklogs/YYYY-MM-DD.md`

日期使用本地日历日。每个条目包含时间、执行者、完成事项、证据路径、下一步和关联任务 ID。只追加，不用于保存长期规则，也不替代 MEMORY 的“当前位置”。

## 10. Huru 版本与测试基线

### 10.1 Huru 工作缓存

Huru 默认把每次 pull / push 存到当前项目的 `.huru/<机器人ID>/<场景>/<时间>.md`，内容与上一版相同时不新建。该目录是本机缓存：加入 `.gitignore`，不作为项目档案，不手工编辑。

Huru 0.1.14 起有读取来源开关 `readMode`，存在 `.huru/config.json`：`live` 读页面 / 接口最新配置，`local` 只返回本地最新快照。建立或更新测试基线必须使用 `live`；`local` 只适合页面没开或基于本地备份改稿，不能当作平台现状归档。开关用 `huru_mode` 切换，只有用户明确要求时才切。

### 10.2 版本档案 `05-Huru配置/`

每次 `huru_push` 成功后，用返回的 `version` 路径执行：

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/huru-snapshot.mjs" \
  --root "${CLAUDE_PROJECT_DIR}" \
  --file "<version 路径>" \
  --publish-state "<published 或 saved>" \
  --note "<本次改动>"
```

脚本规则：

- 每个场景独立编号，从 `V001` 起，三位补零，只增不减。
- 归档文件为 `<场景>_V001_<YYYYMMDD_HHmmss>.md`，内容原样复制 Huru 版本文件，不改写字段。
- 只接受 `readMode: live` 下的全量版本文件。Huru 按字段拉取时会在文件头写 `fields:`，表示只含指定字段；这种局部快照不能归档为测试基线，脚本会直接拒绝。
- 如果改稿时用了 `huru_pull({ fields })`，push 成功后必须再全量 `huru_pull` 一版，用全量版本归档。
- 全局配置归档到 `05-Huru配置/<机器人>/全局配置/`，不生成场景测试基线；全局快照包含全局红线和意图调教。
- 字段与上一版完全相同时返回 `unchanged: true`，不新增版本。
- 维护 `版本记录.json`（`schema_version: wtf-huru-versions/v1`）并由它重建 `版本记录.md`；两个文件都不手改。
- `publish_state` 只允许 `saved | published`。`saved` 表示 Huru 已保存页面，但未确认平台发布；评测前必须向用户说明。

### 10.3 场景测试基线

每次场景归档同时生成：

- `02-整合后材料/已定稿/场景配置/<机器人>/<场景>_配置快照_V001.json`
- 同名 `.sha256`

快照格式：

```json
{
  "schema_version": "wtf-scene-snapshot/v2",
  "bot": "售前",
  "bot_id": "10303",
  "scene": "门店信息查询",
  "scene_id": "123456",
  "version": "V003",
  "captured_at": "2026-12-07T10:00:00+08:00",
  "archived_at": "2026-12-07T10:02:00+08:00",
  "publish_state": "published",
  "source": {
    "huru_version": "05-Huru配置/售前/场景/门店信息查询/门店信息查询_V003_20261207_100000.md",
    "kind": "push",
    "note": "补齐失败分支"
  },
  "fields": {
    "场景名称": "",
    "场景意图": "",
    "场景目标": "",
    "处理流程": "",
    "专家 Prompt": "",
    "场景职责": "",
    "边界条件": "",
    "场景知识": "",
    "对话原则": "",
    "表达约束": "",
    "情绪安抚": "",
    "完成话术策略": "",
    "正例": "",
    "反例": "",
    "完成条件": "",
    "场景红线": "",
    "转人工条件": ""
  },
  "empty_fields": [],
  "fields_sha256": "<64 位小写十六进制>"
}
```

`版本记录.json` 的每个条目还会记录 `snapshot_file_sha256`，与 `.sha256` 文件内容一致。

- `fields` 固定包含 14 个文本字段，另加 `完成条件`、`场景红线`、`转人工条件` 三个列表类字段，共 17 个键；顺序固定，缺失字段写空字符串。列表字段在 Huru 版本文件里按条 / 组书写，快照原样保留文本，评测按文本判断。
- 全局配置不生成场景快照；它的版本文件包含 22 个文本字段，另加 `全局红线` 和 `意图调教`。
- `fields_sha256` 是**配置内容指纹**：按固定字段顺序拼 `标签\u0000值`，条目之间用 `\u0001` 连接，对 UTF-8 字节做 SHA-256。
- `.sha256` 文件是**快照文件本身的校验和**，格式为 `<hash>  <快照文件名>`，可用 `sha256sum -c` 校验。
- 评测集基于快照生成，评测运行用 `fields_sha256` 判断配置是否变过；不逐场景打开配置页。
- 快照只读。需要新基线时重新走 Huru 推送和归档，不手改 JSON。

## 11. 评测记录

- 评测集是 schema 2.2 的 JSON，放在 `03-测试记录/评测集/`，`dataset.status` 为 `confirmed` 才能执行评测。
- 每次评测一个目录 `03-测试记录/评测运行/<run_id>/`，包含 `run.json`（每轮落盘，可续跑和复测）、`report.md`、`report.html` 和 `dataset.json`。
- 评测只读机器人配置；报告暴露配置问题时，回到 `/huru:build` 修正后再复测。
- 历史报告在 `03-测试记录/测试报告/`，只追加，不覆盖。

## 12. 通用文本与路径约定

- Markdown、JSON、YAML 统一 UTF-8（不写 BOM），模板使用 LF 换行，JSON 缩进两个空格。
- 人机阅读目录可中文；机器状态目录、JSON/YAML 键和枚举值使用英文，键采用 `snake_case`。
- 项目内文档链接使用正斜杠相对路径；本机绝对路径只允许出现在 `*.local.json`、`.huru/` 或明确的本机说明中。
- 人类日志日期用 `YYYY-MM-DD`；机器字段统一 RFC 3339 时间并带时区偏移。Windows 文件名不得包含 `:`。
- 任何 ID 创建后不复用；文件重命名时同步修复索引和引用。
- 客户原始材料、电话号码、通话 ID、日志、URL 查询参数在写入共享文件前检查并脱敏；不得保存任何访问凭据。

## 13. 校验清单

脚手架、配置归档或评测前至少检查：

1. 两个 JSON 可解析，`schema_version` 受支持，必填字段齐全。
2. `active_bot` 指向存在的机器人；`sessions.local.json` 有 `knowledge_base`。
3. 所有 `spec_ref`、任务依赖和相对链接能解析到实际对象。
4. `done` 任务有证据，`blocked` 任务有原因。
5. 权威规则使用插件 `references/config-manual.md`；项目文档不再引用已删除的 `实施情况` 或 `交付` 目录。
6. 配置、日志、报告和索引中没有凭据或未脱敏敏感信息。
7. 初始化与升级均不覆盖已有材料、配置和历史记录。
8. 场景快照的 `fields_sha256` 与 `.sha256` 文件一致。
9. `05-Huru配置/` 的每个版本都有对应的 `版本记录.json` 条目；`版本记录.md` 与 JSON 一致。
10. `.gitignore` 包含 `.claude/*.local.json` 和 `.huru/`。
11. `台账.md` 里的当前版本、评测集和最近一次评测与各目录一致。

## 14. 迁移记录

2026-12-10 已按 2.3.0 补充状态索引和归档：

1. 新增根目录 `台账.md`（一页状态索引）和 `99-归档/`（不再活跃的内容，只移入不删除）。
2. 已有项目不自动创建这两个；`/huru:build`、`/huru:eval` 收尾时按插件模板补建台账，归档由用户决定何时移入。

2026-12-10 已按 2.2.0 并入 huru 插件：

1. WTF 的 init / build / capture / search 并入 huru 插件，成为 `/huru:init`、`/huru:build`、`/huru:kb`；test 技能删除，评测改由 `/huru:eval` 在 Claude 内完成。
2. 删除 `AGENTS.md`、`dispatch.md` 模板、`.agent/dispatch/`、`.agent/templates/` 和两份处理流程样板；新项目不再生成，已有项目里的旧文件保留不动。
3. `sessions.local.json` 去掉 `sessions`，只保留 `knowledge_base`；`inbound-bot.json` 不含 session。两个文件的 schema id 不变，旧项目照常可读。
4. 规则文档以插件 `references/` 为准：`config-manual.md`、`framework-template.md`、`system-prompt.md`、`mcp-tools.md`、`project-format.md`。
5. `03-测试记录/` 新增 `评测运行/`；`测试报告/` 不再由脚手架创建。

2026-12-03 已按 1.0.0 完成插件迁移：

1. 修正了 `实施情况` / `交付` 的失效路径与分类引用，统一使用当前知识库分类。
2. 新项目使用 `.agent/worklogs/`；已有客户项目不在本次自动改写，旧 `.agent/sessions/` 如需迁移必须保留原日志并由用户确认。
3. 新项目将客户与机器人写入 `inbound-bot.json`，将 session 和本机知识库路径写入 `sessions.local.json`。
4. 生成器、五个 Skill 和模板已同步升级 SPEC、tasks、dispatch 与工作日志格式。
5. 已在独立临时目录验证初始化、幂等、空配置、凭据 URL 拒绝、配置 schema、模板渲染和相对链接；测试目录已清理。
6. 同步落实处理流程与场景知识的结构化排版规则：步骤块和知识条目之间空一行，两类内容独立分区且不得混写。

2026-12-08 已按 2.1.0 适配 Huru 0.1.14：

1. Huru 技能拆为 `huru-read / huru-write / huru-scene / huru-mode`，新增 `huru_mode`、`huru_create_scene`、`huru_delete_scene`。
2. 新增 `readMode`：`live` 读页面 / 接口最新配置，`local` 只读本地快照；建立测试基线必须用 `live`。
3. `huru_pull` 支持 `fields` 按字段拉取和 `target: "global"`。按字段拉取的局部快照带 `fields:` 头，不能归档为测试基线；push 后需全量拉一版再归档。
4. 场景快照升级为 `wtf-scene-snapshot/v2`，加入完成条件、场景红线、转人工条件；全局版本加入全局红线、意图调教。
5. `huru-snapshot.mjs` 遇到局部快照直接拒绝，并处理 Huru 对正文标题加的零宽转义。
6. 全局配置改写改用 `huru_push({ target: "global" })`，不再要求先切页面。

2026-12-07 已按 2.0.0 完成 Huru 流程迁移：

1. 配置从“Claude 组单、Codex 粘贴”改为“Claude 用 Huru 拉取、定稿、推送、归档”；Codex 只保留测试。
2. `sessions.local.json` 只登记测试 session；`--build-session` 参数已移除，旧项目的 `sessions.build` 不再被读取。
3. `AGENTS.md` 只保留测试规则；配置的格式化约束移入 `CLAUDE.md` 和 `WTF:build`。
4. 新增 `05-Huru配置/` 版本档案和 `02-整合后材料/已定稿/场景配置/` 测试基线；两者由 `huru-snapshot.mjs` 生成。
5. 派活单只允许 `kind: test`，并新增 `scene_snapshots` 字段。
6. 已有客户项目不自动迁移；需要时按本规范手工补建 `05`、`已定稿` 和 `.gitignore` 条目。
