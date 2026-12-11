# 外挂：知识库文档和出题指南

插件自带一份默认内容，装上后第一次启动会话时问用户怎么用：采用默认内容、自己写一份，或引用自己的文件夹。找不到外挂时技能降级，不报错。

按轮次执行、判定标准、报告、评测集结构和达芬奇排查都在插件里，不受外挂影响。

## 五个文档

| 键名 | 文档 | 公共文件夹里的默认文件 | 谁在用 |
| --- | --- | --- | --- |
| `configManual` | 配置手册 | `kb/config-manual.md` | `/huru:build` |
| `frameworkTemplate` | 框架模板 | `kb/framework-template.md` | `/huru:build`（新建机器人时） |
| `systemPrompt` | 系统提示词参考标准 | `kb/system-prompt.md` | `/huru:build`（涉及 USER Prompt、ACTION、白名单时） |
| `evalRules` | 评测与回归测试 SOP | `kb/eval-rules.md` | `/huru:eval`（覆盖与判定口径的补充） |
| `evalSetGuide` | 出题指南 | `eval-set/eval-set.md` | `/huru:eval` 阶段一 |

## 查路径

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/addons.mjs" show
```

返回 `{ configured, config_file, dir, docs: { <键名>: { label, path, exists, source } } }`。`exists: false` 按没有这个文档处理。

`configured: false` 说明还没设置过：先问用户三件事（知识库用默认内容 / 引用自己的文件夹 / 自己建空文件夹；公共文件夹放系统公共目录还是用户主目录；出题指南用默认还是自己规定），再运行 `init`，用法见脚本开头的注释。

## 找不到时怎么办

| 缺的文档 | 降级 |
| --- | --- |
| `configManual`、`frameworkTemplate`、`systemPrompt` | `build` 只做读取、写入、归档和字数 / 变量校验，不按任何规范改写或补全内容；需要按规范写时告诉用户先设置外挂 |
| `evalSetGuide` | `eval` 阶段一先问用户要出哪些用例（场景、轮数、每轮用户原话），只按 `dataset-schema.md` 的结构写骨架，不套用默认配额或口语规则 |
| `evalRules` | `eval` 按内置规则（`eval-run.md`、`judge-prompt.md`）执行 |
