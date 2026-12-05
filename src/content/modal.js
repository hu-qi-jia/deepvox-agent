// 全屏编辑弹窗（隔离世界）。视觉上是 iOS 风格：毛玻璃导航栏、分组卡片、胶囊按钮、警告框。
//
// 设计要点：
// - 整个弹窗挂在一个 body 下的 Shadow DOM 宿主里：样式与页面隔离，页面的 React 重渲染碰不到它；
//   关闭时把宿主整个移除，页面上不留任何痕迹。
// - 打开时向页面桥接读字段值，转成显示文本（变量显示成 {{名称}}）放进文本域。
// - 编辑由同步控制器（src/lib/sync-controller.js）负责：防抖、输入法、超限、失败重试都在那里。
// - 关闭前先强制同步一次；还有未同步的改动（超限或失败）时弹出警告框要用户确认。
// - 键盘：Esc 请求关闭；Tab 在弹窗内的可聚焦元素之间循环，焦点不会跑到页面后面去。
// - 滚轮 / 触摸滑动：不在文本域上的滚动事件一律拦掉，避免滚动页面背后的内容。
// - 点遮罩不关闭（防误触丢内容）。
//
// 配色跟随系统的浅色 / 深色外观（prefers-color-scheme）。

(function (root) {
  'use strict';

  const HOST_ID = 'prompt-kit-modal-host';
  // 一键结构化只针对「处理流程」：其他字段（场景知识等）不显示这个按钮，也不需要模型规则。
  const STRUCTURE_FIELD_ID = 'promptConfig_processFlow';
  // 宿主本身不占布局：零尺寸、固定定位，弹窗内容全部由内部的遮罩层铺满视口。
  const HOST_STYLE = 'position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483647;';
  // 弹窗打开期间，这些事件不往页面传：免得页面自己的快捷键、输入框联想被弹窗里的按键触发。
  // - 键盘事件在 window 捕获阶段就拦掉（页面在 document 上的捕获监听也会先收到）
  // - 输入类事件在遮罩层冒泡阶段拦掉（文本域自己的监听要先跑）
  const KEY_EVENTS = ['keydown', 'keyup', 'keypress'];
  const INPUT_EVENTS = ['beforeinput', 'input', 'compositionstart', 'compositionend'];

  const CSS = `
    :host { all: initial; }
    .pk-backdrop {
      --pk-primary: #1A1A1A; --pk-primary-hover: #333333; --pk-primary-text: #FFFFFF;
      --pk-focus: #2F6FED; --pk-focus-tint: rgba(47, 111, 237, .16);
      --pk-select: rgba(0, 0, 0, .12);
      --pk-green: #2E7D32; --pk-green-tint: rgba(46, 125, 50, .10);
      --pk-red: #C62828; --pk-red-tint: rgba(198, 40, 40, .09);
      --pk-amber: #8A6A1F; --pk-amber-tint: rgba(138, 106, 31, .10);
      --pk-text: #1A1A1A; --pk-text-2: #6B6B6B; --pk-text-3: #9A9A9A;
      --pk-surface: #FFFFFF; --pk-panel: #FFFFFF; --pk-raised: #F5F5F5;
      --pk-border: rgba(0, 0, 0, .10); --pk-border-2: rgba(0, 0, 0, .18);
      --pk-hover: rgba(0, 0, 0, .05); --pk-active: rgba(0, 0, 0, .09);
      --pk-font: -apple-system, "SF Pro Text", "PingFang SC", "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif;
      --pk-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
      position: fixed; inset: 0; z-index: 2147483647;
      display: flex; align-items: center; justify-content: center;
      padding: 24px; box-sizing: border-box;
      background: rgba(0, 0, 0, .4);
      font: 13px/1.5 var(--pk-font);
      color: var(--pk-text);
      -webkit-font-smoothing: antialiased;
    }
    @media (prefers-color-scheme: dark) {
      .pk-backdrop {
        --pk-primary: #EDEDED; --pk-primary-hover: #FFFFFF; --pk-primary-text: #1A1A1A;
        --pk-focus: #6EA0FF; --pk-focus-tint: rgba(110, 160, 255, .2);
        --pk-select: rgba(255, 255, 255, .18);
        --pk-green: #66BB6A; --pk-green-tint: rgba(102, 187, 106, .14);
        --pk-red: #EF6B62; --pk-red-tint: rgba(239, 107, 98, .14);
        --pk-amber: #D6A94E; --pk-amber-tint: rgba(214, 169, 78, .14);
        --pk-text: #EDEDED; --pk-text-2: #A0A0A0; --pk-text-3: #6E6E6E;
        --pk-surface: #1E1E1E; --pk-panel: #1A1A1A; --pk-raised: #2A2A2A;
        --pk-border: rgba(255, 255, 255, .10); --pk-border-2: rgba(255, 255, 255, .18);
        --pk-hover: rgba(255, 255, 255, .06); --pk-active: rgba(255, 255, 255, .10);
      }
      .pk-backdrop { background: rgba(0, 0, 0, .6); }
    }
    .pk-sheet {
      position: relative;
      display: flex; flex-direction: column;
      width: min(1080px, 100%); height: min(820px, 100%);
      background: var(--pk-surface);
      border-radius: 10px;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, .08), 0 18px 50px rgba(0, 0, 0, .26);
      overflow: hidden;
      animation: pk-sheet-in 200ms cubic-bezier(.2, .7, .2, 1);
    }
    @media (prefers-color-scheme: dark) {
      .pk-sheet { box-shadow: 0 0 0 1px rgba(255, 255, 255, .08), 0 18px 50px rgba(0, 0, 0, .5); }
    }
    @keyframes pk-sheet-in {
      from { opacity: 0; transform: translateY(8px) scale(.995); }
      to { opacity: 1; transform: none; }
    }
    @keyframes pk-fade-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes pk-alert-in {
      from { opacity: 0; transform: scale(1.03); }
      to { opacity: 1; transform: none; }
    }
    @keyframes pk-pulse { 50% { opacity: .3; } }
    @media (prefers-reduced-motion: reduce) {
      .pk-sheet, .pk-confirm, .pk-alert, .pk-picker, .pk-picker-box { animation: none; }
      .pk-status.pk-pending::before { animation: none; }
    }

    /* 顶栏：左边标题和字数，右边状态和关闭 */
    .pk-header {
      flex: none; display: flex; align-items: center; gap: 10px;
      min-height: 44px; padding: 6px 8px 6px 16px; box-sizing: border-box;
      background: var(--pk-surface);
    }
    .pk-title-group { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; }
    .pk-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 20px; letter-spacing: .1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pk-count { display: inline-flex; align-items: center; height: 22px; padding: 0 7px; border-radius: 4px; background: var(--pk-raised); font: 600 13px/1 var(--pk-mono); color: var(--pk-text); font-variant-numeric: tabular-nums; white-space: nowrap; }
    .pk-count.pk-over { color: var(--pk-red); }
    .pk-nav-status { flex: none; display: flex; }
    .pk-status {
      display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; box-sizing: border-box;
      max-width: 260px; border-radius: 5px;
      font-size: 11px; font-weight: 500; color: var(--pk-green); background: var(--pk-green-tint);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .pk-status::before { content: ""; flex: none; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
    .pk-status.pk-pending { color: var(--pk-focus); background: var(--pk-focus-tint); }
    .pk-status.pk-pending::before { animation: pk-pulse 1s ease-in-out infinite; }
    .pk-status.pk-bad { color: var(--pk-red); background: var(--pk-red-tint); }
    .pk-nav-btn {
      flex: none; width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center;
      border: none; border-radius: 6px; background: transparent; color: var(--pk-text-2); cursor: pointer;
    }
    .pk-nav-btn svg { width: 14px; height: 14px; }
    .pk-nav-btn:hover { background: var(--pk-hover); color: var(--pk-text); }
    .pk-nav-btn:active { background: var(--pk-active); }
    .pk-nav-btn:focus-visible { outline: 2px solid var(--pk-focus); outline-offset: 1px; }

    /* 内容：一张描边的编辑面板 */
    .pk-body { flex: 1; min-height: 0; display: flex; padding: 4px 10px 10px; box-sizing: border-box; }
    .pk-card {
      flex: 1; min-width: 0; display: flex;
      background: var(--pk-panel); border: 1px solid var(--pk-border); border-radius: 8px;
      overflow: hidden;
    }
    .pk-editor, .pk-pane {
      flex: 1; width: 100%; height: 100%; box-sizing: border-box;
      border: none; outline: none; resize: none; margin: 0; padding: 12px 14px;
      background: transparent; color: var(--pk-text);
      font: 13px/1.75 var(--pk-font);
      white-space: pre-wrap; overflow: auto; overscroll-behavior: contain; tab-size: 4;
    }
    .pk-editor[readonly], .pk-pane[readonly] { color: var(--pk-text-2); }
    .pk-editor[hidden], .pk-pane[hidden] { display: none; }
    .pk-editor.pk-over { box-shadow: inset 0 0 0 1px var(--pk-red); }
    .pk-editor::selection, .pk-pane::selection { background: var(--pk-select); }
    .pk-editor::-webkit-scrollbar, .pk-pane::-webkit-scrollbar, .pk-report::-webkit-scrollbar, .pk-picker-list::-webkit-scrollbar {
      width: 10px; height: 10px;
    }
    .pk-editor::-webkit-scrollbar-thumb, .pk-pane::-webkit-scrollbar-thumb, .pk-report::-webkit-scrollbar-thumb, .pk-picker-list::-webkit-scrollbar-thumb {
      background: var(--pk-border-2); border: 3px solid transparent; border-radius: 5px; background-clip: padding-box;
    }
    .pk-editor::-webkit-scrollbar-track, .pk-pane::-webkit-scrollbar-track, .pk-report::-webkit-scrollbar-track, .pk-picker-list::-webkit-scrollbar-track {
      background: transparent;
    }
    .pk-error {
      flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 12px; padding: 24px; text-align: center; color: var(--pk-text-2);
    }
    .pk-error[hidden] { display: none; }
    .pk-error-text { margin: 0; font-size: 13px; }
    .pk-btn {
      height: 28px; padding: 0 12px; border: 1px solid var(--pk-border); border-radius: 6px;
      background: var(--pk-panel); color: var(--pk-text); font: 500 13px/1 var(--pk-font); cursor: pointer;
    }
    .pk-btn:hover { background: var(--pk-raised); }
    .pk-btn:active { background: var(--pk-active); }
    .pk-btn:focus-visible { outline: 2px solid var(--pk-focus); outline-offset: 2px; }
    .pk-btn:disabled { opacity: .45; cursor: default; }
    .pk-btn:disabled:hover { background: var(--pk-panel); }
    .pk-btn.pk-primary { height: 30px; padding: 0 16px; background: var(--pk-primary); border-color: var(--pk-primary); color: var(--pk-primary-text); font-size: 14px; }
    .pk-btn.pk-primary:hover { background: var(--pk-primary-hover); border-color: var(--pk-primary-hover); }

    /* 结构化失败的提示 */
    .pk-notice {
      flex: none; margin: 0 10px 8px; padding: 8px 10px; border-radius: 6px;
      font-size: 12px; line-height: 17px; color: var(--pk-red); background: var(--pk-red-tint);
    }
    .pk-notice[hidden] { display: none; }
    .pk-footer[hidden], .pk-card[hidden], .pk-compare[hidden] { display: none; }

    /* 结构化对比：左原文右新文，下面是检查结果和两个按钮 */
    .pk-compare { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
    .pk-cols { flex: 1; min-height: 0; display: flex; gap: 8px; }
    .pk-col {
      flex: 1; min-width: 0; display: flex; flex-direction: column;
      background: var(--pk-panel); border: 1px solid var(--pk-border); border-radius: 8px;
      overflow: hidden;
    }
    .pk-col-title {
      flex: none; padding: 7px 12px; font-size: 11px; line-height: 15px; letter-spacing: .3px;
      color: var(--pk-text-3); border-bottom: 1px solid var(--pk-border);
    }
    .pk-report { flex: none; max-height: 140px; overflow: auto; display: flex; flex-direction: column; gap: 2px; padding: 2px; }
    .pk-report:empty { display: none; }
    .pk-report-item { padding: 5px 8px; border-radius: 4px; font-size: 12px; line-height: 17px; }
    .pk-report-item.pk-bad { color: var(--pk-red); background: var(--pk-red-tint); }
    .pk-report-item.pk-warn { color: var(--pk-amber); background: var(--pk-amber-tint); }
    .pk-report-item.pk-ok { color: var(--pk-green); background: var(--pk-green-tint); }
    .pk-compare-actions { flex: none; display: flex; justify-content: flex-end; gap: 8px; }

    .pk-warn {
      flex: none; margin: 0 10px 8px; padding: 8px 10px; border-radius: 6px;
      font-size: 12px; line-height: 17px; color: var(--pk-amber); background: var(--pk-amber-tint);
    }
    .pk-warn[hidden] { display: none; }
    .pk-footer {
      flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 8px 12px; background: var(--pk-surface);
    }
    .pk-footer-actions { display: flex; gap: 8px; }
    .pk-hint { font-size: 11px; color: var(--pk-text-3); }

    /* 确认框 */
    .pk-confirm {
      position: absolute; inset: 0; z-index: 2;
      display: flex; align-items: center; justify-content: center;
      background: rgba(0, 0, 0, .32);
      animation: pk-fade-in 120ms ease-out;
    }
    .pk-confirm[hidden] { display: none; }
    .pk-alert {
      width: min(320px, calc(100% - 48px)); border-radius: 10px; overflow: hidden; text-align: left;
      background: var(--pk-panel); border: 1px solid var(--pk-border);
      box-shadow: 0 16px 40px rgba(0, 0, 0, .22);
      animation: pk-alert-in 160ms cubic-bezier(.2, .7, .2, 1);
    }
    .pk-alert-title { margin: 0; padding: 16px 16px 4px; font-size: 14px; font-weight: 600; line-height: 20px; }
    .pk-alert-message { margin: 0; padding: 0 16px 14px; font-size: 12px; line-height: 17px; color: var(--pk-text-2); }
    .pk-alert-actions { display: flex; justify-content: flex-end; gap: 8px; padding: 0 16px 14px; }
    .pk-alert-btn {
      height: 30px; padding: 0 12px; border: 1px solid var(--pk-border); border-radius: 6px;
      background: var(--pk-panel); color: var(--pk-text); font: 500 13px/1 var(--pk-font); cursor: pointer;
    }
    .pk-alert-btn:hover { background: var(--pk-raised); }
    .pk-alert-btn:active { background: var(--pk-active); }
    .pk-alert-btn:focus-visible { outline: 2px solid var(--pk-focus); outline-offset: 2px; }
    .pk-alert-btn-destructive { background: var(--pk-red); border-color: var(--pk-red); color: #fff; }
    .pk-alert-btn-destructive:hover { filter: brightness(.95); background: var(--pk-red); }

    /* 变量选择器：叠在弹窗上的列表，带搜索 */
    .pk-picker {
      position: absolute; inset: 0; z-index: 3;
      display: flex; align-items: center; justify-content: center;
      background: rgba(0, 0, 0, .32);
      animation: pk-fade-in 120ms ease-out;
    }
    .pk-picker[hidden] { display: none; }
    .pk-picker-box {
      width: min(420px, calc(100% - 48px)); max-height: min(520px, calc(100% - 48px));
      display: flex; flex-direction: column;
      border-radius: 10px; overflow: hidden;
      background: var(--pk-panel); border: 1px solid var(--pk-border);
      box-shadow: 0 16px 40px rgba(0, 0, 0, .22);
      animation: pk-alert-in 160ms cubic-bezier(.2, .7, .2, 1);
    }
    .pk-picker-title { margin: 0; padding: 14px 16px 2px; font-size: 14px; font-weight: 600; line-height: 20px; }
    .pk-picker-note { margin: 0; padding: 4px 16px 0; font-size: 12px; line-height: 17px; color: var(--pk-amber); }
    .pk-picker-note[hidden] { display: none; }
    .pk-picker-search {
      flex: none; margin: 10px 12px 6px; height: 30px; padding: 0 10px; box-sizing: border-box;
      border: 1px solid var(--pk-border); border-radius: 6px; outline: none; -webkit-appearance: none; appearance: none;
      background: var(--pk-surface); color: var(--pk-text); font: 13px/1 var(--pk-font);
    }
    .pk-picker-search::placeholder { color: var(--pk-text-3); }
    .pk-picker-search:focus-visible { border-color: var(--pk-focus); box-shadow: 0 0 0 2px var(--pk-focus-tint); }
    .pk-picker-list { flex: 1; min-height: 0; overflow: auto; padding: 0 6px 6px; }
    .pk-picker-item {
      width: 100%; display: flex; align-items: center; gap: 10px;
      padding: 7px 8px; border: none; border-radius: 6px; background: transparent;
      color: var(--pk-text); font: 13px/1.35 var(--pk-font); text-align: left; cursor: pointer;
    }
    .pk-picker-item:hover { background: var(--pk-hover); }
    .pk-picker-item:active { background: var(--pk-active); }
    .pk-picker-item:focus-visible { outline: 2px solid var(--pk-focus); outline-offset: -2px; }
    .pk-picker-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
    .pk-picker-name { font-weight: 500; }
    .pk-picker-desc { font-size: 11.5px; line-height: 16px; color: var(--pk-text-2); }
    .pk-picker-token { flex: none; font: 11px/1 var(--pk-mono); color: var(--pk-text-2); white-space: nowrap; }
    .pk-picker-empty { padding: 16px 12px; text-align: center; font-size: 12px; color: var(--pk-text-3); }
    .pk-picker-close {
      flex: none; height: 30px; margin: 0 12px 12px; border-radius: 6px;
      background: var(--pk-raised); border: 1px solid var(--pk-border); color: var(--pk-text); font-size: 13px;
    }
    .pk-picker-close:hover { background: var(--pk-hover); }
  `;

  /**
   * @param doc 页面文档
   * @param options { fieldIo, onClose?, createController?, sendMessage?, loadVariables?, getUseModel? }
   *   createController：测试时注入带手动时钟的同步控制器
   *   sendMessage：测试时注入的 chrome.runtime.sendMessage
   *   loadVariables：测试时注入的变量清单读取（默认请求页面接口）
   *   getUseModel：返回是否用模型做结构化（默认 false，走本地排版）
   */
  function createModal(doc, options) {
    const fieldIo = options.fieldIo;
    const createController =
      options.createController || ((controllerOptions) => PromptSyncController.createSyncController(controllerOptions));
    const sendMessage =
      options.sendMessage || ((message) => chrome.runtime.sendMessage(message));
    const loadVariables =
      options.loadVariables || (() => PromptVariableCatalogClient.createVariableCatalog(doc).list());
    const getUseModel =
      typeof options.getUseModel === 'function' ? options.getUseModel : () => false;
    let session = null;

    /** 指针是否落在某个自己能滚的容器里（文本域、检查结果、变量列表）。 */
    function insideScrollable(ui, target) {
      for (const node of [ui.editor, ui.before, ui.after, ui.report, ui.pickerList]) {
        if (node && typeof node.contains === 'function' && target && node.contains(target)) return true;
      }
      return false;
    }

    /** 向上找带某个类名的祖先（假 DOM 的 closest 只认类选择器）。 */
    function closestByClass(target, className) {
      return target && typeof target.closest === 'function' ? target.closest(`.${className}`) : null;
    }

    function isOpen() {
      return session !== null;
    }

    function el(tagName, className, text) {
      const node = doc.createElement(tagName);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function button(className, text) {
      const node = el('button', className, text);
      node.type = 'button';
      return node;
    }

    /** 关闭用的 × 图标。 */
    function closeIcon() {
      const NS = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(NS, 'svg');
      for (const [name, value] of Object.entries({
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.6',
        'stroke-linecap': 'round',
        'aria-hidden': 'true',
      })) {
        svg.setAttribute(name, value);
      }
      const path = doc.createElementNS(NS, 'path');
      path.setAttribute('d', 'M4.5 4.5l7 7M11.5 4.5l-7 7');
      svg.appendChild(path);
      return svg;
    }

    function build(id) {
      const host = doc.createElement('div');
      host.id = HOST_ID;
      host.style.cssText = HOST_STYLE;
      host.setAttribute('data-prompt-kit-field', id);
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.appendChild(el('style', '', CSS));

      const backdrop = el('div', 'pk-backdrop');
      const sheet = el('div', 'pk-sheet');
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-labelledby', 'pk-title');

      // 导航栏
      const header = el('header', 'pk-header');
      const closeButton = button('pk-nav-btn pk-close');
      closeButton.setAttribute('aria-label', '关闭');
      closeButton.setAttribute('title', '关闭');
      closeButton.appendChild(closeIcon());
      const titleGroup = el('div', 'pk-title-group');
      const title = el('h2', 'pk-title', PromptFields.fieldLabel(id));
      title.id = 'pk-title';
      const count = el('span', 'pk-count');
      titleGroup.appendChild(title);
      titleGroup.appendChild(count);
      const navStatus = el('div', 'pk-nav-status');
      const status = el('span', 'pk-status');
      status.setAttribute('role', 'status');
      navStatus.appendChild(status);
      header.appendChild(titleGroup);
      header.appendChild(navStatus);
      header.appendChild(closeButton);

      // 内容卡片
      const body = el('div', 'pk-body');
      const card = el('div', 'pk-card');
      const editor = el('textarea', 'pk-editor');
      editor.readOnly = true;
      editor.spellcheck = false;
      editor.setAttribute('aria-label', '字段内容');
      editor.value = '加载中…';
      const errorBox = el('div', 'pk-error');
      errorBox.hidden = true;
      const errorText = el('p', 'pk-error-text');
      const retryButton = button('pk-btn pk-retry', '重试');
      errorBox.appendChild(errorText);
      errorBox.appendChild(retryButton);
      card.appendChild(editor);
      card.appendChild(errorBox);
      body.appendChild(card);

      // 结构化对比：原文只读，新文可以直接改
      const compare = el('div', 'pk-compare');
      compare.hidden = true;
      const cols = el('div', 'pk-cols');
      const colBefore = el('div', 'pk-col pk-col-before');
      colBefore.appendChild(el('div', 'pk-col-title', '原文'));
      const before = el('textarea', 'pk-pane pk-before');
      before.readOnly = true;
      before.spellcheck = false;
      before.setAttribute('aria-label', '原文');
      colBefore.appendChild(before);
      const colAfter = el('div', 'pk-col pk-col-after');
      colAfter.appendChild(el('div', 'pk-col-title', '新文（可以直接改）'));
      const after = el('textarea', 'pk-pane pk-after');
      after.readOnly = false;
      after.spellcheck = false;
      after.setAttribute('aria-label', '新文');
      colAfter.appendChild(after);
      cols.appendChild(colBefore);
      cols.appendChild(colAfter);
      const report = el('div', 'pk-report');
      report.setAttribute('role', 'status');
      const compareActions = el('div', 'pk-compare-actions');
      const cancelButton = button('pk-btn pk-cancel', '取消');
      const applyButton = button('pk-btn pk-primary pk-apply', '确认写入');
      compareActions.appendChild(cancelButton);
      compareActions.appendChild(applyButton);
      compare.appendChild(cols);
      compare.appendChild(report);
      compare.appendChild(compareActions);
      body.appendChild(compare);

      const notice = el('p', 'pk-notice');
      notice.hidden = true;

      const warn = el('p', 'pk-warn');
      warn.hidden = true;

      const footer = el('footer', 'pk-footer');
      footer.appendChild(el('span', 'pk-hint', 'Esc 关闭'));
      const footerActions = el('div', 'pk-footer-actions');
      const variableButton = button('pk-btn pk-variable', '插入变量');
      const structureButton = button('pk-btn pk-structure', '一键结构化');
      footerActions.appendChild(variableButton);
      footerActions.appendChild(structureButton);
      footer.appendChild(footerActions);

      // 警告框
      const confirm = el('div', 'pk-confirm');
      confirm.hidden = true;
      confirm.setAttribute('role', 'alertdialog');
      confirm.setAttribute('aria-modal', 'true');
      confirm.setAttribute('aria-labelledby', 'pk-alert-title');
      confirm.setAttribute('aria-describedby', 'pk-alert-message');
      const alertBox = el('div', 'pk-alert');
      const alertTitle = el('h3', 'pk-alert-title', '放弃未同步的改动？');
      alertTitle.id = 'pk-alert-title';
      const confirmText = el('p', 'pk-alert-message');
      confirmText.id = 'pk-alert-message';
      const alertActions = el('div', 'pk-alert-actions');
      const stayButton = button('pk-alert-btn pk-stay', '继续编辑');
      const discardButton = button('pk-alert-btn pk-alert-btn-destructive pk-discard', '放弃改动并关闭');
      alertActions.appendChild(stayButton);
      alertActions.appendChild(discardButton);
      alertBox.appendChild(alertTitle);
      alertBox.appendChild(confirmText);
      alertBox.appendChild(alertActions);
      confirm.appendChild(alertBox);

      // 变量选择器
      const picker = el('div', 'pk-picker');
      picker.hidden = true;
      picker.setAttribute('role', 'dialog');
      picker.setAttribute('aria-modal', 'true');
      picker.setAttribute('aria-label', '插入变量');
      const pickerBox = el('div', 'pk-picker-box');
      const pickerTitle = el('h3', 'pk-picker-title', '插入变量');
      const pickerNote = el('p', 'pk-picker-note');
      pickerNote.hidden = true;
      const pickerSearch = el('input', 'pk-picker-search');
      pickerSearch.type = 'search';
      pickerSearch.placeholder = '搜索变量名或说明';
      pickerSearch.autocomplete = 'off';
      pickerSearch.spellcheck = false;
      pickerSearch.setAttribute('aria-label', '搜索变量');
      const pickerList = el('div', 'pk-picker-list');
      const pickerClose = button('pk-alert-btn pk-picker-close', '取消');
      pickerBox.appendChild(pickerTitle);
      pickerBox.appendChild(pickerNote);
      pickerBox.appendChild(pickerSearch);
      pickerBox.appendChild(pickerList);
      pickerBox.appendChild(pickerClose);
      picker.appendChild(pickerBox);

      sheet.appendChild(header);
      sheet.appendChild(body);
      sheet.appendChild(notice);
      sheet.appendChild(warn);
      sheet.appendChild(footer);
      sheet.appendChild(confirm);
      sheet.appendChild(picker);
      backdrop.appendChild(sheet);
      shadow.appendChild(backdrop);

      return {
        id,
        host,
        shadow,
        backdrop,
        sheet,
        closeButton,
        editor,
        card,
        errorBox,
        errorText,
        retryButton,
        notice,
        warn,
        footer,
        variableButton,
        structureButton,
        picker,
        pickerNote,
        pickerSearch,
        pickerList,
        pickerClose,
        compare,
        before,
        after,
        report,
        cancelButton,
        applyButton,
        confirm,
        confirmText,
        stayButton,
        discardButton,
        count,
        status,
        controller: null,
        stopEditing: null,
        mode: 'edit',
        vars: [],
        kind: '',
        catalogError: null,
        originalValue: '',
        max: null,
        closing: false,
        cleanup: null,
      };
    }

    function stopEditing(ui) {
      if (!ui.stopEditing) return;
      ui.stopEditing();
      ui.stopEditing = null;
      ui.controller = null;
    }

    // ---- 插入变量 ----

    function renderPicker(ui) {
      const query = ui.pickerSearch.value;
      const items = PromptVariableCatalog.searchVariables(ui.vars, query);
      ui.pickerList.textContent = '';
      if (items.length === 0) {
        ui.pickerList.appendChild(el('div', 'pk-picker-empty', query.trim() ? '没有匹配的变量' : '没有可插入的变量'));
        return;
      }
      for (const item of items) {
        const row = button('pk-picker-item');
        row.setAttribute('data-id', item.id);
        const main = el('span', 'pk-picker-main');
        main.appendChild(el('span', 'pk-picker-name', item.name));
        if (item.description) main.appendChild(el('span', 'pk-picker-desc', item.description));
        row.appendChild(main);
        row.appendChild(el('span', 'pk-picker-token', `{{${item.name}}}`));
        row.addEventListener('click', () => insertVariable(ui, item.name));
        ui.pickerList.appendChild(row);
      }
    }

    function openPicker(ui) {
      if (!ui.controller || ui.mode !== 'edit' || ui.variableButton.hidden) return;
      hideNotice(ui);
      ui.pickerNote.hidden = !ui.catalogError;
      ui.pickerNote.textContent = ui.catalogError
        ? `没能读取页面的变量清单（${ui.catalogError}），只能选字段里已有的变量。`
        : '';
      ui.pickerSearch.value = '';
      renderPicker(ui);
      ui.picker.hidden = false;
      ui.pickerSearch.focus();
    }

    function closePicker(ui) {
      ui.picker.hidden = true;
      ui.editor.focus();
    }

    /** 把 {{名称}} 插到光标处（有选区就替换选区），然后交给同步控制器。 */
    function insertVariable(ui, name) {
      if (!ui.controller || ui.mode !== 'edit') return;
      const editor = ui.editor;
      const token = `{{${name}}}`;
      const text = editor.value;
      const start = typeof editor.selectionStart === 'number' ? editor.selectionStart : text.length;
      const end = typeof editor.selectionEnd === 'number' ? editor.selectionEnd : start;
      editor.value = text.slice(0, start) + token + text.slice(end);
      ui.picker.hidden = true;
      editor.focus();
      editor.setSelectionRange(start + token.length, start + token.length);
      ui.controller.input(editor.value);
    }

    // ---- 一键结构化 ----

    /** 按 ui.mode 摆好各个区域：edit 编辑 / loading 等模型返回 / compare 原文新文对比。 */
    function applyMode(ui) {
      const comparing = ui.mode === 'compare';
      const loading = ui.mode === 'loading';
      ui.card.hidden = comparing;
      ui.compare.hidden = !comparing;
      ui.footer.hidden = comparing || !ui.controller;
      // 变量只存在于富文本字段（处理流程）；文本域字段没有变量，不给「插入变量」。
      ui.variableButton.hidden = ui.kind !== 'rich';
      ui.variableButton.disabled = loading;
      ui.structureButton.hidden = ui.id !== STRUCTURE_FIELD_ID;
      ui.structureButton.disabled = loading;
      ui.structureButton.textContent = loading ? '结构化中…' : '一键结构化';
      ui.editor.readOnly = loading || !ui.controller;
      if (comparing) ui.warn.hidden = true;
    }

    function showNotice(ui, text) {
      ui.notice.textContent = text;
      ui.notice.hidden = false;
    }

    function hideNotice(ui) {
      ui.notice.hidden = true;
      ui.notice.textContent = '';
    }

    /** 新文改动后重新检查：变量有没有出入、字数有没有超限、格式符不符合规则。 */
    function refreshCompare(ui) {
      const text = ui.after.value;
      const variables = PromptStructure.compareVariables(ui.before.value, text);
      const converted = PromptKit.fromDisplay(text, ui.vars, ui.originalValue);
      const count = PromptKit.countText(converted.value);
      const over = ui.max !== null && count > ui.max;

      ui.report.textContent = '';
      const add = (kind, message) => ui.report.appendChild(el('div', `pk-report-item pk-${kind}`, message));

      // 对比页只展示原文和新文；这里只拦会破坏数据的情况（变量丢了、超字数）。
      if (!variables.same) {
        const parts = [];
        if (variables.missing.length) parts.push(`少了 ${variables.missing.map((name) => `{{${name}}}`).join('、')}`);
        if (variables.added.length) parts.push(`多了 ${variables.added.map((name) => `{{${name}}}`).join('、')}`);
        add('bad', `变量有出入：${parts.join('；')}。补齐后才能写入。`);
      }
      if (over) add('bad', `超出字数上限（${count} / ${ui.max}），删减后才能写入。`);
      if (converted.unknown.length) {
        add('warn', `新文里有未识别的变量：${converted.unknown.map((name) => `{{${name}}}`).join('、')}（按普通文本写入页面）`);
      }

      ui.applyButton.disabled = !variables.same || over;
    }

    async function runStructure() {
      const ui = session;
      if (!ui || !ui.controller || ui.mode !== 'edit' || ui.structureButton.hidden) return;
      hideNotice(ui);
      const original = ui.editor.value;
      const useModel = typeof options.getUseModel === 'function' && options.getUseModel();
      // 默认在本地排版：规则是机械的（只调换行和编号），瞬间出结果。
      if (!useModel) {
        ui.before.value = original;
        ui.after.value = PromptStructureFormat.formatStructure(original);
        ui.mode = 'compare';
        applyMode(ui);
        refreshCompare(ui);
        ui.after.focus();
        return;
      }

      ui.mode = 'loading';
      applyMode(ui);

      let response;
      try {
        response = await sendMessage({ type: PromptMessages.MODEL_CHAT, messages: PromptStructure.buildMessages(original) });
      } catch (error) {
        response = { ok: false, error: '后台没有响应，请到 chrome://extensions 重新加载本扩展后再试。' };
      }
      if (session !== ui) return; // 等待期间已关闭

      if (!response || !response.ok) {
        ui.mode = 'edit';
        applyMode(ui);
        showNotice(ui, `结构化失败：${(response && response.error) || '未知错误'}（页面内容没有变）`);
        return;
      }

      ui.before.value = original;
      ui.after.value = PromptStructure.cleanModelOutput(response.text);
      ui.mode = 'compare';
      applyMode(ui);
      refreshCompare(ui);
      ui.after.focus();
    }

    /** 确认写入：把新文放进编辑区，交给同步控制器写回页面。 */
    function applyStructure() {
      const ui = session;
      if (!ui || ui.mode !== 'compare' || ui.applyButton.disabled) return;
      const text = ui.after.value;
      ui.mode = 'edit';
      applyMode(ui);
      ui.editor.value = text;
      ui.controller.input(text);
      ui.editor.focus();
    }

    /** 取消：回到编辑，页面和编辑区都不变。 */
    function cancelStructure() {
      const ui = session;
      if (!ui || ui.mode !== 'compare') return;
      ui.mode = 'edit';
      applyMode(ui);
      renderState(ui, ui.controller.getState());
      ui.editor.focus();
    }

    function showLoading() {
      const ui = session;
      stopEditing(ui);
      ui.mode = 'edit';
      hideNotice(ui);
      applyMode(ui);
      ui.editor.hidden = false;
      ui.editor.readOnly = true;
      ui.editor.value = '加载中…';
      ui.errorBox.hidden = true;
      ui.warn.hidden = true;
      ui.confirm.hidden = true;
      ui.count.textContent = '';
      ui.count.classList.remove('pk-over');
      ui.editor.classList.remove('pk-over');
      ui.status.textContent = '';
      ui.status.title = '';
      ui.status.classList.remove('pk-bad', 'pk-pending');
    }

    function showError(message) {
      const ui = session;
      stopEditing(ui);
      ui.mode = 'edit';
      hideNotice(ui);
      applyMode(ui);
      ui.editor.hidden = true;
      ui.errorBox.hidden = false;
      ui.errorText.textContent = `读取失败：${message}`;
      ui.count.textContent = '';
      ui.status.textContent = '读取失败';
      ui.status.title = ui.status.textContent;
      ui.status.classList.add('pk-bad');
      ui.status.classList.remove('pk-pending');
    }

    function hideConfirm(ui) {
      ui.confirm.hidden = true;
    }

    function renderState(ui, state) {
      ui.count.textContent = state.max ? `${state.count} / ${state.max}` : `${state.count}`;
      const over = state.status === 'over';
      const overLimit = state.max !== null && state.count > state.max;
      const bad = over || state.status === 'error';
      ui.count.classList.toggle('pk-over', overLimit);
      ui.editor.classList.toggle('pk-over', overLimit);

      let text = '已同步';
      if (over) text = '超出上限，未同步';
      else if (state.status === 'error') text = `同步失败：${state.error}`;
      else if (state.status === 'pending') text = '同步中…';
      ui.status.textContent = text;
      ui.status.title = text;
      ui.status.classList.toggle('pk-bad', bad);
      ui.status.classList.toggle('pk-pending', state.status === 'pending');

      ui.warn.hidden = state.unknown.length === 0;
      ui.warn.textContent = state.unknown.length
        ? `未识别的变量：${state.unknown.map((name) => `{{${name}}}`).join('、')}（按普通文本写入页面）`
        : '';

      if (!bad) hideConfirm(ui);
    }

    function showConfirm(ui) {
      const state = ui.controller.getState();
      let why = '还没同步完成';
      if (state.status === 'over') why = '超出了字数上限';
      else if (state.status === 'error') why = `同步失败（${state.error}）`;
      ui.confirmText.textContent = `还有改动没有同步到页面：${why}。关闭后这些改动会丢失。`;
      ui.confirm.hidden = false;
      ui.stayButton.focus();
    }

    function startEditing(ui, result, catalog) {
      const vars = PromptVariableCatalog.mergeVariables(result.vars, catalog ? catalog.list : []);
      const display = PromptKit.toDisplay(result.value, vars);
      const used = PromptKit.countText(result.value);

      ui.editor.value = display;
      ui.editor.readOnly = false;
      ui.errorBox.hidden = true;
      ui.editor.hidden = false;

      const controller = createController({
        id: ui.id,
        vars,
        max: result.max,
        originalValue: result.value,
        write: (id, value) => fieldIo.write(id, value),
        codec: PromptKit,
        onState: (state) => {
          if (session === ui) renderState(ui, state);
        },
      });
      ui.controller = controller;
      ui.vars = vars;
      ui.kind = result.kind || '';
      ui.catalogError = catalog ? catalog.error : null;
      ui.originalValue = result.value;
      ui.max = result.max;
      ui.mode = 'edit';
      applyMode(ui);

      const onInput = () => controller.input(ui.editor.value);
      const onCompositionStart = () => controller.compositionStart();
      const onCompositionEnd = () => controller.compositionEnd(ui.editor.value);
      const onBlur = () => {
        controller.flush();
      };
      const onVisibility = () => {
        if (doc.visibilityState === 'hidden') controller.flush();
      };
      const win = doc.defaultView;
      const hasWin = !!win && typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function';
      const hasDocEvents = typeof doc.addEventListener === 'function' && typeof doc.removeEventListener === 'function';

      ui.editor.addEventListener('input', onInput);
      ui.editor.addEventListener('compositionstart', onCompositionStart);
      ui.editor.addEventListener('compositionend', onCompositionEnd);
      if (hasWin) win.addEventListener('blur', onBlur);
      if (hasDocEvents) doc.addEventListener('visibilitychange', onVisibility);

      ui.stopEditing = () => {
        controller.destroy();
        ui.editor.removeEventListener('input', onInput);
        ui.editor.removeEventListener('compositionstart', onCompositionStart);
        ui.editor.removeEventListener('compositionend', onCompositionEnd);
        if (hasWin) win.removeEventListener('blur', onBlur);
        if (hasDocEvents) doc.removeEventListener('visibilitychange', onVisibility);
      };

      controller.start(display, used);
      ui.editor.focus();
      ui.editor.setSelectionRange(0, 0);
      ui.editor.scrollTop = 0;
    }

    /** 变量清单读失败不拦弹窗：退回「只能选字段里已有的变量」。 */
    async function loadCatalog() {
      try {
        const list = await loadVariables();
        return { list: Array.isArray(list) ? list : [], error: null };
      } catch (error) {
        return { list: [], error: error && error.message ? error.message : String(error) };
      }
    }

    async function load() {
      const ui = session;
      if (!ui) return;
      showLoading();
      const catalogPromise = loadCatalog();
      let result;
      try {
        result = await fieldIo.read(ui.id);
      } catch (error) {
        result = { ok: false, error: error && error.message ? error.message : String(error) };
      }
      if (session !== ui) return; // 等待期间已关闭
      if (!result || !result.ok) {
        showError((result && result.error) || '未知错误');
        return;
      }
      startEditing(ui, result, await catalogPromise);
    }

    function trapFocus(event) {
      const ui = session;
      if (!ui) return;
      const focusables = [];
      if (!ui.picker.hidden) {
        // 选择器打开时在搜索框和「取消」之间循环（中间的变量项交给浏览器）。
        focusables.push(ui.pickerSearch, ui.pickerClose);
      } else if (!ui.confirm.hidden) {
        // 警告框打开时只在它的按钮之间循环。
        focusables.push(ui.stayButton, ui.discardButton);
      } else {
        focusables.push(ui.closeButton);
        if (!ui.card.hidden && !ui.editor.hidden) focusables.push(ui.editor);
        if (!ui.errorBox.hidden) focusables.push(ui.retryButton);
        if (!ui.footer.hidden) {
          if (!ui.variableButton.hidden) focusables.push(ui.variableButton);
          if (!ui.structureButton.hidden) focusables.push(ui.structureButton);
        }
        if (!ui.compare.hidden) {
          focusables.push(ui.before, ui.after, ui.cancelButton);
          if (!ui.applyButton.disabled) focusables.push(ui.applyButton);
        }
      }
      const last = focusables.length - 1;
      const index = focusables.indexOf(ui.shadow.activeElement);
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault();
          focusables[last].focus();
        }
      } else if (index === last || index === -1) {
        event.preventDefault();
        focusables[0].focus();
      }
    }

    function handleKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        // 选择器打开时 Esc 只关选择器；对比页上 Esc 先回到编辑，免得误关弹窗丢掉正在看的结果。
        if (session && !session.picker.hidden) closePicker(session);
        else if (session && session.mode === 'compare') cancelStructure();
        else requestClose();
        return;
      }
      if (event.key === 'Tab') trapFocus(event);
    }

    /** 直接关闭，不做任何同步和确认（放弃改动）。 */
    function close() {
      if (!session) return;
      const ui = session;
      session = null;
      stopEditing(ui);
      if (ui.cleanup) ui.cleanup();
      ui.host.remove();
      if (typeof options.onClose === 'function') options.onClose(ui.id);
    }

    /** 用户想关闭：先强制同步一次；还有未同步的改动就要确认。 */
    async function requestClose() {
      const ui = session;
      if (!ui || ui.closing) return;
      if (!ui.controller) {
        close();
        return;
      }
      ui.closing = true;
      let synced = false;
      try {
        synced = await ui.controller.flush();
      } finally {
        ui.closing = false;
      }
      if (session !== ui) return; // 等待期间已关闭
      if (!synced && ui.controller.isDirty()) {
        showConfirm(ui);
        return;
      }
      close();
    }

    function open(id) {
      if (session) close();
      const ui = build(id);
      session = ui;

      const onKeydown = (event) => {
        event.stopPropagation();
        handleKey(event);
      };
      const onKeyCapture = (event) => {
        event.stopPropagation();
        if (event.type === 'keydown') handleKey(event);
      };
      const onWheel = (event) => {
        // 指针在一个自己能滚的容器里（文本域、检查结果、变量列表）：交给它自己滚。
        if (insideScrollable(ui, event.target)) return;

        // 弹窗里别的地方（顶栏、页脚、内边距）：把滚动转给当前该滚的那一块，
        // 而不是简单拦掉——否则鼠标不在文本域上时滚轮像坏了一样。遮罩上只拦不转。
        const inSheet = ui.sheet && typeof ui.sheet.contains === 'function' && ui.sheet.contains(event.target);
        let pane = null;
        if (inSheet) {
          if (!ui.compare.hidden) {
            pane = closestByClass(event.target, 'pk-col-before') ? ui.before
              : closestByClass(event.target, 'pk-col-after') ? ui.after
                : ui.after;
          } else if (ui.controller && !ui.card.hidden) {
            pane = ui.editor;
          }
        }
        if (pane) {
          event.preventDefault();
          const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pane.clientHeight || 0 : 1;
          pane.scrollTop = (pane.scrollTop || 0) + (event.deltaY || 0) * unit;
          return;
        }
        event.preventDefault(); // 遮罩、加载中：不让页面跟着滚
      };
      const onTouchMove = (event) => {
        if (!insideScrollable(ui, event.target)) event.preventDefault();
      };
      const onBackdropMouseDown = (event) => {
        // 点遮罩不关闭，只是不让焦点跑掉。
        if (event.target === ui.backdrop) event.preventDefault();
      };
      const onSwallow = (event) => event.stopPropagation();
      const onStay = () => {
        hideConfirm(ui);
        ui.editor.focus();
      };
      const onConfirmMouseDown = (event) => {
        // 点警告框外面也不关闭，只是不让焦点跑掉。
        if (event.target === ui.confirm) event.preventDefault();
      };
      const win = doc.defaultView;
      const canCapture = !!win && typeof win.addEventListener === 'function' && typeof win.removeEventListener === 'function';

      ui.backdrop.addEventListener('keydown', onKeydown);
      ui.backdrop.addEventListener('wheel', onWheel, { passive: false });
      ui.backdrop.addEventListener('touchmove', onTouchMove, { passive: false });
      ui.backdrop.addEventListener('mousedown', onBackdropMouseDown);
      for (const type of INPUT_EVENTS) ui.backdrop.addEventListener(type, onSwallow);
      if (canCapture) {
        for (const type of KEY_EVENTS) win.addEventListener(type, onKeyCapture, true);
      }
      const onAfterInput = () => refreshCompare(ui);
      const onOpenPicker = () => openPicker(ui);
      const onClosePicker = () => closePicker(ui);
      const onPickerInput = () => renderPicker(ui);
      const onPickerMouseDown = (event) => {
        // 点选择器外面不关闭，只是不让焦点跑掉。
        if (event.target === ui.picker) event.preventDefault();
      };
      ui.closeButton.addEventListener('click', requestClose);
      ui.retryButton.addEventListener('click', load);
      ui.stayButton.addEventListener('click', onStay);
      ui.discardButton.addEventListener('click', close);
      ui.variableButton.addEventListener('click', onOpenPicker);
      ui.pickerClose.addEventListener('click', onClosePicker);
      ui.pickerSearch.addEventListener('input', onPickerInput);
      ui.picker.addEventListener('mousedown', onPickerMouseDown);
      ui.structureButton.addEventListener('click', runStructure);
      ui.cancelButton.addEventListener('click', cancelStructure);
      ui.applyButton.addEventListener('click', applyStructure);
      ui.after.addEventListener('input', onAfterInput);
      ui.confirm.addEventListener('mousedown', onConfirmMouseDown);
      ui.cleanup = () => {
        ui.backdrop.removeEventListener('keydown', onKeydown);
        ui.backdrop.removeEventListener('wheel', onWheel);
        ui.backdrop.removeEventListener('touchmove', onTouchMove);
        ui.backdrop.removeEventListener('mousedown', onBackdropMouseDown);
        for (const type of INPUT_EVENTS) ui.backdrop.removeEventListener(type, onSwallow);
        if (canCapture) {
          for (const type of KEY_EVENTS) win.removeEventListener(type, onKeyCapture, true);
        }
        ui.closeButton.removeEventListener('click', requestClose);
        ui.retryButton.removeEventListener('click', load);
        ui.stayButton.removeEventListener('click', onStay);
        ui.discardButton.removeEventListener('click', close);
        ui.variableButton.removeEventListener('click', onOpenPicker);
        ui.pickerClose.removeEventListener('click', onClosePicker);
        ui.pickerSearch.removeEventListener('input', onPickerInput);
        ui.picker.removeEventListener('mousedown', onPickerMouseDown);
        ui.structureButton.removeEventListener('click', runStructure);
        ui.cancelButton.removeEventListener('click', cancelStructure);
        ui.applyButton.removeEventListener('click', applyStructure);
        ui.after.removeEventListener('input', onAfterInput);
        ui.confirm.removeEventListener('mousedown', onConfirmMouseDown);
      };

      doc.body.appendChild(ui.host);
      ui.editor.focus();
      load();
    }

    return { open, close, requestClose, isOpen };
  }

  const api = { HOST_ID, STRUCTURE_FIELD_ID, createModal };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptModal = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
