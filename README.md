# 呼入机器人助手

给网易云商呼入机器人配置页的「处理流程」「场景知识」两个长文本字段加一个「展开」按钮：点开后在大弹窗里查看和编辑全部内容，编辑实时同步回页面。v2 计划加「一键结构化」（用自己配置的云端模型把内容整理成固定格式）。

## 当前状态

（2026-12-07）v1、v2、v3 都已完成：两个字段的「展开」按钮、全屏编辑弹窗、实时同步、字数与超限提示、配置页、模型配置、「一键结构化」、格式检查、弹窗里插入变量，以及 Claude Code / Codex 通过 MCP 直读直写 14 个文本字段和 5 个标签类字段（完成条件、场景红线、转人工条件、全局红线、意图调教），新建 / 删除场景，读取来源开关（实时 / 只读本地快照）。（2026-12-10）仓库只发布一个 Claude Code 插件 `huru`：脚手架、配置、评测、知识库、达芬奇排查、发布六个技能（`/huru:init`、`/huru:build`、`/huru:eval`、`/huru:kb`、`/huru:davinci`、`/huru:publish`）加本地 MCP 中台；原来的 hurutest 插件和五个 `huru-*` 包装技能已并入，Codex 侧只保留 MCP。（2026-12-11）新增 `/huru:davinci`：按测试编号查达芬奇模型链路；知识库四份文档和出题指南改成外挂，默认内容随插件分发，首次会话询问采用、自建还是引用自己的文件夹。任务队列见 [`.agent/tasks.json`](.agent/tasks.json)。

## 安装

### 1. Chrome 扩展（必须）

到 [Releases](https://github.com/hu-qi-jia/deepvox-agent/releases/latest) 下载最新的 `huru-robot-assistant-v*.zip`，解压后：

1. Chrome 打开 `chrome://extensions`，右上角开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选解压出来的文件夹（含 `manifest.json` 的那一层）。
3. 打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`。

也可以直接加载本仓库根目录（含 `manifest.json` 的那一层）。改完扩展代码后，回到扩展页点「重新加载」。

### 2. Claude Code 插件（可选）

```bash
claude plugin marketplace add hu-qi-jia/deepvox-agent
claude plugin install huru@huru-marketplace --scope user
```

装好后重启会话，五个命令：`/huru:init`（建项目脚手架）、`/huru:build`（配置场景并写回平台）、`/huru:eval`（生成评测集并按轮评测）、`/huru:kb`（检索或沉淀经验）、`/huru:davinci`（按测试编号查达芬奇模型链路）。MCP 工具是 `mcp__plugin_huru_huru__huru_status` / `__huru_scan` / `__huru_pull` / `__huru_push` / `__huru_create_scene` / `__huru_delete_scene` / `__huru_mode` / `__huru_test` / `__huru_davinci` / `__huru_variable`。

知识库四份文档（配置手册、框架模板、系统提示词、评测 SOP）和出题指南是外挂：默认内容随插件分发，装上后的第一次会话会问你采用默认内容、自己建文件夹来写，还是引用自己的文件夹；不采用时 `build` 只做读写和归档，`eval` 的出题阶段只按评测集结构生成骨架。说明见 [`plugins/huru/README.md`](plugins/huru/README.md) 的「外挂（可选）」。

### 3. Codex 插件（可选）

```bash
codex plugin marketplace add hu-qi-jia/deepvox-agent --ref main
codex plugin add huru@deepvox-agent
```

装好后重启 Codex；`codex mcp list` 里能看到 `huru`。Codex 侧只提供 MCP 工具，技能都在 Claude Code 插件里。

> 仓库是私有的；换设备时先 `gh auth login`（或配好 git 凭据）。GitHub 直连不通时，先设置 `HTTPS_PROXY`（或给 git 配 `http.proxy`）再执行上面的命令。
> 两个插件都依赖第 1 步的 Chrome 扩展；不装扩展时 MCP 服务器能启动，但 `huru_status` 会提示未连接。

## 构建与发布

扩展本身没有构建步骤（`src/` 就是实际加载的文件）。`npm run build` 只是产出一个干净的分发包：

```bash
npm test
npm run build
```

- `dist/`：只含 `manifest.json`、`src/`、`icons/`，解压后可以直接「加载已解压的扩展程序」；
- `release/huru-robot-assistant-v<版本>.zip`：发给别人用的压缩包。

发布到 GitHub Release：

```bash
gh release create v<版本> release/huru-robot-assistant-v<版本>.zip --title "呼入机器人助手 v<版本>" --notes "更新说明"
```

## 配置模型

一键结构化用配置好的模型整理内容。点工具栏上的插件图标，在「模型」分组里填：

| 填什么 | 例 |
|--------|-----|
| 接口地址 | `https://api.deepseek.com`（兼容 OpenAI 的 chat completions 即可） |
| API Key | 供应商给的密钥 |
| 模型名 | `deepseek-chat` |

点「保存并授权」，Chrome 会问是否允许插件访问这个域名，选「允许」；再点「测试连接」，显示「连接成功」就配好了。

- API Key 只存在本机浏览器里（`chrome.storage.local`），插件不连任何中转，请求由浏览器直连填的地址。
- 装扩展时插件不申请任何网站权限；只有点「保存并授权」时才申请填的那个域名。
- 「测试连接」只测已经保存的配置；表单改了要先保存。
- 请求固定关闭思考：按 DeepSeek 的写法发 `thinking: {type: "disabled"}` 和 `reasoning_effort: "none"`。

## 一键结构化

在弹窗右下角点「一键结构化」，插件按下面的规则整理编辑区里的内容。所有字段都能用；「处理流程」额外带一套处理步骤模板（常见字段、步骤之外的备注），其他字段用通用规则，换一套模板也能用：

- `#`、`##`、`###`、`####` 各自开始一个块，标题与标题之间空一行。
- 块内「标题：内容」是字段，字段名和顺序以原文为准；字段后面有分点的，标题独占一行，每个分点各自换行，编号统一成 `1.` `2.` `3.`。
- 只做重排和断行，不改字；`{{变量名}}` 原样保留。

一键结构化会把全文交给模型整理（较慢），所以要先在配置页填好模型。整理完先显示「原文 / 新文」对比，新文可以直接改；变量有出入或超出字数上限时不能确认。点「确认写入」才写回页面，点「取消」或按 Esc 回到编辑，页面不变。

规则全文见 [`.agent/SPEC.md`](.agent/SPEC.md) 的「结构化规则」。

## 插入变量

弹窗右下角点「插入变量」，从页面提供的变量清单里搜一个，点一下就插到光标处（有选区就替换选区）。写回后页面上是和页面自己插入的变量一样的标签。

- 清单来自页面自己的接口；接口读不到时，选择器里只列字段里已有的变量。
- 插一个变量，页面计数加 3（变量按 1 个字计，两侧的保护字符各 1 个字）。

## 格式检查脚本（命令行工具）

```bash
node tools/check-format.mjs <文件>
```

符合规则退出码 0；不符合逐条报出行号和原因，退出码 1。

## 在 Claude Code 里直读直写（MCP + 插件）

把当前场景的全部文本字段暴露给 Claude Code：读出内容、改好后直接写回页面，不用复制粘贴。链路是 Claude Code → 本地 MCP 服务器（`127.0.0.1:47820`）→ 扩展后台 → 内容脚本 → 页面。服务器只在本机运行，只接受扩展来源的连接。

**安装（装一次，所有项目可用）**

```bash
claude plugin marketplace add hu-qi-jia/deepvox-agent
claude plugin install huru@huru-marketplace --scope user
```

装好后在新会话里用五个命令（见上面「安装」）；MCP 工具是 `mcp__plugin_huru_huru__huru_status` / `__huru_scan` / `__huru_pull` / `__huru_push` / `__huru_create_scene` / `__huru_delete_scene` / `__huru_mode` / `__huru_test` / `__huru_davinci` / `__huru_variable`。插件说明见 [`plugins/huru/README.md`](plugins/huru/README.md)。

插件按「本地目录」安装，直接从本仓库的 `plugins/huru/` 读取；仓库搬家后重新执行上面两行。本地开发时把第一条换成仓库路径即可。

**工具**

| 工具 | 作用 |
|------|------|
| `huru_status` | 连接状态、机器人 / 场景、14 个字段的字数与上限 |
| `huru_scan` | 列出页面上所有带 id 的可填控件（用来找全局配置等额外字段） |
| `huru_pull` | 读当前场景全部字段，存成 `<项目>/.huru/<机器人id>/<场景名>/<时间>.md`；传 `scene` 可读任意场景、传 `target: "global"` 读全局配置（都走页面接口，不用打开）；传 `fields` 只把指定字段写进快照（省 Token，推送时也只写它们）。读取来源由开关决定，见 `huru_mode` |
| `huru_push` | 传文件路径或字段内容，整批校验后写回。写当前页面时自动点页面「保存」（`save:false` 可关）；传 `scene` 可跨场景直接写服务器；全局配置一律走接口（带 `rowVersion` 防并发、写完回读核对） |
| `huru_create_scene` | 新建一个只有名称的空场景（走页面接口，写完回读场景列表确认） |
| `huru_delete_scene` | 删除一个场景及其全部配置（走页面接口）。不可撤销；必须传 `confirm: true`；删除前自动存一版本地快照 |
| `huru_mode` | 查看 / 切换读取来源：`live` 读页面上的最新配置，`local` 只读本地最新快照、不读页面（写入照常写服务器）。开关存在 `.huru/config.json` |
| `huru_test` | 文本测试：`probe` 查登录态、`clean` 清会话、`run_case` 按轮发送并等正式回复，返回每轮消息、通话 ID 和测试编号 |
| `huru_davinci` | 达芬奇模型链路日志：`whoami` 查登录态、`list` 按测试编号或时间窗查调用列表、`detail` 按 `dbId` 查单条输入输出。只读，需要同一个 Chrome 里已登录 `gate.netease.com` |
| `huru_variable` | 账号级变量管理（知识管理 → 变量）：`list` 列出变量、`create` 新建、`update` 编辑、`delete` 删除（要 `confirm: true`）。写完自动刷新配置页 |

字段范围是 14 个单值文本字段（场景名称、场景意图、场景目标、处理流程、专家 Prompt、场景职责、边界条件、场景知识、对话原则、表达约束、情绪安抚、完成话术策略、正例、反例）。「高级配置」要先在页面上展开，里面的 9 个字段才会挂载。

标签 / 列表类字段（页面上是「先输入、再点添加」的控件）只走接口，不写页面表单：

| 字段 | 位置 | 条数 | 每条 |
|------|------|------|------|
| 完成条件 | 场景 → 基础配置 | 1 ~ 6 条 | ≤ 40 字 |
| 场景红线 | 场景 → 高级配置 → 场景基线 | 最多 6 条 | ≤ 30 字 |
| 转人工条件 | 场景 → 高级配置 → 转人工 | 最多 5 组，每组 1 ~ 10 条 | ≤ 40 字 |
| 全局红线 | 全局配置 → 高级配置 → 对话基线 | 最多 6 条 | ≤ 30 字 |
| 意图调教 | 全局配置 → 高级配置 → 意图调教 | 最多 10 条 | 用户输入、原因各 ≤ 100 字 |

红线、完成条件一行一条；转人工按「`### 条件组 N：方式` + `条件：内容`」写；意图调教按「`### 示例 N` + 用户输入 / 命中场景 / 原因」写。格式见 [`plugins/huru/references/mcp-tools.md`](plugins/huru/references/mcp-tools.md)。写的是当前打开的页面时，页面表单不会自动更新，要先刷新页面再继续编辑。

选中右侧的「全局配置」卡片时，同样四个工具自动改用全局字段（22 个单值文本：角色名称、话术风格、开场白话术、各类兜底与沉默提醒话术、对话原则、表达约束、情绪基线、完成话术策略等），版本快照存到 `.huru/<机器人id>/全局配置/`。数字、下拉和其余列表类控件不做。

## 在 Codex 里直读直写（MCP + 插件）

同一个插件也带 Codex 清单，工具和字段范围与上面相同。链路不变：Codex → 本地 MCP 服务器（`127.0.0.1:47820`）→ 扩展后台 → 内容脚本 → 页面。

**安装（装一次）**

```bash
# 从 GitHub
codex plugin marketplace add hu-qi-jia/deepvox-agent --ref main
codex plugin add huru@deepvox-agent

# 或从本地仓库
codex plugin marketplace add <本仓库路径>
codex plugin add huru@deepvox-agent
```

装好后重启 Codex：`codex mcp list` 里能看到 `huru`。Codex 用 `plugins/huru/.mcp.codex.json`（`cwd: "."`，从插件缓存根目录启动服务器）；它不会展开 Claude 的 `${CLAUDE_PLUGIN_ROOT}`，所以两份 MCP 配置分开。

Codex 运行在插件缓存里，版本快照写到 `~/.huru/`（Claude Code 仍写项目下的 `.huru/`）。扩展仍然要按上面的「加载」装好并打开配置页。

## 目录

```
manifest.json              扩展清单（MV3）
src/
  content/index.js         隔离世界：入口（配置、按钮、弹窗、诊断应答）
  content/field-io.js      隔离世界：读字段、写回并核对
  content/page-bridge.js   MAIN 世界：把新值交给富文本字段的 onChange（自包含）
  content/expand-button.js 隔离世界：「展开」按钮
  content/modal.js         隔离世界：全屏编辑弹窗
  lib/value-codec.js       纯函数：变量标记 ↔ {{变量名}}、字数计数
  lib/editor-dom.js        纯函数：从富文本编辑器 DOM 读出字段值
  lib/sync-controller.js   纯函数：防抖、输入法、超限、失败重试
  lib/fields.js            纯函数：字段定位与诊断
  lib/config.js            配置默认值与 chrome.storage 读写
  lib/model-client.js      纯函数：拼模型请求、读响应、错误翻译、抹密钥
  lib/format-rules.js      纯函数：结构化格式检查
  lib/structure-prompt.js  纯函数：结构化提示词、清理模型输出、核对变量
  lib/variable-catalog.js  纯函数：规整页面变量清单、合并、筛选
  lib/messages.js          消息与协议常量
  lib/mcp-fields.js        14 个 MCP 可写字段与上限
  lib/mcp-list.js          标签 / 列表类字段的文本格式、解析与校验（纯函数）
  lib/mcp-bridge.js        后台：连本地 MCP 服务器、转发给内容脚本
  popup/                   配置页（点插件图标打开）
  background.js            后台服务线程：调用模型接口
  content/variable-catalog.js  隔离世界：从页面接口读变量清单
  content/mcp-tools.js     隔离世界：MCP 的场景识别、读全部、整批写、扫描、文本测试、达芬奇日志
tools/check-format.mjs     命令行：结构化格式检查
tools/mcp-server.mjs       本地 MCP 服务器（stdio + 127.0.0.1 WebSocket）
tools/lib/                 MCP 协议、WebSocket 桥、版本文档
tools/build.mjs            打包：生成 dist/ 和 release/*.zip
tools/sync-plugin.mjs      把共享源码同步进 plugins/huru/
tools/kb-sync.mjs          把知识库五份文档同步成插件的默认外挂内容
.claude-plugin/marketplace.json  插件市场清单
.agents/plugins/marketplace.json  Codex 插件市场清单
plugins/huru/              Claude Code 插件（六个技能 + 默认外挂内容 defaults + 钩子 + references + 脚本 + 模板 + MCP 服务器 + ws 依赖）；Codex 侧只用它的 MCP
icons/                     扩展图标（16 / 32 / 48 / 128）
assets/icon-source.jpg     图标源图
tests/                     node 单元测试
.agent/                    需求、调研、决策、任务、会话记录
参考/知识库/               个人知识沉淀库快照，只作参考
```

## 参考资料

`参考/知识库/` 是个人知识沉淀库的快照（`索引.md`、需求调研、实施、测试经验，含评测集出题指南），只作参考，不是插件的一部分；知识库更新后重新复制即可。插件随包分发的默认外挂内容在 `plugins/huru/defaults/`，由 `npm run kb:sync` 从知识库同步。

## 开发约定

- **无构建**：`src/` 下的文件就是扩展实际加载的文件，不经过打包。
- **纯函数**放 `src/lib/`，不碰 DOM 和 `chrome.*`，内容脚本与 node 测试共用；`npm test` 运行测试。
- **两个世界**：把新值交给富文本字段的 `onChange` 要读 React 挂在 DOM 元素上的属性，隔离世界读不到，所以放在 `world: "MAIN"` 的内容脚本里；读字段和核对写回结果只需要 DOM，都在隔离世界。两者用 `window.postMessage` 通信。两个世界的清单不能共用脚本文件——Chrome 对同一文件只注入一次。
- **模型请求**：一律由后台服务线程发（配置页和内容脚本直连会受 CORS 限制）。后台用 `importScripts` 加载 `src/lib/` 下的模块，路径相对后台脚本自己（`./lib/…`）。
- **验证分工**：页面上的行为由使用者在真实页面上按 [`.agent/SPEC.md`](.agent/SPEC.md) 的验收标准验收；开发侧只跑不写入页面的单元测试。
- **视觉**：Claude Code Desktop 那种紧凑的工具风格（细描边、6 ~ 10px 小圆角、11 ~ 13px 紧凑字级、字数和 id 用等宽字体），色调是中性的黑白灰（浅色纯白底、深色 `#1E1E1E`），强调色只用于焦点和状态。配置页是扁平列表，模块不画边框，只有控件本身保留描边。配色写在 `modal.js` / `popup.css` / `expand-button.js` 各自的样式里，没有共享的 CSS 文件（内容脚本和配置页各自加载）。

## 文档

| 想知道 | 去读 |
|--------|------|
| 需求、范围、验收标准 | `.agent/SPEC.md` |
| 目标页面的结构与读写机制 | `.agent/research/FINDINGS.md` |
| 为什么这么定 | `.agent/memory/decisions.md` |
| 踩过的坑 | `.agent/memory/pitfalls.md` |
| 任务队列 | `.agent/tasks.json` |
| 上次做到哪 | `.agent/sessions/` 里最新的一个 |

---

本仓库的最终解释权归仓库所有者所有。
