# 调研发现

> 逆向 / 调研型项目把结论放这里。证据（截图、抓包、反编译片段、日志）
> 放同目录的 `assets/`，文件名带日期。

## 目标

- 对象：网易云商呼入机器人配置页 `https://b.163.com/deepvox/agentbot?id=10303`（页面标题「呼入机器人-AgentBot」）
- 版本 / 环境：2026-12-05，Chrome 桌面版，已登录账号下的机器人「家乐园_V01」、场景「门店信息查询」
- 调研目的：判断「展开按钮 + 弹窗编辑 + 实时同步」是否可行，确定读写页面字段的机制

## 结论

| # | 结论 | 置信度 | 证据 |
|---|------|--------|------|
| 1 | 页面是 React 18 + Ant Design v5 单页应用。左侧菜单「流程 / 语音 / 集成 / 训练」，右侧「场景管理」列表含多个场景，切换场景会换一套字段内容 | 高 | 实测 DOM |
| 2 | 「处理流程」是页面自己封装的富文本编辑器（Quill 内核，无工具栏，纯文本粘贴）。容器 `#promptConfig_processFlow`，编辑区 `.ql-editor`（`contenteditable`）。高度 74px ~ 228px，超出后内部滚动。上限 4000 | 高 | `assets/2026-12-05-page-source/field-component-process-flow.txt` |
| 3 | 「场景知识」是原生 `<textarea>`（antd `Input.TextArea`），`#promptConfig_knowledge`，`resize: none`，高度固定 228px。上限 20000。位置在「高级配置 → 场景基线」页签，默认折叠 | 高 | 实测 DOM |
| 4 | 字段值是纯文本字符串，换行是 `\n`。富文本编辑器只在挂载时读一次值，之后不跟随外部值变化，只在编辑器内容变化时向外推 | 高 | 同 2 |
| 5 | 变量在值里的形式是 `\uFEFF${id}\uFEFF`（两侧的 U+FEFF 是编辑器给行内嵌入加的保护字符），页面上显示为 `<span class="varItem" data-id="13778" title="门店名称">…{{门店名称}}…</span>` | 高 | `assets/2026-12-05-page-source/parse-serialize.txt`、`rich-editor-class.txt` |
| 6 | 字数计数 = `值.replace(/\$\{-?\d+\}/g, "X").length`：每个变量按 1 个字计，变量两侧的 U+FEFF 各计 1 个字。例：2847 字符、6 个变量的内容，页面显示 2805 | 高 | `assets/2026-12-05-page-source/count-encode-catalog.txt` |
| 7 | **写入的可靠方式**：找到字段的表单 `onChange` 并调用 `onChange({ target: { value: 新字符串 } })`。页面自己负责重建编辑器、更新计数、把变量标记还原成标签。实测内容、计数、变量标签三项都正确。2026-12-05 用真实扩展在真实页面上复核：编辑 → 同步 → 还原后，计数和内容与原来逐字一致 | 高 | `assets/2026-12-05-write-path-tests/test-quill2.js` 的 `fiberWrite` 一段；`assets/2026-12-05-e2e-real-extension/` |
| 8 | 「场景知识」也可以用原生 setter + `input` 事件写入，实测计数同步、还原一致 | 高 | `test-quill.js` 的 `T_*` 一段 |
| 9 | 超限行为：富文本编辑器超限时**静默回滚**到上一次的值；文本域是原生 `maxLength` 截断。弹窗必须自己拦，否则会出现「弹窗里是 A、页面里是 B」 | 高 | 同 2 |
| 10 | 所有页签的面板同时存在于 DOM（隐藏的面板高度为 0）。定位字段时要判断可见性，否则会在隐藏面板里也挂上按钮 | 高 | 实测 DOM |
| 11 | 其他同类长文本字段的控件 id（白名单备用）：`entryIntentDesc`、`completionGoalDesc`、`completionConfig_criteria_N`、`promptConfig_roleExtension`、`promptConfig_boundaryConditions`、`promptConfig_systemPrompt`、`promptConfig_operatorExamples`、`promptConfig_operatorAntiExamples` 等 | 高 | 实测 DOM |
| 12 | 变量目录接口：`POST /api/deepvox/console/v3/agent/variable/query`，body `{ usageType, variableIds }`，返回 `{ list: [{ id, name, code }], invalidVariableIds }` | 中 | 只读了源码，未实际调用 |
| 13 | 找 `onChange` 要读 React 挂在 DOM 元素上的 `__reactFiber$*` 属性。内容脚本默认在隔离世界，读不到页面脚本挂的属性，所以这一步要放在 `world: "MAIN"` 的脚本里。**同一个脚本文件不能同时列在两个世界的清单里**——Chrome 对同一文件只注入一次，MAIN 世界会拿不到 | 高 | 真实扩展实测；`memory/pitfalls.md` |
| 14 | 变量标记两侧的保护字符并不固定：实测 2847 字符、6 个变量的值里只有 9 个保护字符（3 个变量两侧都有，3 个只有一侧）。写回时要沿用原布局，否则字数会凭空变多 | 高 | 真实页面实测；`tests/value-codec.test.js` |

## 页面结构速查

「处理流程」表单项（简化）：

```html
<div class="ant-form-item">
  <div class="ant-col ant-form-item-label"><label class="ant-form-item-required">处理流程</label></div>
  <div class="ant-col ant-form-item-control">
    <div class="ant-form-item-control-input-content">
      <div class="relative w-full">
        <div class="rounded border border-solid border-gray-300 bg-white">
          <div id="promptConfig_processFlow" class="m-custom-rich-editor ql-container ql-snow">
            <div class="ql-editor" contenteditable="true" style="min-height:74px;max-height:228px;...">
              <p>…</p>
            </div>
          </div>
        </div>
        <div class="text-right text-xs text-gray-400">2805/4000</div>
      </div>
    </div>
  </div>
</div>
```

变量标签：

```html
<span class="varItem" data-id="13778" contenteditable="false" title="门店名称" style="color: var(--active-color);">
  <span contenteditable="false">{{门店名称}}</span>
</span>
```

「场景知识」表单项：`label` 文本为「场景知识」，控件是 `<textarea id="promptConfig_knowledge" class="ant-input">`，外层 `.ant-input-affix-wrapper.ant-input-textarea-show-count`，计数 `18548/20000` 由 antd 显示。

## 已排除

（验证过但不成立的假设。写下来，避免重复踩。）

- **直接改富文本编辑器的 DOM 来同步**：局部增删节点能同步，但整段替换（`innerHTML =` / `replaceChildren`）不保证同步，还会把变量两侧的保护字符数量搞乱（实测变成 4 个 U+FEFF，页面计数从 2805 变成 2817）。
- **把 fiber 上的 `memoizedProps.value` 当页面真值**：实测读到过旧值。判断写入是否生效用「页面计数 + 编辑器 DOM 文本」互相校验。
- **通过全局 `Quill` / `Quill.find()` 拿编辑器实例**：页面没有暴露全局 `Quill`，元素上也没有 `__quill`。

## 待验证

- [ ] `world: "MAIN"` 的内容脚本能否读到 fiber（机制上应该可以）。
- [ ] 页面「保存」后字段值是否原样落库（由使用者在 AC-3 验证）。
- [ ] 变量目录接口的实际返回（需要「插入新变量」时再验）。
- [ ] 切换场景后字段的 fiber 结构是否一致（不同场景用的是同一个组件）。

## 证据位置

- `assets/2026-12-05-page-source/`：从 `res.qiyukf.net/web-deepvox/js/` 抓取的页面脚本片段（已按模块截取并简单换行，未做修改）
  - `rich-editor-class.txt`：富文本编辑器类与变量 / 分支标签的定义
  - `field-component-process-flow.txt`：「处理流程」字段组件（挂载、去重、超限回滚、计数）
  - `count-encode-catalog.txt`：计数公式、变量 id 提取、变量目录接口的调用参数
  - `parse-serialize.txt`：值字符串与编辑器内容的互转
- `assets/2026-12-05-write-path-tests/`：在真实页面上跑过的写入 / 还原测试脚本（通过 CDP 执行，只读 + 可还原，未点保存）
