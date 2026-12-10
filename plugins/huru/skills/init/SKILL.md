---
name: init
description: 新建呼入机器人项目脚手架。
argument-hint: "[客户名]"
user-invocable: true
---

# 初始化客户项目

## 先问清楚三件事

1. **客户名**：用于目录名和文档标题。
2. **项目路径**：默认 `D:\POC\<客户名>`，用户另有指定就按用户的。
3. **机器人**：名称 + 页面链接，可多台，格式 `名称=链接`。链接里要有机器人 ID，归档脚本和评测都靠它对应。

三项齐了才动手。缺信息就问，不要猜。

## 执行

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/scaffold.mjs" \
  --root "D:\POC\<客户名>" \
  --name "<客户名>" \
  --bot "<名称>=<链接>"
```

多台机器人就重复 `--bot`。知识库不在默认位置时加 `--kb "<路径>"`。

脚本幂等：已存在的文件跳过，不覆盖已有配置和历史。确实要覆盖时加 `--force`，并先征得用户同意。

## 完成后

1. 读 `.claude/inbound-bot.json` 和 `.claude/sessions.local.json`，汇报客户、机器人和知识库路径。
2. 确认生成 `.agent/SPEC.md`、`tasks.json`、memory、worklogs、research，`01`～`05` 材料目录，根目录 `台账.md` 和 `99-归档/`。
3. 确认 `05-Huru配置/`、`02-整合后材料/已定稿/场景配置/` 已创建，`.gitignore` 已包含 `.huru/`。
4. 提醒下一步：客户材料放进 `01-原始材料/`，然后跑 `/huru:kb` 查可复用经验；配置机器人前先打开机器人页面，确认 Huru 的 Chrome 扩展已连上。
5. 不修改 `01`～`05` 的内容，不替用户填写 SPEC 验收标准。
