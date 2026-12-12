# 记忆索引

> 每次开工先读这个文件。
> 保持短：这里只放索引和稳定事实，细节放到下面对应的文件里。
> 超过 150 行就该清理了。

## 这是什么

呼入机器人插件
一句话目标见 [SPEC.md](../SPEC.md)。

## 稳定事实

（很少变的东西。变一次改一次。）

- 技术栈：Chrome MV3 扩展（原生 JS / HTML / CSS，无构建工具）
- 运行方式：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选项目根目录；改完代码在扩展页点「重新加载」。
- 关键路径：目标页面 `https://b.163.com/deepvox/agentbot?id=<机器人id>`；两个字段的控件 id 是 `promptConfig_processFlow`（富文本编辑器）和 `promptConfig_knowledge`（原生文本域）。
- 外部依赖 / 账号：目标页面需要登录网易云商；v2 的模型 API Key 由使用者自备，插件不连任何后端。
- Claude Code 直写（v3）：`.mcp.json` 启动 `tools/mcp-server.mjs`（stdio MCP），服务器监听 `127.0.0.1:47820`，扩展后台连过来，再转给内容脚本；版本文件在 `.huru/<机器人id>/<场景名>/`，已忽略。
- 验证分工：页面行为由使用者本人验收；开发侧只做不写入页面的单元测试。

## 现在在哪

（每次收尾都更新这一节。）

- 当前里程碑：v1、v2、v3 完成；2026-12-11 统一插件 `huru`（`/huru:init`、`/huru:build`、`/huru:eval`、`/huru:kb`、`/huru:davinci` 五个技能 + MCP 中台 + 外挂）。主目录 main 是 `43f71da`（扩展 0.2.17、插件 0.4.0）；远端 main 还在 `998bf2b`。工作区 `claude/loving-taussig-bce5d9` 里未提交的改动：弹窗概览改成两个指标 + 发布记录（T42），新增 `huru_publish` 和 `/huru:publish`（T43），扩展 0.2.19、插件 0.4.1
- 进行中：无。T42、T43 代码完成、测试通过，已构建到工作区 `dist/` 和 `release/huru-robot-assistant-v0.2.19.zip`，未提交，未在真实扩展 / 真实发布上验收；T38（关联工具）未做。
- 下一步：提交并合并到 main、在主目录构建 → 使用者刷新扩展验收；插件要 `claude plugin marketplace update huru-marketplace` 后重开会话才有 `/huru:publish`
- 备注：标签 / 列表类字段（完成条件、场景红线、转人工条件、全局红线、意图调教）只走接口：场景 `scene/detail` + `scene/save`，全局 `config/global/detail` + `config/global/save`；条数和每条字数由插件按页面规则校验，不依赖后端。写当前打开的页面时整批走接口并提示刷新页面。格式与规则见 `research/FINDINGS.md`「标签 / 列表类字段」和 `src/lib/mcp-list.js`。
- 备注：后端保存场景时要求场景意图、场景目标、完成条件、处理流程四项都非空（code 1010「场景配置不完整」）；新建的空场景只写列表类字段会被拒。
- 备注：版本文件里，正文里和字段小节重名的 `##` 标题会加一个零宽空格转义（`tools/lib/version-doc.mjs`），读文件时还原；`###` 和不重名的标题原样写。
- 备注：MCP 工具 10 个（status / scan / pull / push / create_scene / delete_scene / mode / test / davinci / variable），定位是中台，不含业务逻辑；技能只有 `init`、`build`、`eval`、`kb`、`davinci` 五个，参数和字段上限见 `plugins/huru/references/mcp-tools.md`，文本测试见 `text-test.md`。规则文档以 `plugins/huru/references/` 为准；配置手册、框架模板、系统提示词、评测 SOP 和出题指南是外挂，默认内容在 `plugins/huru/defaults/`，由 `plugins/huru/scripts/addons.mjs` 管理（见 `references/addons.md`），`npm run kb:sync` 同步到 `defaults/`。新建走 `scene/create`，删除走 `scene/delete`（要 `confirm: true`，删除前自动存一版本地快照）。读取来源开关在 `.huru/config.json` 的 `readMode`（`live` / `local`），用 `huru_mode` 切换，`huru_status` 会报当前模式。
- 备注：端口 47820 被旧版本服务器占着时，新会话的服务器会自动改成代理转发给旧实例，工具行为就像旧版；`claude plugin update` 之后如果行为没变，先看是不是还有旧的 `mcp-server.mjs` 进程占着端口。
- 备注：跨场景写入走 `scene/detail` → 只替换指定字段 → `scene/save`（带 `rowVersion`）→ 回读核对；空场景保存要求场景目标 / 完成条件 / 处理流程齐全，「完成条件」是 `completionConfig.criteria` 字符串数组，按行读写（`SCENE_API_FIELDS`，只走接口不走页面表单）。接口成功码实测 0/200 都算成功。
- 备注：当前页面写入默认自动点页面自己的「保存」按钮；`save: false` 只改表单。自动保存实测页面上只有一个可见可用的「保存」按钮。
- 备注：2026-12-05 插件已安装（用户级，按本地目录直接读 `plugins/huru/`），项目根 `.mcp.json` 已删；工具名改为 `mcp__plugin_huru_huru__*`，技能在别的项目是 `/huru:huru`。
- 备注：插件在 `plugins/huru/`（自包含，ws 随包），副本用 `npm run plugin:sync` 同步，`tests/plugin.test.js` 守住漂移；版本文件默认写到「当前项目/.huru」。改完源文件记得 sync。
- 备注：v3 验收时修了三个 bug（隐藏字段读取丢 `allowHidden`、空字段的 `onChange` 因 value 不是字符串找不到、版本去重被结尾空白破坏），见 `pitfalls.md`。MCP 服务器进程要重启（重开会话）才会用上版本去重的修复。
- 备注：「高级配置」未展开时里面的 9 个字段不挂载到 DOM，`huru_status` 会报「页面上找不到这个字段」；展开一次后全部可读写。页签之间仍是 `display:none`，可以直写。
- 备注：2026-12-05 使用者验收时发现「页面桥接没有响应」（同一脚本文件列在两个世界，MAIN 世界拿不到），已修复并用真实扩展在真实页面上端到端验证通过。两个世界的清单不能共用脚本文件，有测试守住。
- 备注：2026-12-05 使用者确认弹窗可以用了。模型请求放后台服务线程，接口域名用可选主机权限在配置页「保存并授权」时申请；API Key 只在后台读取和发送，界面上的错误文字先抹密钥。配置页的「测试连接」只测已保存的配置。
- 备注：结构化规则 2026-12-05 全部确认（见 SPEC「结构化规则」）：字段名和顺序以原文为准、模型不改字只重排断行、分点编号统一成 `1.`、块之间空一行、变量原样保留。结构化结果先进对比页，确认才写入；变量有出入或超字数上限时不能确认。
- 备注：弹窗里可以插入变量，清单取自页面接口 `POST /api/deepvox/console/v3/agent/variable/query`（接口不可用时退回「只能选字段里已有的变量」）。插一个变量页面计数加 3。
- 备注：跑 e2e 前要关掉占用 `E:\codex\cua\profile` 的 Chrome（`cua.mjs` 起的那个），否则起不来。
- 备注：插件图标是黑猫裁图（`icons/`，源图 `assets/icon-source.jpg`）；打包用 `npm run build`，产出 `dist/` 和 `release/huru-robot-assistant-v<版本>.zip`；发布用 `gh release create`。已发 v0.2.0 和 v0.2.1（v0.2.1 的 tag 对应最新源码）。
- 备注：2026-12-05 视觉从 iOS 改成 Claude Code Desktop 那种紧凑工具风格，配色是中性黑白灰、面板纯白（深色 #1E1E1E），不是 Claude 的暖色调；弹窗、配置页、展开按钮都改了；配置页简化成开关 + 字段下拉 + 模型开关，诊断模块已删；弹窗里的滚轮死区也修了（见 pitfalls）。
- 备注：一键结构化默认在本地排版（`src/lib/structure-format.js`，瞬间完成、只调换行和编号）；模型改成配置页的「一键结构化用模型」开关，默认关。标题规则是 # ~ ####，标题之间空一行；对比页只展示原文 / 新文，不做格式检查。

## 指针

| 想知道 | 去读 |
|--------|------|
| 需求、验收标准 | `../SPEC.md` |
| 为什么这么定 | `decisions.md` |
| 踩过的坑 | `pitfalls.md` |
| 任务队列 | `../tasks.json` |
| 上次做到哪 | `../sessions/` 里最新的一个 |
| 调研结论 | `../research/FINDINGS.md` |
