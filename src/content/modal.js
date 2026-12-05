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
      --pk-blue: #007AFF; --pk-green: #34C759; --pk-red: #FF3B30; --pk-orange: #FF9500;
      --pk-label: #000; --pk-label-2: rgba(60, 60, 67, .6); --pk-label-3: rgba(60, 60, 67, .3);
      --pk-bg: #F2F2F7; --pk-card: #FFF; --pk-separator: rgba(60, 60, 67, .29);
      --pk-fill: rgba(120, 120, 128, .16); --pk-fill-2: rgba(120, 120, 128, .12);
      --pk-nav: rgba(249, 249, 249, .82); --pk-alert: rgba(255, 255, 255, .86);
      --pk-font: -apple-system, "SF Pro Text", "PingFang SC", "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif;
      position: fixed; inset: 0; z-index: 2147483647;
      display: flex; align-items: center; justify-content: center;
      padding: 28px; box-sizing: border-box;
      background: rgba(0, 0, 0, .4);
      font: 15px/1.5 var(--pk-font);
      color: var(--pk-label);
      -webkit-font-smoothing: antialiased;
    }
    @media (prefers-color-scheme: dark) {
      .pk-backdrop {
        --pk-blue: #0A84FF; --pk-green: #30D158; --pk-red: #FF453A; --pk-orange: #FF9F0A;
        --pk-label: #FFF; --pk-label-2: rgba(235, 235, 245, .6); --pk-label-3: rgba(235, 235, 245, .3);
        --pk-bg: #1C1C1E; --pk-card: #2C2C2E; --pk-separator: rgba(84, 84, 88, .65);
        --pk-fill: rgba(120, 120, 128, .36); --pk-fill-2: rgba(120, 120, 128, .24);
        --pk-nav: rgba(28, 28, 30, .82); --pk-alert: rgba(44, 44, 46, .86);
      }
    }
    .pk-sheet {
      position: relative;
      display: flex; flex-direction: column;
      width: min(1040px, 100%); height: min(840px, 100%);
      background: var(--pk-bg);
      border-radius: 22px;
      box-shadow: 0 40px 90px rgba(0, 0, 0, .35), 0 0 0 .5px rgba(0, 0, 0, .1);
      overflow: hidden;
      animation: pk-sheet-in 320ms cubic-bezier(.32, .72, 0, 1);
    }
    @keyframes pk-sheet-in {
      from { opacity: 0; transform: translateY(24px) scale(.98); }
      to { opacity: 1; transform: none; }
    }
    @keyframes pk-fade-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes pk-alert-in {
      from { opacity: 0; transform: scale(1.08); }
      to { opacity: 1; transform: none; }
    }
    @keyframes pk-pulse { 50% { opacity: .25; } }
    @media (prefers-reduced-motion: reduce) {
      .pk-sheet, .pk-confirm, .pk-alert { animation: none; }
      .pk-status.pk-pending::before { animation: none; }
    }

    /* 导航栏：左边「关闭」，中间标题和计数，右边同步状态 */
    .pk-header {
      flex: none; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 12px;
      min-height: 56px; padding: 8px 12px; box-sizing: border-box;
      background: var(--pk-nav);
      -webkit-backdrop-filter: saturate(180%) blur(20px); backdrop-filter: saturate(180%) blur(20px);
      border-bottom: .5px solid var(--pk-separator);
    }
    .pk-nav-btn {
      justify-self: start; height: 36px; padding: 0 10px; border: none; border-radius: 18px;
      background: transparent; color: var(--pk-blue); font: 17px/1 var(--pk-font); cursor: pointer;
    }
    .pk-nav-btn:hover { background: var(--pk-fill-2); }
    .pk-nav-btn:active { opacity: .4; }
    .pk-nav-btn:focus-visible { outline: 2px solid var(--pk-blue); outline-offset: 1px; }
    .pk-title-group { display: flex; flex-direction: column; align-items: center; min-width: 0; }
    .pk-title { margin: 0; font-size: 17px; font-weight: 600; line-height: 22px; }
    .pk-count { font-size: 12px; line-height: 16px; color: var(--pk-label-2); font-variant-numeric: tabular-nums; }
    .pk-count.pk-over { color: var(--pk-red); }
    .pk-nav-status { justify-self: end; min-width: 0; display: flex; }
    .pk-status {
      display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; box-sizing: border-box;
      max-width: 260px; border-radius: 13px;
      font-size: 12px; font-weight: 500; color: var(--pk-green); background: rgba(52, 199, 89, .14);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .pk-status::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    .pk-status.pk-pending { color: var(--pk-blue); background: rgba(0, 122, 255, .12); }
    .pk-status.pk-pending::before { animation: pk-pulse 1s ease-in-out infinite; }
    .pk-status.pk-bad { color: var(--pk-red); background: rgba(255, 59, 48, .12); }

    /* 内容：一张分组卡片，里面是文本域 */
    .pk-body { flex: 1; min-height: 0; display: flex; padding: 16px; box-sizing: border-box; }
    .pk-card {
      flex: 1; min-width: 0; display: flex;
      background: var(--pk-card); border-radius: 14px;
      box-shadow: 0 0 0 .5px var(--pk-separator);
      overflow: hidden;
    }
    .pk-editor, .pk-pane {
      flex: 1; width: 100%; height: 100%; box-sizing: border-box;
      border: none; outline: none; resize: none; margin: 0; padding: 16px 18px;
      background: transparent; color: var(--pk-label);
      font: 15px/1.75 var(--pk-font);
      white-space: pre-wrap; overflow: auto; overscroll-behavior: contain; tab-size: 4;
    }
    .pk-editor[readonly], .pk-pane[readonly] { color: var(--pk-label-2); }
    .pk-editor[hidden], .pk-pane[hidden] { display: none; }
    .pk-editor.pk-over { box-shadow: inset 0 0 0 2px rgba(255, 59, 48, .45); }
    .pk-editor::selection, .pk-pane::selection { background: rgba(0, 122, 255, .25); }
    .pk-error {
      flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 14px; padding: 24px; text-align: center; color: var(--pk-label-2);
    }
    .pk-error[hidden] { display: none; }
    .pk-error-text { margin: 0; font-size: 15px; }
    .pk-btn {
      height: 36px; padding: 0 18px; border: none; border-radius: 18px;
      background: var(--pk-fill); color: var(--pk-blue); font: 500 15px/1 var(--pk-font); cursor: pointer;
    }
    .pk-btn:hover { background: var(--pk-fill); filter: brightness(.95); }
    .pk-btn:active { opacity: .5; }
    .pk-btn:focus-visible { outline: 2px solid var(--pk-blue); outline-offset: 2px; }
    .pk-btn:disabled { opacity: .45; cursor: default; }
    .pk-btn.pk-primary { background: var(--pk-blue); color: #fff; }

    /* 结构化失败的提示 */
    .pk-notice {
      flex: none; margin: 0 16px 12px; padding: 9px 12px; border-radius: 10px;
      font-size: 13px; line-height: 18px; color: var(--pk-red); background: rgba(255, 59, 48, .12);
    }
    .pk-notice[hidden] { display: none; }
    .pk-footer[hidden], .pk-card[hidden], .pk-compare[hidden] { display: none; }

    /* 结构化对比：左原文右新文，下面是检查结果和两个按钮 */
    .pk-compare { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
    .pk-cols { flex: 1; min-height: 0; display: flex; gap: 12px; }
    .pk-col {
      flex: 1; min-width: 0; display: flex; flex-direction: column;
      background: var(--pk-card); border-radius: 14px;
      box-shadow: 0 0 0 .5px var(--pk-separator);
      overflow: hidden;
    }
    .pk-col-title {
      flex: none; padding: 10px 16px 8px; font-size: 12px; line-height: 16px; color: var(--pk-label-2);
      border-bottom: .5px solid var(--pk-separator);
    }
    .pk-report { flex: none; max-height: 150px; overflow: auto; display: flex; flex-direction: column; gap: 4px; }
    .pk-report-item { padding: 7px 12px; border-radius: 9px; font-size: 13px; line-height: 18px; }
    .pk-report-item.pk-bad { color: var(--pk-red); background: rgba(255, 59, 48, .12); }
    .pk-report-item.pk-warn { color: var(--pk-orange); background: rgba(255, 149, 0, .12); }
    .pk-report-item.pk-ok { color: var(--pk-green); background: rgba(52, 199, 89, .14); }
    .pk-footer-actions { display: flex; gap: 8px; }
    .pk-compare-actions { flex: none; display: flex; justify-content: flex-end; gap: 10px; }

    .pk-warn {
      flex: none; margin: 0 16px 12px; padding: 9px 12px; border-radius: 10px;
      font-size: 13px; line-height: 18px; color: var(--pk-orange); background: rgba(255, 149, 0, .12);
    }
    .pk-warn[hidden] { display: none; }
    .pk-footer { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 20px 12px; font-size: 12px; color: var(--pk-label-3); }

    /* 警告框：叠在弹窗上的 iOS 风格确认框 */
    .pk-confirm {
      position: absolute; inset: 0; z-index: 2;
      display: flex; align-items: center; justify-content: center;
      background: rgba(0, 0, 0, .28);
      animation: pk-fade-in 180ms ease-out;
    }
    .pk-confirm[hidden] { display: none; }
    .pk-alert {
      width: min(300px, calc(100% - 48px)); border-radius: 16px; overflow: hidden; text-align: center;
      background: var(--pk-alert);
      -webkit-backdrop-filter: saturate(180%) blur(24px); backdrop-filter: saturate(180%) blur(24px);
      box-shadow: 0 20px 50px rgba(0, 0, 0, .25);
      animation: pk-alert-in 260ms cubic-bezier(.32, .72, 0, 1);
    }
    .pk-alert-title { margin: 0; padding: 20px 20px 6px; font-size: 17px; font-weight: 600; line-height: 22px; }
    .pk-alert-message { margin: 0; padding: 0 20px 18px; font-size: 13px; line-height: 18px; color: var(--pk-label-2); }
    .pk-alert-actions { display: flex; flex-direction: column; border-top: .5px solid var(--pk-separator); }
    .pk-alert-btn { height: 44px; border: none; background: transparent; color: var(--pk-blue); font: 17px/1 var(--pk-font); cursor: pointer; }
    .pk-alert-btn + .pk-alert-btn { border-top: .5px solid var(--pk-separator); }
    .pk-alert-btn:hover { background: var(--pk-fill-2); }
    .pk-alert-btn:active { background: var(--pk-fill); }
    .pk-alert-btn:focus-visible { outline: 2px solid var(--pk-blue); outline-offset: -3px; }
    .pk-alert-btn-destructive { color: var(--pk-red); font-weight: 600; }

    /* 变量选择器：叠在弹窗上的列表，带搜索 */
    .pk-picker {
      position: absolute; inset: 0; z-index: 3;
      display: flex; align-items: center; justify-content: center;
      background: rgba(0, 0, 0, .28);
      animation: pk-fade-in 180ms ease-out;
    }
    .pk-picker[hidden] { display: none; }
    .pk-picker-box {
      width: min(440px, calc(100% - 48px)); max-height: min(560px, calc(100% - 48px));
      display: flex; flex-direction: column;
      border-radius: 16px; overflow: hidden;
      background: var(--pk-alert);
      -webkit-backdrop-filter: saturate(180%) blur(24px); backdrop-filter: saturate(180%) blur(24px);
      box-shadow: 0 20px 50px rgba(0, 0, 0, .25);
      animation: pk-alert-in 260ms cubic-bezier(.32, .72, 0, 1);
    }
    .pk-picker-title { margin: 0; padding: 18px 20px 4px; font-size: 17px; font-weight: 600; line-height: 22px; text-align: center; }
    .pk-picker-note { margin: 0; padding: 4px 20px 0; font-size: 12px; line-height: 17px; color: var(--pk-orange); text-align: center; }
    .pk-picker-note[hidden] { display: none; }
    .pk-picker-search {
      flex: none; margin: 10px 16px 8px; height: 36px; padding: 0 12px; box-sizing: border-box;
      border: none; border-radius: 10px; outline: none;
      background: var(--pk-fill-2); color: var(--pk-label); font: 15px/1 var(--pk-font);
    }
    .pk-picker-search::placeholder { color: var(--pk-label-3); }
    .pk-picker-search:focus-visible { outline: 2px solid var(--pk-blue); outline-offset: 1px; }
    .pk-picker-list { flex: 1; min-height: 0; overflow: auto; padding: 0 8px 8px; }
    .pk-picker-item {
      width: 100%; display: flex; align-items: center; gap: 10px;
      padding: 9px 12px; border: none; border-radius: 10px; background: transparent;
      color: var(--pk-label); font: 15px/1.35 var(--pk-font); text-align: left; cursor: pointer;
    }
    .pk-picker-item:hover { background: var(--pk-fill-2); }
    .pk-picker-item:active { background: var(--pk-fill); }
    .pk-picker-item:focus-visible { outline: 2px solid var(--pk-blue); outline-offset: -2px; }
    .pk-picker-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pk-picker-name { font-weight: 500; }
    .pk-picker-desc { font-size: 12px; line-height: 16px; color: var(--pk-label-2); }
    .pk-picker-token { flex: none; font-size: 12px; color: var(--pk-blue); white-space: nowrap; }
    .pk-picker-empty { padding: 18px 12px; text-align: center; font-size: 14px; color: var(--pk-label-2); }
    .pk-picker-close { flex: none; border-top: .5px solid var(--pk-separator); }
  `;

  /**
   * @param doc 页面文档
   * @param options { fieldIo, onClose?, createController?, sendMessage?, loadVariables? }
   *   createController：测试时注入带手动时钟的同步控制器
   *   sendMessage：测试时注入的 chrome.runtime.sendMessage
   *   loadVariables：测试时注入的变量清单读取（默认请求页面接口）
   */
  function createModal(doc, options) {
    const fieldIo = options.fieldIo;
    const createController =
      options.createController || ((controllerOptions) => PromptSyncController.createSyncController(controllerOptions));
    const sendMessage =
      options.sendMessage || ((message) => chrome.runtime.sendMessage(message));
    const loadVariables =
      options.loadVariables || (() => PromptVariableCatalogClient.createVariableCatalog(doc).list());
    let session = null;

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
      const closeButton = button('pk-nav-btn pk-close', '关闭');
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
      header.appendChild(closeButton);
      header.appendChild(titleGroup);
      header.appendChild(navStatus);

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
      const colBefore = el('div', 'pk-col');
      colBefore.appendChild(el('div', 'pk-col-title', '原文'));
      const before = el('textarea', 'pk-pane pk-before');
      before.readOnly = true;
      before.spellcheck = false;
      before.setAttribute('aria-label', '原文');
      colBefore.appendChild(before);
      const colAfter = el('div', 'pk-col');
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
      if (!ui.controller || ui.mode !== 'edit') return;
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
      ui.structureButton.disabled = loading;
      ui.variableButton.disabled = loading;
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
      const problems = PromptFormatRules.checkFormat(text);

      ui.report.textContent = '';
      const add = (kind, message) => ui.report.appendChild(el('div', `pk-report-item pk-${kind}`, message));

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
      if (problems.length === 0) {
        add('ok', '格式检查通过');
      } else {
        add('warn', `格式检查：${problems.length} 处不符合规则`);
        for (const problem of problems.slice(0, 12)) add('warn', `第 ${problem.line} 行：${problem.message}`);
        if (problems.length > 12) add('warn', `……还有 ${problems.length - 12} 处`);
      }

      ui.applyButton.disabled = !variables.same || over;
    }

    async function runStructure() {
      const ui = session;
      if (!ui || !ui.controller || ui.mode !== 'edit') return;
      hideNotice(ui);
      const original = ui.editor.value;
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
        if (!ui.footer.hidden) focusables.push(ui.structureButton);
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
      const onScroll = (event) => {
        const scrollables = [ui.editor, ui.before, ui.after, ui.report, ui.pickerList];
        if (!scrollables.includes(event.target)) event.preventDefault();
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
      ui.backdrop.addEventListener('wheel', onScroll, { passive: false });
      ui.backdrop.addEventListener('touchmove', onScroll, { passive: false });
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
        ui.backdrop.removeEventListener('wheel', onScroll);
        ui.backdrop.removeEventListener('touchmove', onScroll);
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

  const api = { HOST_ID, createModal };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptModal = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
