---
name: build
description: 配置呼入机器人场景并写回平台。
argument-hint: "[机器人名] [场景名]"
user-invocable: true
---

# 配置机器人场景

在本地定稿场景内容，用 MCP 工具写回平台，再按版本归档。

内容怎么写以外挂的配置手册为准。先运行 `node "${CLAUDE_PLUGIN_ROOT}/scripts/addons.mjs" show`，`docs.configManual.path` 就是手册路径，机制见 `${CLAUDE_PLUGIN_ROOT}/references/addons.md`。手册存在时按它的 5.3 写法规范、5.5 场景意图、5.6 高级配置和第 6 章确认清单执行；不存在时本技能只做读取、写入、归档和字数 / 变量校验，不按任何规范改写或补全内容，并告诉用户可以先设置外挂。

下文的 `huru_status`、`huru_scan`、`huru_pull`、`huru_push`、`huru_create_scene`、`huru_delete_scene`、`huru_mode` 都是 MCP 工具，Claude Code 里的全名是 `mcp__plugin_huru_huru__<工具名>`。参数、字段上限、标签类字段写法和失败排查见 `${CLAUDE_PLUGIN_ROOT}/references/mcp-tools.md`。工具只做接口转发，不做业务判断。

## 硬约束

- 配置由 Claude 直接在本地定稿，再用 MCP 工具写回平台。
- `01-原始材料/` 只读，绝不修改；只放客户提供的材料，不建子文件夹。
- 输入只取 `02-整合后材料/知识库/`；需要流程图时取 `02-整合后材料/流程图/`。`会议纪要/` 只作背景。
- 配置内容以外挂的配置手册为业务主依据。手册存在时，处理流程五字段、场景知识四模块、话术三字段、ACTION 指令写法等逐字按 5.3 执行，不自行发挥；不存在时不套用任何规范。
- **新建机器人时**（不是 `/huru:init` 项目初始化），有外挂的框架模板（`docs.frameworkTemplate.path`）就同时读它，按完整空白结构建立骨架；没有模板时按配置页的字段逐项填。材料不足标“待补”，不得编造。
- 涉及 USER Prompt、ACTION、输出协议、转人工条件组、工具或知识白名单时，读外挂的系统提示词参考标准（`docs.systemPrompt.path`）；SYSTEM Prompt 原文在该文档第 5 章，只读，不得修改。没有这份文档时只按平台现有协议写，不臆造协议字段。
- **每次保存后必须发布，并归档发布后的当前版本快照。** 发布是本流程的默认收尾动作；未确认发布状态、未归档新版本视为任务未完成。
- **`huru_push` 返回 `saved: true` 只代表页面保存成功，不等于平台已发布。** 发布用 `huru_publish`（`/huru:publish`）：不带 `confirm` 先看发布前检查结果，用户确认后带 `confirm: true` 才真正发布（版本名 ≤20 字、更新内容 ≤100 字）。只有平台确认发布后才把版本标为 `published`；未确认只能标 `saved`，评测前必须说明。
- **同一机器人同一时间只允许一个配置写入。** 写之前确认没有其他会话在改同一机器人；`huru_push` 报版本冲突或回读不一致时，重新 `huru_pull` 后再改，不得拿旧文件覆盖。
- **只改目标场景和目标字段。** 不整篇重写无关场景，不顺手改平台 SYSTEM Prompt，不把评测报告或客户原文粘进配置。
- **写入的每个变量都必须写成 `{{变量名}}`，且名称在页面变量清单里。** `huru_push` 整批校验；任一字段超限或变量不认识时整批拒绝，先把内容改对再重推。
- **空场景首次保存时，场景意图、场景目标、完成条件、处理流程四项必须齐全。** 完成条件一行一条。
- **列表类字段按 `references/mcp-tools.md` 的条数和字数上限写。** 写错条数或格式时整批拒绝。
- **建立或更新测试基线必须用 `readMode: live` 的全量快照。** `huru_status` 返回 `readMode`；如果是 `local`，先确认用户是否要基于本地备份操作，不能把本地旧快照当作平台现状归档。
- **`huru_pull({ fields: [...] })` 只用于本地改稿省 token。** 这种文件头会写 `fields:`，表示只含指定字段，**不能直接归档为测试基线**；push 成功后必须再全量 `huru_pull` 一版，归档全量版本。
- 新建或删除场景用 `huru_create_scene` / `huru_delete_scene`。删除不可撤销，只在用户明确要求删除该场景时执行，并传 `confirm: true`；删除前会自动备份一版。
- 不确定字段是否在页面上时，先 `huru_scan` 核对标签、上限和可见性；不猜字段名，不把列表类控件当成文本字段写。

## 读取与校验

1. 读 `${CLAUDE_PROJECT_DIR}/.claude/inbound-bot.json` 和 `.claude/sessions.local.json`。缺少任一文件就让用户先跑 `/huru:init`。
2. 校验 `schema_version` 分别为 `wtf-project/v1`、`wtf-sessions/v1`，以及 JSON 可解析。
3. 定机器人：用户指定就用指定项，否则用 `active_bot`。对应项必须存在于 `bots` 且有真实 URL；否则停止。临时指定不改配置。
4. 调 `huru_status`：确认已连接、当前机器人就是目标机器人、场景列表里存在目标场景，并查看 `readMode`。未连接时让用户打开机器人页面并确认 Chrome 扩展已加载；场景为空时让用户切到「流程」页签选中场景；高级字段缺失时让用户展开「高级配置」。`readMode` 为 `local` 时，先问用户是否要基于本地备份操作；要读平台现状就用 `huru_mode({ read: "live" })` 切回实时。
5. 确认 `.agent/SPEC.md` 有可用验收标准，并读取 `.agent/tasks.json` 中 `kind=build`、`status=todo` 的任务。没有验收标准不得改配置。
6. 判断本次是否为**新建机器人**：如果是，有外挂的框架模板就先按它建立完整骨架（`docs.frameworkTemplate.path`），再填已确认内容；不得把 `/huru:init` 当成机器人初始化。单个新场景用 `huru_create_scene` 创建，再写场景意图、场景目标、完成条件、处理流程四项；删除场景只在用户明确要求时用 `huru_delete_scene` 并传 `confirm: true`。

## 版本与基线

1. 读 `05-Huru配置/<机器人>/版本记录.md`，确认目标场景当前最新版本和发布状态；没有记录时视为首次配置。
2. 需要看平台现状时，先 `huru_pull({ scene: "<场景名>" })` 全量拉一版，不要凭记忆改；全局配置用 `huru_pull({ target: "global" })`。
3. 只改一两个字段时，可以用 `huru_pull({ scene: "<场景名>", fields: ["处理流程"] })` 省 token；但这份文件头会带 `fields:`，只作改稿底本，不能直接归档。
4. 拉取返回 `path`；内容与上一版相同时会返回上一版路径，这是正常的，不代表拉取失败。
5. 只编辑这一次的目标小节，保留文件头（`robot`、`scene`、`sceneId`、`time`、`kind`、`note`、`empty`、`fields`）不动。

## 定稿与写入

1. 有外挂的配置手册 / 框架模板就按它们写出最终文本（路径见 `addons.md`）；没有就按用户给的材料和平台现有字段写，不自行套用规范。处理流程、场景知识分别落在版本文件对应的 `##` 小节下。
2. 写入前逐项自检（有配置手册时前两项按手册 5.3.3、5.3.4 查；没有手册就只查后四项）：
   - 处理流程满足手册 5.3.3 的格式红线，流程块之间只有一个空行，流程内部无空行。
   - 场景知识满足手册 5.3.4 的四模块要求，条目之间空一行，模块之间不混写。
   - 每个字段字数不超过页面上限，见 `references/mcp-tools.md` 的字段表。
   - 所有 `{{变量}}` 都在页面变量清单里。
   - 话术键在 `## 处理流程话术` 中有且仅有一个同名条目。
   - 不含密钥、账号、未脱敏手机号或客户原始通话记录。
3. 调 `huru_push({ scene: "<场景名>", file: "<版本文件路径>", note: "<这次改了什么>" })`。
   - 场景写入不切页面，直接写服务器；成功时返回 `written: true`、`verified !== false` 和 `version`（写入后的新版本文件）。
   - 全局配置用 `huru_push({ target: "global", file: "<版本文件路径>", note: "<这次改了什么>" })`，不切页面、直接写服务器；成功后看 `verified` 和 `version`。
4. `huru_push` 失败、`verified: false`、没有返回 `version`、页面模式 `saved: false`，或出现 `warning` 时，停止后续动作，先向用户报告原因。页面模式 `saved: false` 时必须让用户在页面上手动保存并确认，不能直接归档为已保存。不要连续重推同一份文件；先重新 `huru_pull` 核对平台现状，再决定是否改。
5. 保存后必须读回核对：以返回的 `verified` 和写入后版本文件为准；仍不放心时再 `huru_pull({ scene })` 拉一版，逐字比对处理流程和场景知识。出现 `verified: false`、字段被列表吞并、流程内空行或 sha256 变化，视为失败。

## 发布与归档

1. **确认发布状态。** 平台有独立「发布」动作时，让用户在页面上点击发布并回复结果；平台保存即生效时，让用户确认“已生效”。确认后才用 `published`，否则只能用 `saved`。
2. **归档必须是 `readMode: live` 下的全量版本文件，文件头不能有 `fields:` 行。** 如果这次用了按字段拉取，push 成功后先 `huru_pull({ scene })` 或 `huru_pull({ target: "global" })` 全量拉一版；页面模式保存后如果版本里缺少完成条件、场景红线或转人工条件，也先全量拉一版再归档。`huru-snapshot.mjs` 遇到局部快照会直接拒绝。
3. 用全量 `version` 路径归档，不要用自己编辑前的旧文件：

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/huru-snapshot.mjs" \
     --root "${CLAUDE_PROJECT_DIR}" \
     --file "<huru_push 返回的 version 路径>" \
     --publish-state "<published 或 saved>" \
     --note "<这次改了什么>"
   ```

   脚本会：
   - 在 `05-Huru配置/<机器人>/场景/<场景>/` 新增 `V001` 起的版本文件；
   - 在 `02-整合后材料/已定稿/场景配置/<机器人>/` 写 `<场景>_配置快照_V001.json` 和 `.sha256`；
   - 重建 `05-Huru配置/<机器人>/版本记录.md` 和 `版本记录.json`。

4. 脚本输出 `unchanged: true` 时，说明字段与上一版完全相同，没有新版本；不要手工造版本号，也不要改版本记录。
5. 归档成功后，把版本号、归档路径、测试基线路径和 `fields_sha256` 写进任务证据。

## 收尾

1. 只有验收证据满足对应 AC 时才把任务改为 `done` 并填写 `evidence`；否则保持 `doing` 或改为 `blocked` 并写明原因。
2. 更新 `.agent/tasks.json`、`MEMORY.md` 和当天 `.agent/worklogs/YYYY-MM-DD.md`，记录版本号、归档路径、发布状态和下一步。
3. 更新项目根目录 `台账.md` 的「机器人与场景」表：本次改动的场景写当前版本、发布状态（`published` / `saved`）和基线快照路径；新发现的限制追加到「未决问题与已知限制」。台账不存在时按 `${CLAUDE_PLUGIN_ROOT}/templates/台账.md` 新建（`{{CLIENT}}` 换成客户名，`{{DATE}}` 换成当天日期）。只改对应的行，不重写整页。
4. 不主动安排评测；需要评测时由用户明确要求后走 `/huru:eval`。
