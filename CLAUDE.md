# 项目指令

<!-- eyeye:begin -->
## 项目工作流（.agent/）

本项目的规格、记忆和会话放在 `.agent/`。

**每次开工**：先读 `.agent/memory/MEMORY.md`，再读 `.agent/sessions/` 里最新的一份，
然后读 `.agent/tasks.json`。汇报「上次做到哪、下一步是什么、有无阻塞」，
等我确认后再动手。

**动手前**：确认这件事在 `.agent/SPEC.md` 的验收标准里有对应条目。
没有就先补 SPEC，不要猜需求。需求不清楚就写进 SPEC 的「未决问题」并问我。

**过程中**：
- 新增依赖、改架构、换方案 → 追加到 `.agent/memory/decisions.md`
- 花超过 10 分钟才解决的坑 → 追加到 `.agent/memory/pitfalls.md`（把报错原文抄进去）
- 任务状态变化 → 更新 `.agent/tasks.json`

**收尾时**：写 `.agent/sessions/YYYY-MM-DD.md`，并更新 MEMORY.md 的「现在在哪」一节。

**命令**：`/eyeye init` 建工作区 · `start` 接续 · `end` 收尾
<!-- eyeye:end -->
