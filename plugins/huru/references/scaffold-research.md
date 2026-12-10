# Agent 脚手架文件格式调研

- 日期：2026-12-03
- 范围：项目指令、持久状态、规格与任务、跨会话记忆、执行 session 配置
- 原则：只把官方文档明确说明的内容称为“官方约定”；其余均为跨项目模式或 WTF 自定义建议

## 1. Claude Code

### 官方事实

Claude Code 将 `CLAUDE.md` 定义为“用户编写的持久指令”，用于行为规则、工作流和项目架构；它与 auto memory 是两套机制。auto memory 是 Claude 自己积累的偏好与经验，官方 auto memory 的 `MEMORY.md` 有自动加载范围，但这并不意味着任意目录下同名文件都会自动加载。Claude 也支持读取 AGENTS.md，并提供 `.claude/rules/` 作为按路径组织的规则机制。

来源：[Claude Code — How Claude remembers your project](https://code.claude.com/docs/en/memory)

Claude Code 的设置文件明确区分：

- `.claude/settings.json`：共享项目设置，在 Git 项目中可提交给团队。
- `.claude/settings.local.json`：当前用户在当前项目中的本地覆盖，不应提交；手工创建时需自行加入 `.gitignore`。

来源：[Claude Code — Settings files and precedence](https://code.claude.com/docs/en/settings)

### 对本项目的含义

- `CLAUDE.md` 应保持稳定，不能充当每日进度日志。
- `.agent/memory/MEMORY.md` 是 WTF 自定义项目记忆，不是官方 auto memory，必须由工作流显式读取。
- 可以借鉴“共享配置 / 本机配置”的文件边界，但 `.claude/inbound-bot.json` 和 `.claude/sessions.local.json` 是 WTF 自定义文件，不是 Claude 官方 settings key。
- 官方资料没有定义通用 `.agent/` 工作区，也没有定义 codex session 注册表。

## 2. AGENTS.md

### 官方事实

AGENTS.md 是面向 coding agent 的开放 Markdown 格式，相当于“给 agent 读的 README”。它没有必填字段或固定 schema；可以放在仓库根目录，大型项目可在子目录放嵌套文件。离被编辑文件最近的 AGENTS.md 优先，用户在聊天中的显式指令优先于文件。

来源：[AGENTS.md 官方站点](https://agents.md/)

### 对本项目的含义

- 根目录 `AGENTS.md` 适合保存 Codex 的执行边界、输入输出和验证规则。
- 具体标题可以按 WTF 工作流设计，不需要伪装成官方字段。
- 官方格式没有规定任务状态、长期记忆、派活记录或 session ID 的存储方式；这些不应塞进 AGENTS.md。

## 3. GitHub Spec Kit

### 官方事实

Spec Kit 的规格驱动流程把功能相关文件放在 `specs/[branch-name]/`：

- `spec.md`：用户故事、验收标准和需求。
- `plan.md`：实现计划、技术架构和决策理由。
- `tasks.md`：从计划与相关文档派生的可执行任务清单，可标记并行任务。
- 还可以有 `research.md`、`data-model.md`、`contracts/`、`quickstart.md`。

项目原则保存在 `memory/constitution.md`。典型生命周期是 specify → plan → tasks → implement，规格变化后继续更新计划与任务。

来源：[github/spec-kit — spec-driven.md](https://github.com/github/spec-kit/blob/main/spec-driven.md)

### 对本项目的含义

- SPEC、任务和调研证据应分开，不应全部写入 CLAUDE.md。
- 任务通过 `spec_ref` 回链验收标准，符合规格驱动思路。
- Spec Kit 的任务是 Markdown；WTF 使用 JSON 是为了机器校验和关联 dispatch，不属于 Spec Kit 格式。

## 4. OpenSpec

### 官方事实

OpenSpec 将“当前能力规格”和“正在进行的变更”分开：

```text
openspec/
├── specs/<capability>/spec.md
└── changes/
    ├── <change-name>/
    │   ├── proposal.md
    │   ├── tasks.md
    │   ├── design.md
    │   └── specs/
    └── archive/YYYY-MM-DD-<change-name>/
```

变更先形成 proposal、规格增量、可选 design 和 tasks；实施时勾选任务；完成后归档变更并更新当前规格。

来源：[Fission-AI/OpenSpec 官方仓库](https://github.com/Fission-AI/OpenSpec)

### 对本项目的含义

- 当前 SPEC 与每次 dispatch / 测试运行应分开保存。
- 已完成工作要保留历史，不应通过覆盖当前文件抹掉过程。
- WTF 当前只有一个客户项目级 SPEC，暂时不需要复制 OpenSpec 的完整 changes 目录体系。

## 5. Kiro

### 官方事实

Kiro 的规格流程包含三个核心产物：

- `requirements.md`（bug fix 可使用 `bugfix.md`）：需求、用户故事、验收标准或缺陷分析。
- `design.md`：技术架构与实现考虑。
- `tasks.md`：离散、可跟踪的实施任务，执行过程中更新状态。

来源：[Kiro — Specs](https://kiro.dev/docs/specs/)

本次抓取的官方页面没有明确给出完整目录路径，因此本报告不据此声称 `.kiro/specs` 是必须路径。

### 对本项目的含义

- “先验收标准、再任务、后执行”的顺序有直接参考价值。
- WTF 是实施项目而非纯软件开发，不必强制增加独立 design.md；技术决策可放 decisions.md，搭建依据仍以客户材料和权威 SOP 为准。

## 6. 跨项目共同模式

以下是从上述项目归纳的模式，不是某个组织的统一标准：

1. **稳定指令与动态状态分离**：CLAUDE.md / AGENTS.md 管规则，SPEC / tasks / worklog 管变化。
2. **规格与执行证据分离**：验收标准、任务状态、调研结论、测试报告各有明确去处。
3. **当前状态与历史记录分离**：MEMORY 保留当前位置，worklogs / dispatch / 测试报告保留历史。
4. **任务需要可追踪关系**：任务关联验收标准，执行结果关联任务或变更。
5. **任务文件没有统一格式**：上述规格工具常用 Markdown；WTF 可采用 JSON，但需要自己的 schema 和校验规则。

上述官方资料均未给出“agent-hud codex session 注册表”的通用格式。session 名称、运行 ID、用途和最后核实时间属于本机集成状态，不应被包装成项目级行业标准。

## 7. 对 WTF 的规范建议摘要

1. 保留 `CLAUDE.md` 与 `AGENTS.md` 两个角色入口，删除其中的动态进度和重复配置。
2. 保留 `.agent/` 作为 WTF 自有工作区，并在规范中明确它不依赖任何工具自动识别。
3. 将 `.agent/sessions/` 改名为 `.agent/worklogs/`，避免与 codex session 配置混淆。
4. 将稳定项目配置放入 `.claude/inbound-bot.json`；将 session 与本机路径放入 `.claude/sessions.local.json`，后者不入 Git。
5. `SPEC.md` 管验收标准，`tasks.json` 管任务状态，`dispatch/*.md` 管一次投递及其回执，`03-测试记录/` 管实际测试证据。
6. 所有机器时间采用带时区的 RFC 3339；日志文件用本地日历日；ID 创建后不复用。
7. 完整字段、状态机、写入权和迁移顺序见 `../PROJECT-FORMAT.md`。
