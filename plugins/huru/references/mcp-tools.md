# MCP 工具参考

huru 插件的 MCP 服务器提供 13 个工具，只做接口转发和参数校验，不含业务判断。Claude Code 里的全名是 `mcp__plugin_huru_huru__<工具名>`；其他客户端按工具列表里的名字调用。文本测试工具 `huru_test` 的用法见 `text-test.md`。

| 工具 | 用途 | 关键参数 |
| --- | --- | --- |
| `huru_status` | 连接状态、当前机器人 / 场景、场景列表、字段字数与上限、`readMode` | 无 |
| `huru_scan` | 列出页面上所有带 id 的可填控件 | 无 |
| `huru_pull` | 读配置并存一版 Markdown 快照 | `scene`、`target: "global"`、`fields`、`robot`、`note`、`includeText` |
| `huru_push` | 把改好的内容写回当前页面、任意场景或全局配置 | `file`、`fields`、`scene`、`target`、`save`、`refresh`、`note` |
| `huru_create_scene` | 新建只有名称的空场景 | `scene`、`refresh` |
| `huru_delete_scene` | 删除场景及其全部配置 | `scene`、`confirm`、`refresh` |
| `huru_mode` | 查看 / 切换读取来源 | `read: "live" \| "local"` |
| `huru_test` | 文本测试：probe / clean / run_case | 见 `text-test.md` |
| `huru_davinci` | 达芬奇模型链路日志：whoami / list / detail | `sessionId`（测试编号）、`startTime`、`endTime`、`dbId`、`createTime` |
| `huru_publish` | 发布机器人：不带 `confirm` 只检查，带 `confirm: true` 才发布 | `versionName`、`updateNote`、`confirm`、`refresh` |
| `huru_variable` | 账号级变量管理：list / create / update / delete | `action`、`id`、`code`、`name`、`varType`、`confirm`、`refresh` |
| `huru_voice` | 语音识别：替换词增删改查、热词和 ASR 模型 | `action`、`id`、`originalWord`、`replacementWord`、`matchMode`、`enableStatus`、`asrModelId`、`customHotwords`、`confirm` |
| `huru_faq` | 问答知识库：FAQ 分组和 FAQ 的增删改查 | `action`、`id`、`name`、`parentId`、`categoryId`、`standardQa`、`corpus`、`keywords`、`voiceText`、`actionType`、`targetId`、`status`、`confirm` |

## 多个机器人 / 多个 Chrome 账号（robot 参数）

同时开着多个配置页时，调用默认发给「有焦点的那个，其次最近活跃的那个」标签页。不同 Chrome 账号（配置文件）里的扩展会各自连上同一个本地服务。

- `huru_status()` 的 `connections` 列出所有连着的配置页：`robotId`、`url`、`focused`、`profile`（第几个连上的 Chrome）。连着多个账号时不指定 `robot` 只返回这份清单，不替用户挑。
- 其余工具（`huru_scan`、`huru_pull`、`huru_push`、`huru_create_scene`、`huru_delete_scene`、`huru_test`、`huru_davinci`、`huru_publish`、`huru_variable`）都接受 `robot`：传机器人 id，调用只发给开着这个机器人的那个账号的标签页；找不到就报错并列出已打开的机器人。
- 多个账号都开着配置页时，不传 `robot` 的调用会被拒绝，避免写到别的账号上；只有一个账号开着页面时不用传。
- 同一个机器人 id 在两个账号里都开着时拒绝执行，请只留一个。
- 页面自己也会核对：收到的 `robot` 和页面地址里的 id 不一致就拒绝，不会落到别的机器人上。
- 没重载新版扩展的账号不应答定位：第一次调用会等约 4 秒，之后半分钟内不再问它（半分钟后会再问一次，答上就恢复），`huru_status` 的 `warning` 会提示有几个扩展没有应答。
- 变量是账号级的：`huru_variable` 的 `robot` 决定用哪个账号的登录态。

## huru_voice（语音识别：替换词、热词）

AgentBot「语音」页签里的语音识别设置，走 `asrHotWord/asr/*` 接口。写接口要 `robotConfigEdit` 权限。

- `huru_voice({ action: "asr_get" })`：读 ASR 配置、模型列表、热词模板和已配的热词。返回 `asrModelId`、`hotwordSupported`（3 号模型是否支持热词）、`customHotwords`、`hotwordTemplateId`、`models`、`templates`。
- `huru_voice({ action: "asr_save", asrModelId?, customHotwords? })`：改 ASR 模型或热词，至少传一项。`customHotwords` 是整份热词（每项 `{ text, weight }`），传了就是整份替换：先 `asr_get` 拿到现有热词，改完再传。热词只能在 3 号模型（智能语音模型-高精度）下配置，要配热词就在同一次调用里把 `asrModelId` 设为 3。
- 热词规则（和页面一致）：每词最多 15 个字符（汉字、空格、字母都算），纯英文短语最多 7 段；权重是整数 1–5 或 50（超级热词），不传按 4；权重 50 的最多 50 个；重复词按文本去重。
- 换模型会改变整个机器人的语音识别，影响线上通话和评测结果；页面切换时没有提示，操作前要向用户确认。
- `replace_list`：全部替换词（`{ total, enabled, list }`，每条 `id`、`originalWord`、`replacementWord`、`matchMode`、`matchModeName`、`enableStatus`）。
- `replace_create` / `replace_update`（带 `id`）：`{ originalWord, replacementWord, matchMode }`。原始词、替换词必填，各不超过 50 字，不能相同；`matchMode` 1 精确、2 模糊（拼音同音）；上限 200 条。
- `replace_status`：`{ id, enableStatus }`，1 启用、0 停用。
- `replace_delete`：`{ id, confirm: true }`，必须传 `confirm: true`。
- 每次写入后回读核对，结果里带 `verified`。

## huru_faq（问答知识库：FAQ 分组和 FAQ）

「知识管理 → 问答」里的问答知识，账号级的（所有机器人共用）；多账号时用 `robot` 选哪个账号。接口在 `api/deepvox/console/category/*`（分组）和 `api/deepvox/console/knowledge/*`（FAQ）。

分组（页面上叫「问答知识分类」）：

- `huru_faq({ action: "category_list" })`：全部分组，`list` 是平铺（`id`、`name`、`parentId`，根分组 `parentId` 是 -1），`tree` 是按层级组好的树。
- `huru_faq({ action: "category_create", name, parentId? })`：建分组。名称必填、最多 20 字；不传 `parentId`（或 -1）是一级分组，传父分组 id 是子分组；最多 6 级。写完回读确认，返回 `category`。
- `huru_faq({ action: "category_update", id, name })`：改名。
- `huru_faq({ action: "category_delete", id, confirm: true })`：删除分组，必须传 `confirm: true`。下面还有 FAQ 时接口会拒绝，报错里带原因。

FAQ：

- `huru_faq({ action: "list", categoryId?, keyword?, status?, page?, pageSize? })`：列出 FAQ（`total`、`list`）。`keyword` 搜标准问；`status` 0 启用、1 停用；`page` 默认 1，`pageSize` 默认 20、最大 200。
- `huru_faq({ action: "get", id })`：单条详情。
- `huru_faq({ action: "create", ... })`：新建，字段和规则（页面表单 + 页面保存逻辑，2026-12-16 确认）：
  - `categoryId`：所属分组 id，必填，分组必须存在。
  - `standardQa`：标准问，必填、最多 20 字；保存前查重（`knowledge/checkRepeat`），重名直接拒绝。
  - `voiceText`：回复话术，必填、最多 300 字；变量写成 `${变量id}`，`variableId` 自动提取。
  - `corpus`：问法语料 / 相似问，字符串数组，每条最多 200 字；`keywords`：关键词 / 正则，字符串数组。两者至少填一个。
  - `attributeClassifyId`：1 常规知识（默认）、2 敏感词、3 寒暄词。
  - `actionType`：回答后动作，默认 0 回到主流程；1 挂机、3 转接至客服、4 转接至客服组、5 默认路由、6 等待用户回答、7 转接至 IVR；中文也认。3 / 4 / 7 要带 `targetId`（转接对象 id），其他动作 `targetId` 会被清成 null。
  - `allowInterrupt`：1 允许打断、0 不允许（或不传）；为 1 时要带 `interruptPercent`（0~100 的整数）。
  - `extraConfig`：规则话术、短信设置等扩展配置，不传按 `{}`。
- `huru_faq({ action: "update", id, ... })`：只传要改的字段，其余沿用原详情；改了标准问会重新查重；写完回读核对。
- `huru_faq({ action: "delete", id, confirm: true })`：删除，必须传 `confirm: true`（走 `knowledge/batch` type 3）。
- `huru_faq({ action: "set_status", id, status })`：启用 / 停用，`status` 0 启用、1 停用（也认「启用」「停用」）。

要让机器人用上 FAQ，还要在场景配置里写「启用 FAQ 知识库」和「FAQ 库」（见下面场景配置一节）。

## huru_publish（发布机器人）

发布走平台接口 `robot/release`，写操作，影响线上通话。

- `huru_publish({ versionName?, updateNote? })`：只检查、不发布。返回机器人状态（`statusText`：未初始化 / 草稿 / 发布中 / 就绪 / 有更新）、草稿版本号 `draftRevision`，以及 `problems`（全局和每个场景的未通过项，和页面点「发布」时的检查同源）。
- `huru_publish({ versionName, updateNote, confirm: true })`：检查通过才发布。版本名最多 20 字，更新内容（描述）最多 100 字，都选填。返回 `after.statusText` 和 `after.version`（新版本号和版本名）。
- 草稿在别处改过时接口回 `70002`，重新检查后再发布。
- 状态「就绪」表示草稿和线上一致，没有可发布的改动。

## huru_variable（变量管理）

变量在「知识管理 → 变量」里维护，是**账号级**的，所有机器人共用；删除或改名会影响引用它的场景。

- `huru_variable({ action: "list" })`：列出全部变量（`id`、`code`、`name`、`varType`、描述、映射参数、是否关联实体）。
- `huru_variable({ action: "create", code, name, varType: "字符" | "数值", description?, mapFieldName?, relatedEntitySwitch?, entityId? })`：新建。
- `huru_variable({ action: "update", id | code, ...要改的字段 })`：只改传了的字段，没传的沿用现值；code 不能改。
- `huru_variable({ action: "delete", id | code, confirm: true })`：必须传 `confirm: true`。编辑和删除前各存一版快照到 `.huru/<机器人id>/变量/`，返回的 `backup` 是路径。
- 规则（页面表单，2026-12-11 确认）：code 必填、只能英文字母数字和部分符号、最多 20 字；变量名称必填、最多 20 字；描述最多 50 字；变量类型只有字符（1）和数值（2）；映射参数最多 20 字、只能英文数字特殊符号；打开关联实体后必须给 `entityId`。不合规整批拒绝。
- 写完自动刷新配置页（`refresh: false` 不刷新）。

## huru_davinci（达芬奇模型链路日志）

只读。请求由扩展从机器人配置页发到 `https://gate.netease.com/davinci/api/v2`，带同一个 Chrome 里的登录 Cookie。

- `whoami`：检查达芬奇登录态。
- `list`：`GET /model/log/list`，参数 `startTime`、`endTime`（毫秒，必填）、`page`、`pageSize`，可选 `appKey`、`agentId`、`robotToken`、`sessionId`、`messageId`。`sessionId` 填测试编号（`recordId`）。返回 `{ ok, data: { code, message, result: { dataCount, pageIndex, pageSize, data: [...] } } }`，每条有 `dbId`、`createTime`、`createDate`、`bizType`、`taskId`、`modelName`、`cost`、`firstCharDelay`、`totalTokens`、`totalFeeFen`、`status`、`sessionId`、`businessId`、`agentId`。
- `detail`：`GET /model/log/detail?dbId=…&createTime=…`，返回 `{ ok, data: { code, message, result: [ { dbId, payload: { request: { messages, business_body, ... }, response: {...} }, payloadUrl, ... } ] } }`，看单条调用的模型输入和输出。

未登录时网关返回 `code: 302`，工具会报「达芬奇未登录或登录态没有带上」；让用户在 Chrome 里打开并登录 `https://gate.netease.com/davinci/v2/model/monitor/logs` 后重试。排障流程见 `/huru:davinci`。

## 连接

`huru_status` 没连上时，让用户先装好 Chrome 扩展（本仓库 release 里的 zip，解压后「加载已解压的扩展程序」），再打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`。扩展后台会自动重连，不用重启 Chrome。场景为空时让用户切到左侧「流程」页签，在右侧点选一个场景。

## huru_status

返回是否已连接、当前机器人和场景、场景列表、14 个字段的字数与上限，以及 `readMode`（读取来源开关）。页面右侧选中「全局配置」卡片时返回 `target: "global"`。

## huru_scan

列出页面上所有带 id 的可填控件（标签、类型、字数上限、是否可见、当前字数），用来看 14 个字段以外的控件，比如「全局配置」里的角色名称、开场白话术。不确定字段是否在页面上、标签叫什么、上限多少时先扫一次。

## huru_mode（读取来源开关）

- `huru_mode()`：只查看当前模式，返回 `readMode` 和 `rule`。
- `huru_mode({ read: "local" })`：切到本地模式。`huru_pull` 只返回本地最新快照（`.huru/<机器人id>/<场景名>/` 里时间最新的文件），不读页面；`huru_push` 仍然写服务器，以本地内容为准。
- `huru_mode({ read: "live" })`：切回实时模式。`huru_pull` 读页面 / 接口上的最新配置。

开关存在 `.huru/config.json`，下次调用立即生效。只有用户要求时才切换：用户说「只读本地 / 用本地备份 / 不读页面」就切 local，说「读最新的 / 实时」就切 live，拿不准就问。用户没说过就按 `huru_status` 报的模式来，并把当前模式告诉用户。

## huru_pull

- `huru_pull()`：读页面当前选中的场景（页面当前编辑态）。
- `huru_pull({ scene: "<场景名>" })`：不切页面，走页面接口读任意场景的完整配置。
- `huru_pull({ target: "global" })`：读全局配置（22 个文本字段 + 全局红线 + 意图调教 + 3 个数字字段 + 2 个选择型字段）。
- `huru_pull({ fields: ["处理流程", "场景知识"] })`：只把这些字段写进快照（省 Token，推送时也只写它们）；不传则拉全部。文件头会带 `fields:` 行。
- 返回版本文件路径 `.huru/<机器人id>/<场景名>/<时间>.md`；内容和上一版相同时不新建文件，返回上一版路径。传 `includeText: true` 会把全文放进返回结果。
- 本地模式下返回 `source: "local"`，不读页面；多个机器人都存了同名场景时传 `robot` 指定。

## huru_push

- `huru_push({ file: "<路径>", note: "改了什么" })`：把版本文件写回。短内容可以直接 `huru_push({ fields: { "场景知识": "…" } })`，不用先落文件；长文本优先走文件，省 token。
- 不传 `scene`：写页面当前选中的场景——先写页面表单，再自动点页面自己的「保存」（`save: false` 只改表单不保存）。返回 `saved: true` 表示已保存；`saved: false` 看 `warning`，需要用户在页面上手动点「保存」。
- 传 `scene`：跨场景直接写服务器（带 `rowVersion` 防并发，写完回读核对，前后各存一版快照），页面不用切过去，也不用点保存。成功时返回 `written: true`、`verified !== false` 和 `version`（写入后的新版本文件）。
- 传 `target: "global"`：写全局配置，同样直接写服务器。当前页面停在「全局配置」时不传 `target` 也一律走接口，不写页面表单。
- `readMode` 是 `local` 时照样写服务器，以本地内容为准，返回里会标明。
- 整批先校验再写：任一字段超限、超条数、变量不认识、场景或转接对象不存在，一个字段都不会写。
- 写完后扩展会自动刷新配置页，返回里 `refreshed: true`。页面刷新后固定停在「全局配置」（页面自身的行为，手动刷新也一样），改的是场景时要在左侧手动点回该场景。传 `refresh: false` 不刷新，返回里会提示手动刷新。`save: false`（只改表单、没保存）或自动保存失败时不刷新，免得丢掉页面上的改动。刷新要一两秒，刚刷新完立刻调工具可能失败，重试即可。

省 Token 的改稿方式：只改一两个字段时用 `huru_pull({ fields })`；长字段（场景知识、专家 Prompt、处理流程）先用 Grep 在快照文件里定位，只 Read 那一段再 Edit，不要整文件读。

## huru_create_scene / huru_delete_scene

- `huru_create_scene({ scene: "<名称>" })`：在当前机器人下建一个只有名称的空场景。名称必填、最多 20 个字符、不能和现有场景重名；写完回读场景列表确认。新建的场景其余字段都是空的，往里写内容时后端要求场景意图、场景目标、完成条件、处理流程四项齐全。
- `huru_delete_scene({ scene: "<名称>", confirm: true })`：删除场景及其全部配置。不可撤销，只能从版本历史整体恢复；只在用户明确要求删除这个场景时调用，名称来自用户原话，拿不准就先问。必须传 `confirm: true`，否则只返回提示不会删。删除前自动存一版本地快照，返回的 `backup` 是路径。写完回读场景列表确认。
- 两个工具写完都会自动刷新配置页（`refresh: false` 不刷新）。页面刷新后固定停在「全局配置」，新建的场景要在左侧点一下才能看到。

建 / 删之前用 `huru_status` 的 `scenes` 核对名称。

## 字段与上限

| 字段 | 上限 |
| --- | --- |
| 场景名称 | 20 |
| 场景职责 | 50 |
| 正例 · 反例 | 500 |
| 完成话术策略 | 120 |
| 情绪安抚 | 150 |
| 对话原则 · 表达约束 | 200 |
| 场景意图 · 场景目标 · 边界条件 | 500 |
| 处理流程 | 4000 |
| 场景知识 · 专家 Prompt | 20000 |

富文本（走页面编辑器）：处理流程、场景职责、边界条件、对话原则、表达约束、情绪安抚、完成话术策略。其余是普通文本域 / 输入框。

「高级配置」没展开时，里面的 9 个字段不在 DOM 里，`huru_status` 会报「页面上找不到这个字段」，读写都要让用户先展开一次。已展开的其他页签是 `display:none`，可以直接写。

## 全局配置

页面右侧选中「全局配置」卡片时，`huru_pull` / `huru_push` 自动改用全局字段，版本快照存到 `.huru/<机器人id>/全局配置/`：

- 基础：角色名称 30、话术风格 60、开场白话术 500、模型异常兜底话术 200、转人工话术 60、挂断话术 60、沉默提醒话术 40、沉默超限话术 60、沉默提醒智能提示词 / 沉默超时智能提示词（不限）、满意度评价话术 500
- 高级：对话原则 200、表达约束 200、情绪基线 150、完成话术策略 120、兜底承接语 20、生成要求 / 表达风格 / 内容约束（常规、富文本各一套，各 1000）

同名标签（对话原则、表达约束、完成话术策略）按当前目标自动解析到场景版或全局版。三个数字输入框（兜底触发轮数 1 ~ 10、沉默触发间隔（秒）1 ~ 60、沉默最大提醒次数 1 ~ 5）只走接口；两个卡片选择（兜底动作、沉默超限动作）也只走接口，填 `HANDOFF`（转接人工）或 `HANGUP`（挂断通话），中文名也认，其他值整批拒绝；其余列表类控件（满意度按键规则、全局转人工方式等）不支持。承接语的三段提示词要么都填、要么都留空。接口里没有的字段（比如没配过的转人工话术、承接语提示词）会标成不可用，快照里不写小节，不会被当成空值。

### 沉默提醒方式和承接语（只走接口）

- 沉默提醒方式：固定话术（`FIXED`）或 智能生成（`INTELLIGENT`）。选智能生成时两个智能提示词必须非空；选固定话术时沉默提醒话术至少一条。
- 启用承接语（开 / 关）、承接语模式（系统默认 `SYSTEM` / 自定义 `CUSTOM`）、启用智能承接（开 / 关）。
- 固定承接组，1 ~ 255 组。正文格式：

  ```
  ### 承接组 1：general 通用对话承接
  用途：用户补充或说明情况时使用。
  话术：您说的情况我了解了。
  话术：请稍等一下。
  ```

  组 ID 自己起（字母、数字、下划线、连字符），不能重复；必须且只能有一个 ID 为 `general` 的通用对话承接组；组名非空、最多 20 字、不重复；用途说明非空；话术至少 1 条，每条非空、最多 20 字。
- 联动规则按写入后的最终状态校验：启用承接语时，启用智能承接、兜底承接语（最多 20 字）和固定承接组必须齐全；模式选自定义时，六项自定义提示词（常规和富文本的生成要求、表达风格、内容约束）必须都填；这六项要么都填、要么都留空。

## 场景配置：配置模式、场景启用、转人工方式、采集变量、FAQ 知识库（只走接口）

- 配置模式：普通（`STANDARD`）或 专家（`EXPERT`）。专家模式要求专家 Prompt 非空；普通模式要求处理流程和完成条件非空。
- 场景启用（开 / 关）：走单独的 `scene/enabled/update` 接口，带 `rowVersion`，写完回读核对。
- 转人工方式（场景级）：`默认全局` / `默认路由` / `客服 张三（12345）` / `客服组 售后组` / `IVR 总机`。选了客服、客服组、IVR 必须带转接对象（名称或 id）。条件组级别的转人工方式写在「转人工条件」里。
- FAQ 知识库（页面「关联知识 → FAQ知识库」，接口里没给这一段时按页面默认值显示）：
  - 启用 FAQ 知识库（开 / 关）
  - FAQ 库：选中的 FAQ 分组 id，用逗号、空格或换行分隔（如 `2, 11`）；启用 FAQ 知识库时至少选一个，且 id 要在可用的 FAQ 分类里（`v3/agent/config/faq/categories`，读不到分类清单时不拦）
  - FAQ 命中时回复策略：`ORIGINAL`（直接返回FAQ答案）或 `AUTO_REWRITE`（模型改写）
  - FAQ 命中置信度：95 ~ 100 的整数；候选 FAQ 数量：1 ~ 10 的整数；兜底候选最低置信度：40 ~ 94 的整数
  - 页面规则：FAQ 与 RAG 二选一，启用 FAQ 时会把场景的 RAG 一并关掉（返回的 `warning` 里有说明）
- 采集变量，正文格式：

  ```
  ### 采集变量 1：设备名称（13778）
  是否必填：是
  分段采集：否
  提取说明：说明 AI 应如何识别该变量
  收集策略：什么情况下主动追问
  正例：我家的豆浆机
  反例：豆浆机坏了
  ```

  绑定变量必填，写名称或 id，只能是可用于场景采集的变量；提取说明最多 200 字、收集策略最多 300 字、正例 / 反例每条非空且最多 50 字。
- 关联工具、RAG 暂不支持。

全局配置一律走接口，不写页面表单：页面表单里的输入框不一定渲染（沉默提醒话术列表为空时，页面上只有「添加」按钮），页面自己的保存也会被接口拦（空列表会被拒）。沉默提醒话术写的是列表第 1 条，接口里没有这一段时会自动补成数组。接口要求兜底动作非空（否则返回 code 1010）：写转人工话术 / 挂断话术时，把「兜底动作」和话术放在同一次推送里。

## 标签 / 列表类字段（只走接口）

页面上是「先输入、再点添加」的控件，MCP 不模拟点击，直接走页面接口写服务器。跨场景传 `scene`，全局传 `target: "global"`。

| 字段 | 位置 | 条数 | 每条 |
| --- | --- | --- | --- |
| 完成条件 | 场景 → 基础配置 | 1 ~ 6 条 | ≤ 40 字 |
| 场景红线 | 场景 → 高级配置 → 场景基线 | 最多 6 条，可以 0 条 | ≤ 30 字 |
| 转人工条件 | 场景 → 高级配置 → 转人工 | 最多 5 组，每组 1 ~ 10 条 | ≤ 40 字 |
| 全局红线 | 全局配置 → 高级配置 → 对话基线 | 最多 6 条，可以 0 条 | ≤ 30 字 |
| 意图调教 | 全局配置 → 高级配置 → 意图调教 | 最多 10 条 | 用户输入、原因各 ≤ 100 字 |

版本文件里的写法：

```markdown
## 场景红线
不得编造联系人姓名或电话。
未匹配时不得编造处理方案。

## 转人工条件
### 条件组 1：默认全局
条件：用户明确要求转人工

### 条件组 2：客服 <转接对象>（<id>）
条件：用户投诉

## 意图调教
### 示例 1
用户输入：<用户原话>
命中场景：<场景名>
原因：<命中原因>
```

- 红线、完成条件：一行一条；小节留空表示清空（完成条件不能清空）。
- 转人工条件：每组先写 `### 条件组 N：方式`，方式只能是 客服 / 客服组 / 默认路由 / IVR / 默认全局；客服、客服组、IVR 后面要写转接对象（名字或 id，括号里是 id）。每条条件写 `条件：内容`。
- 意图调教：每条先写 `### 示例 N`，再写 `用户输入：…`、`命中场景：…`（场景名或场景 id）、`原因：…`；三项都要填。
- 转接对象写成「名字（id）」或只有 id；命中场景写场景名（场景被删时写 id）。
- 这些条目用的也是富文本编辑器，`{{变量名}}` 的规则和下面一样。
- 格式写错、超条数、超字数、场景或转接对象不存在：整批拒绝，一个字段都不写。

## 变量

富文本里的变量写成 `{{变量名}}`，名字必须在该页面的变量清单里，否则整批拒绝。插入变量后页面计数加 3（变量按 1 个字计，两侧的保护字符各 1 个字）。

## 常见失败

- `页面上找不到这个字段` / `字段所在的面板没有展开`：字段所在的面板没展开（如「高级配置 → 场景基线」），让用户展开后重试。
- `本地没有「x」的快照`：本地模式下这个场景还没拉过；切回 live 拉一版，或和用户核对场景名。
- `找不到字段的表单 onChange，页面结构可能已变化`：页面改版了，扩展的 `src/content/page-bridge.js` 需要更新。
- `变量名 xxx 不在页面清单里`：检查变量名，或在页面上复制一个已有变量确认名称。
- `场景配置不完整`：空场景缺了场景意图 / 场景目标 / 完成条件 / 处理流程，补上再写。
- `端口 47820 已被占用`：已有服务器会接管，本实例自动改为代理（`POST /rpc`），一般不用处理；代理也失败时关掉其它使用 huru 的会话后重试。

## 版本文件

默认在当前项目的 `.huru/` 下，需要时提醒用户把它加进 `.gitignore`。
