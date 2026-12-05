# 坑与解法

> 现象 → 原因 → 解法。写的时候把**报错原文**抄进来，
> 这样下次遇到同样错误能直接搜到。

---

## 2026-12-05 — 直接改富文本编辑器的 DOM 做整段替换，页面不同步、变量保护字符错乱

- **现象**：往 `.ql-editor` 里 `insertAdjacentHTML` 追加一个 `<p>` 再派发 `input` 事件，页面计数会变；但 `innerHTML =` 整段替换时，页面表单的值不变。用从 DOM 反推的值写回去后，页面计数从 `2805/4000` 变成 `2817/4000`，每个变量两侧的 U+FEFF 从 2 个变成 4 个。
- **原因**：编辑器内核（Quill）对整段替换的 DOM 变更处理不可靠；行内嵌入两侧的保护字符是内核加的，自己拼 DOM 会重复。
- **解法**：不拼 DOM。调用字段自己的表单 `onChange({ target: { value } })`，让页面重建编辑器。
- **怎么避免**：富文本字段一律走表单 `onChange`；需要「改 DOM」时先在测试脚本里验证计数和变量数量。

## 2026-12-05 — 通过 React fiber 读到的 `memoizedProps.value` 可能是旧值

- **现象**：写入后页面计数已经变了，但沿 fiber 读到的 `value` 还是写入前的内容。
- **原因**：读到的是某次渲染留下的 props，不保证是最新一次提交。
- **解法**：判断写入是否生效用「页面计数 + 编辑器 DOM 文本」互相校验；文本域直接读 `textarea.value`。
- **怎么避免**：不要把 fiber 上的 props 当页面真值。

## 2026-12-05 — 页面字数计数不是字符数

- **现象**：处理流程的值长 2847 字符，页面显示 `2805/4000`。
- **原因**：计数公式是 `值.replace(/\$\{-?\d+\}/g, "X").length`——每个变量标记按 1 个字计，变量两侧的 U+FEFF 各计 1 个字。
- **解法**：弹窗的计数用同一公式；显示给用户时把 `\uFEFF${id}\uFEFF` 换成 `{{变量名}}`。
- **怎么避免**：任何「和页面对数字」的地方都先确认页面的公式。

## 2026-12-05 — 超限时页面会静默回滚

- **现象**：富文本编辑器里输入超过 4000 字后，内容被恢复成上一次的值，没有任何提示。
- **原因**：字段组件在 `onChange` 里判断超限后直接 `setContent` 回上一个值。
- **解法**：弹窗自己拦：超限时停止同步并提示。
- **怎么避免**：不要假设页面会接受任意长度的写入。

## 2026-12-05 — Bash 双引号里的 `${13778}` 被 shell 展开

- **现象**：测试脚本里想写变量标记 `${13778}`，页面里实际收到的是 `13778`，标记被破坏，测试结果无法解释。
- **原因**：在 Bash 双引号字符串里 `${...}` 是变量 / 算术展开。
- **解法**：要在页面里执行的脚本先写成文件，再 `node cua.mjs eval "$(cat 文件)"`。
- **怎么避免**：传给页面的 JS 一律走文件，不走命令行内联。

## 2026-12-05 — 刷新页面会重置选中的场景

- **现象**：在 `agentbot?id=10303` 上刷新后，右侧场景管理回到默认场景，之前选中的「门店信息查询」不再显示。
- **原因**：URL 只带机器人 id，不带场景。
- **解法**：验证前后都要重新选中场景并核对计数；刷新是丢弃内存改动的可靠手段。
- **怎么避免**：把「当前场景 + 计数」当作验证的基准，刷新后先核对再继续。

## 2026-12-05 — 「页面桥接没有响应」：同一个脚本文件列在两个世界，MAIN 世界拿不到

- **现象**：点「展开」后弹窗显示「读取失败：页面桥接没有响应，请刷新页面后重试」；页面控制台有 `PromptMessages is not defined`。
- **原因**：Chrome 对同一个内容脚本文件在一个文档里只注入一次，不区分 world。`value-codec.js`、`messages.js`、`fields.js` 同时列在隔离世界和 MAIN 世界的清单里，结果只在隔离世界注入；MAIN 世界的 `page-bridge.js` 拿不到这些全局，第一行就抛错，后面的监听没注册上。
- **解法**：MAIN 世界只保留自包含的 `page-bridge.js`，它只负责把新值交给富文本字段的 `onChange`（这一步要读 React 挂在 DOM 元素上的属性）。读字段、读计数、核对写回结果都改到隔离世界直接读 DOM——隔离世界读得到 DOM，只是读不到那些属性。
- **怎么避免**：`tests/manifest.test.js` 增加两条检查：两个世界的清单不能有相同的文件；`page-bridge.js` 里抄的协议常量与 `messages.js` 一致。排查这类问题时，用 CDP 的 `Extensions.loadUnpacked` 在自动化 Chrome 里加载真实扩展做端到端验证（脚本见 `research/assets/2026-12-05-e2e-real-extension/`）。

## 2026-12-05 — 写回时给每个变量都加保护字符，字数会凭空变多

- **现象**：在弹窗里编辑后原样还原，页面计数从 `2805/4000` 变成 `2808/4000`。
- **原因**：页面自己产生的值里，变量标记两侧的保护字符（U+FEFF）并不固定——实测 6 个变量只有 9 个保护字符（3 个两侧都有，3 个只有一侧）。写回时统一给每个变量两侧都加，就多出 3 个看不见的字符。字数接近上限时可能因此被页面拦下保存。
- **解法**：`fromDisplay(text, vars, originalValue)` 沿用原值里每个变量标记两侧的保护字符；原值里没有的（新加的变量）才两侧都加。
- **怎么避免**：往返一致要有测试。`tests/value-codec.test.js` 里有对照真实页面的用例（2847 字符、6 个变量、9 个保护字符 → 2805）。

## 2026-12-05 — 按钮不出现：内容脚本调用了模块里不存在的方法，整个脚本在第一行就停了

- **现象**：重新加载扩展并刷新页面后，字段标签行没有「展开」按钮；页面控制台也没有「配置已加载」那行日志，配置页的诊断拿不到回应。
- **原因**：`src/content/index.js` 写的是 `PromptExpandButtons.create(document)`，而模块导出的工厂叫 `createExpandButtons`。这一行抛 `TypeError: PromptExpandButtons.create is not a function`，IIFE 直接中断，后面的配置读取、诊断应答都没执行。
- **解法**：改正调用名；并把按钮的初始化和每次对齐单独用 try/catch 包住，按钮模块坏了不连累配置读取和诊断。
- **怎么避免**：假 DOM 测试是直接调用工厂函数的，没经过 `index.js`，所以拦不住；`tests/manifest.test.js` 原来也只核对模块名。现在静态检查会核对成员名——入口脚本里出现的 `PromptXxx.yyy`，模块的 `api` 对象里必须有 `yyy`（已验证：把调用改回 `create` 会被拦下）。

## 2026-12-05 — 配置页一片空白：popup.html 没加载 popup.js 用到的模块

- **现象**：打开配置页，开关没勾、白名单是空的、诊断区没有内容；页面控制台报 `Cannot destructure property 'getStore' of 'PromptConfig' as it is undefined`。
- **原因**：`popup.html` 只加载了 `popup.js`，没有加载 `src/lib/` 下的 `config.js` / `messages.js` / `fields.js`。`manifest.json` 的 `content_scripts` 里列了这些模块，但配置页是独立的扩展页面，不走内容脚本清单。
- **解法**：在 `popup.html` 里按顺序加载三个模块，再加载 `popup.js`。
- **怎么避免**：`tests/manifest.test.js` 加了静态检查——入口脚本里出现的 `Prompt*` 全局，必须由排在它前面的某个脚本提供；配置页和两个世界的内容脚本都查。

## 2026-12-05 — `node -e` 里的中文参数在 Windows 上匹配不到文件内容

- **现象**：用 `node -e` 传含中文的正则去替换 Markdown 文件里的中文行，输出 `changed: false`。
- **原因**：命令行参数经 Git Bash → Windows 的编码转换后与文件里的 UTF-8 不一致。
- **解法**：含中文的脚本写成文件再执行（Python 脚本加 `# -*- coding: utf-8 -*-`）。
- **怎么避免**：批量改文档用脚本文件，不用 `node -e` 内联。

## 2026-12-05 — 后台 `importScripts` 的相对路径按后台脚本自己的地址解析

- **现象**：`tests/manifest.test.js` 报 `importScripts 引用了不存在的文件：../lib/config.js`（测试按扩展根目录解析）。真实情况更糟：`new URL('../lib/config.js', 'chrome-extension://<id>/src/background.js')` 得到 `chrome-extension://<id>/lib/config.js`，扩展根目录下并没有 `lib/`。
- **原因**：service worker 里 `importScripts` 的相对路径是相对后台脚本自己的 URL（`/src/background.js`），不是相对 manifest 所在目录。
- **解法**：写 `./lib/config.js`。
- **怎么避免**：`tests/manifest.test.js` 里按后台脚本所在目录解析 `importScripts` 的路径并核对文件存在、提供用到的 `Prompt*` 全局。

## 2026-12-05 — 配置目录里留着旧的 service worker 注册时，Chrome 会先用旧脚本跑几秒

- **现象**：自动化 Chrome 里加载真实扩展后，配置页点「测试连接」报 `Could not establish connection. Receiving end does not exist.`；后台里 `typeof PromptConfig` 是 `undefined`（跑的还是骨架阶段那个只监听 `onInstalled` 的旧 `background.js`）。同一份文件拷成临时副本加载则正常。
- **原因**：自动化配置目录里保留着这个扩展之前的 service worker 注册，Chrome 启动后先用缓存的旧脚本启动线程，随后才更新。
- **解法**：e2e 脚本先等后台加载到新脚本（`typeof PromptModelClient === 'object'`）再继续。
- **怎么避免**：e2e 里凡是依赖后台的步骤都先做这个等待；使用者重新加载扩展后如果第一次点「测试连接」提示「后台没有响应」，过几秒再点一次。

## 2026-12-05 — 自动化点不到扩展的授权气泡

- **现象**：脚本触发「保存并授权」后，`chrome.permissions.request` 一直不返回（有时 Chrome 会直接放行，有时不会），配置页的保存流程卡在等授权。
- **原因**：授权气泡是 Chrome 的原生界面，不在页面 DOM 里，Playwright 点不到。
- **解法**：e2e 里不点这个按钮；需要「已保存但未授权」的状态时直接写 `chrome.storage.local` 再刷新配置页。需要验证请求真的发出去时，用声明了主机权限的临时副本。
- **怎么避免**：任何会弹 Chrome 原生界面的按钮（授权、下载、通知）都不要放进 e2e 的点击路径。

## 2026-12-05 — 自动化 Chrome 的配置目录被占用时起不来

- **现象**：`launchPersistentContext` 报 `Target page, context or browser has been closed`，Chrome 输出的中文乱码是「配置文件已在现有的浏览器会话中打开。」
- **原因**：同一个 `--user-data-dir`（`E:\codex\cua\profile`）已经被 `cua.mjs` 起的 Chrome 占用。
- **解法**：跑 e2e 前先关掉占用这个目录的 Chrome：`Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*cua\profile*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`。只按配置目录过滤，不要误杀使用者自己的 Chrome。
- **怎么避免**：e2e 脚本开头检查 9222 端口或配置目录是否被占用；用完 `cua.mjs` 记得关掉浏览器。

## 2026-12-05 — 编辑器的 innerText 会在段落之间多出空行，不能拿来判断字段值

- **现象**：真实内容在编辑器的 `innerText` 里每个 `### 步骤N` 前面都有空行，格式检查却报「块标题前面要空一行」。
- **原因**：`innerText` 在块级元素之间会多渲染一个空行；字段值里每个段落就是一行（`readEditorValue` 按 `<p>` 拼），`### 步骤2` 前面一段是「结束：不适用：否」，中间没有空段落。
- **解法**：判断字段值用 `readEditorValue` 的结果，不用 `innerText`。格式检查报的是对的。
- **怎么避免**：e2e 里核对行号时用弹窗文本域里的内容，不用 `innerText`。

## 2026-12-05 — 真实扩展和临时副本同时加载时，按钮、弹窗、事件名会撞

- **现象**：e2e 里真实扩展和临时副本都注入内容脚本，按钮类名、弹窗 id 相同，点一个按钮会弹出两个弹窗。
- **原因**：两个扩展的隔离世界各自监听同一个 DOM 事件 `prompt-kit:expand`，弹窗宿主 id 也一样。
- **解法**：临时副本里把按钮类名、弹窗 id、展开事件名都加 `-e2e` 后缀（事件名只在 `expand-button.js` 里定义，`index.js` 用它的常量，不用改）。
- **怎么避免**：脚本里替换前先断言源字符串存在，找不到就报错，免得页面改版后悄悄替换失败。

## 2026-12-05 — 弹窗里的滚轮有死区：统一拦 wheel 只放行了文本域

- **现象**：弹窗打开后，鼠标在顶栏、页脚、内边距或变量选择器的某一行上滚轮，内容完全不动；在文本域上滚是正常的。
- **原因**：`onScroll` 只把 `event.target` 与几个可滚元素做全等比较，其余一律 `preventDefault`。指针落在这些区域的子元素上（比如选择器的行按钮、检查结果的每一项）时，target 不是列表本身，于是被拦掉；落在顶栏 / 页脚上也被拦掉。
- **解法**：先判断指针是否在某个可滚容器里（用 `contains`，而不是全等），是就交给它；否则把 `deltaY` 转给当前编辑区（对比页按指针所在的栏）；只有遮罩上仍然只拦不转。按行 / 按页滚动时把 delta 换算成像素。
- **怎么避免**：凡是「拦截默认行为再自己处理」的地方，都要想清楚指针可能落在哪个子元素上；写测试时把事件派发在行元素上，而不是容器上。

## 2026-12-05 — 弹窗的 `sheet` 没放进返回对象，滚轮转发永远找不到弹窗范围

- **现象**：测试里弹窗内的滚轮被拦掉了，但 `scrollTop` 没变；写的「是否在弹窗里」判断一直为假。
- **原因**：`build()` 返回的 `ui` 对象里没有 `sheet`，`ui.sheet.contains(...)` 直接抛错之前先被判成 falsy（`ui.sheet && ...`）。
- **解法**：把 `sheet` 加进 `build()` 的返回值。
- **怎么避免**：UI 里用到的每个节点都要在返回对象里列出来；新加的 DOM 引用先在 `uiOf` 的测试辅助里对一遍。

## 2026-12-05 — 同一秒写两个版本文件，`-2` 后缀会排到 `.md` 前面

- **现象**：版本目录里 `20261205_194012.md` 和 `20261205_194012-2.md` 同时存在时，`readdir().sort()` 把 `-2` 版排在前面，「最新一版」取错。
- **原因**：`-`（45）的字符码比 `.`（46）小，按文件名字符串排序时 `-2` 在前。
- **解法**：重复写入的后缀改成下划线：`20261205_194012_2.md`，`_`（95）排在 `.` 之后，字符串排序就是时间顺序。
- **怎么避免**：凡是靠文件名排序取「最新」的，先在测试里造同秒两条并断言 `latest`。

## 2026-12-05 — 真实页面验收 v3 时踩到的三个坑

- **隐藏字段读取丢了参数**：`createFieldIo` 的 `read(id)` 把 `options` 吞掉了，`readField(doc, id)` 没有拿到 `allowHidden`，隐藏页签里的「专家 Prompt」明明读得到却报「面板没有展开」。凡是薄封装，参数要原样透传；测试只覆盖了 `readField` 的直接调用，没覆盖 `io.read(id, opts)`。
- **空字段找不到 onChange**：新建场景的处理流程是空的，组件 props 的 `value` 是 `undefined`，桥接按 `typeof props.value === 'string'` 判断就一个都匹配不上，报「找不到字段的表单 onChange」。按 `id` 命中时不要看 value 类型；查找起点从 `el.parentElement` 扩到 `el` 本身。
- **版本去重永远不生效**：富文本读出来的值结尾带换行，`buildDoc` 写文件时会把结尾空白去掉，而 `sameFields` 拿「未处理的当前值」和「已去掉空白的旧值」比较，永远不相等，每次 pull 都新建一版。比较前两边都做同样的 `/\s+$/` 归一化。测试数据要带上结尾换行才能覆盖到。

## 2026-12-05 — 插件按版本缓存，改完代码不生效；重启后旧进程占端口导致工具消失

- **现象**：改完 `tools/mcp-server.mjs` 并 `npm run plugin:sync`，重启 Claude Code 后调用工具还是旧行为；再重启一次，`mcp__plugin_huru_huru__*` 直接报「No such tool available」。
- **原因**：① 插件不是就地读仓库，是按版本复制到 `~/.claude/plugins/cache/<市场>/<插件>/<版本>/`，同版本不会重新拉取；② 上一次会话的 MCP 服务器进程在重启后仍活着并占着 47820，新会话的服务器 EADDRINUSE 后退出，工具没注册上。
- **解法**：改服务器代码要 bump `plugin.json` 和 `marketplace.json` 的版本号 → `claude plugin update huru@huru-marketplace --scope user` → 重启会话。重启前用 `netstat -ano | findstr 47820` 看有没有孤儿进程，有就 `taskkill /PID <pid> /F`。服务器已加「端口被占用就代理到已有实例」的兜底，之后不会再因为孤儿进程丢工具。
- **怎么避免**：插件 README 写了完整流程；`claude plugin update` 成功时会提示 "Restart to apply changes"。
