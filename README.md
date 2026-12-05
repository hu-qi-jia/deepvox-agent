# 呼入机器人助手

给网易云商呼入机器人配置页的「处理流程」「场景知识」两个长文本字段加一个「展开」按钮：点开后在大弹窗里查看和编辑全部内容，编辑实时同步回页面。v2 计划加「一键结构化」（用自己配置的云端模型把内容整理成固定格式）。

## 当前状态

骨架阶段（2026-12-05）：只有 manifest、目录和占位文件，页面上还不会出现任何按钮。任务队列见 [`.agent/tasks.json`](.agent/tasks.json)。

## 加载

1. Chrome 打开 `chrome://extensions`，右上角开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选本项目根目录（含 `manifest.json` 的那一层）。
3. 打开 `https://b.163.com/deepvox/agentbot?id=<机器人id>`。

改完代码后，回到扩展页点本扩展的「重新加载」。

## 目录

```
manifest.json              扩展清单（MV3）
src/
  content/index.js         隔离世界：展开按钮、弹窗、配置读取
  content/page-bridge.js   MAIN 世界：读写页面字段状态
  lib/value-codec.js       纯函数：变量标记 ↔ {{变量名}}、字数计数
  lib/config.js            配置默认值与 chrome.storage 读写
  popup/                   配置页（点插件图标打开）
  background.js            后台服务线程（v2 的模型请求用）
tests/                     node 单元测试
.agent/                    需求、调研、决策、任务、会话记录
```

## 开发约定

- **无构建**：`src/` 下的文件就是扩展实际加载的文件，不经过打包。
- **纯函数**放 `src/lib/`，不碰 DOM 和 `chrome.*`，内容脚本与 node 测试共用；`npm test` 运行测试。
- **两个世界**：页面状态的读写要读 React 挂在 DOM 元素上的属性，隔离世界读不到，所以放在 `world: "MAIN"` 的内容脚本里；UI、存储、模型请求放在隔离世界。两者用自定义事件通信。
- **验证分工**：页面上的行为由使用者在真实页面上按 [`.agent/SPEC.md`](.agent/SPEC.md) 的验收标准验收；开发侧只跑不写入页面的单元测试。

## 文档

| 想知道 | 去读 |
|--------|------|
| 需求、范围、验收标准 | `.agent/SPEC.md` |
| 目标页面的结构与读写机制 | `.agent/research/FINDINGS.md` |
| 为什么这么定 | `.agent/memory/decisions.md` |
| 踩过的坑 | `.agent/memory/pitfalls.md` |
| 任务队列 | `.agent/tasks.json` |
| 上次做到哪 | `.agent/sessions/` 里最新的一个 |
