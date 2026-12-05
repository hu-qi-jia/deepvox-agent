// 全屏编辑弹窗（隔离世界）。
//
// 设计要点：
// - 整个弹窗挂在一个 body 下的 Shadow DOM 宿主里：样式与页面隔离，页面的 React 重渲染碰不到它；
//   关闭时把宿主整个移除，页面上不留任何痕迹。
// - 打开时向页面桥接读字段值，转成显示文本（变量显示成 {{名称}}）放进文本域。
// - 编辑由同步控制器（src/lib/sync-controller.js）负责：防抖、输入法、超限、失败重试都在那里。
// - 关闭前先强制同步一次；还有未同步的改动（超限或失败）时要用户确认。
// - 键盘：Esc 请求关闭；Tab 在弹窗内的可聚焦元素之间循环，焦点不会跑到页面后面去。
// - 滚轮 / 触摸滑动：不在文本域上的滚动事件一律拦掉，避免滚动页面背后的内容。
// - 点遮罩不关闭（防误触丢内容）。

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
      position: fixed; inset: 0; z-index: 2147483647;
      display: flex; align-items: center; justify-content: center;
      padding: 24px; box-sizing: border-box;
      background: rgba(15, 23, 42, 0.45);
      font: 14px/1.5 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      color: #1f2329;
    }
    .pk-sheet {
      display: flex; flex-direction: column;
      width: min(1100px, 100%); height: min(860px, 100%);
      background: #fff; border-radius: 12px; overflow: hidden;
      box-shadow: 0 24px 64px rgba(15, 23, 42, 0.28);
    }
    .pk-header {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 14px 18px; border-bottom: 1px solid #e5e6eb;
    }
    .pk-title-group { display: flex; align-items: baseline; gap: 12px; min-width: 0; }
    .pk-title { margin: 0; font-size: 16px; font-weight: 600; }
    .pk-count { font-size: 12px; color: #8f959e; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .pk-count.pk-over { color: #d93026; }
    .pk-btn {
      flex: none; height: 30px; padding: 0 14px; border: 1px solid #d0d3d6; border-radius: 6px;
      background: #fff; color: #1f2329; font: inherit; cursor: pointer;
    }
    .pk-btn:hover { border-color: #1677ff; color: #1677ff; }
    .pk-btn:focus-visible { outline: 2px solid #1677ff; outline-offset: 1px; }
    .pk-btn-danger { border-color: #d93026; color: #d93026; }
    .pk-btn-danger:hover { border-color: #d93026; color: #d93026; background: #fff1f0; }
    .pk-body { flex: 1; min-height: 0; display: flex; }
    .pk-editor {
      flex: 1; width: 100%; height: 100%; box-sizing: border-box;
      border: none; outline: none; resize: none; margin: 0; padding: 16px 18px;
      font: 14px/1.75 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      color: inherit; background: #fff;
      white-space: pre-wrap; overflow: auto; overscroll-behavior: contain; tab-size: 4;
    }
    .pk-editor[readonly] { background: #fafbfc; }
    .pk-editor[hidden] { display: none; }
    .pk-editor.pk-over { box-shadow: inset 0 0 0 2px rgba(217, 48, 38, 0.35); }
    .pk-error {
      flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 12px; padding: 24px; color: #646a73; text-align: center;
    }
    .pk-error[hidden] { display: none; }
    .pk-error p { margin: 0; }
    .pk-warn {
      margin: 0; padding: 8px 18px; font-size: 12px; color: #a86500;
      background: #fff7e6; border-top: 1px solid #ffe1a8;
    }
    .pk-warn[hidden] { display: none; }
    .pk-confirm {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 10px 18px; background: #fff1f0; border-top: 1px solid #ffccc7;
    }
    .pk-confirm[hidden] { display: none; }
    .pk-confirm p { margin: 0; font-size: 13px; color: #a8071a; }
    .pk-confirm-actions { display: flex; gap: 8px; flex: none; }
    .pk-footer {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 10px 18px; border-top: 1px solid #e5e6eb; font-size: 12px; color: #8f959e;
    }
    .pk-status.pk-bad { color: #d93026; }
  `;

  /**
   * @param doc 页面文档
   * @param options { fieldIo, onClose?, createController? }
   *   createController：测试时注入带手动时钟的同步控制器
   */
  function createModal(doc, options) {
    const fieldIo = options.fieldIo;
    const createController =
      options.createController || ((controllerOptions) => PromptSyncController.createSyncController(controllerOptions));
    let session = null;

    function isOpen() {
      return session !== null;
    }

    function button(doc_, className, text) {
      const el = doc_.createElement('button');
      el.type = 'button';
      el.className = className;
      el.textContent = text;
      return el;
    }

    function build(id) {
      const host = doc.createElement('div');
      host.id = HOST_ID;
      host.style.cssText = HOST_STYLE;
      host.setAttribute('data-prompt-kit-field', id);
      const shadow = host.attachShadow({ mode: 'open' });

      const style = doc.createElement('style');
      style.textContent = CSS;

      const backdrop = doc.createElement('div');
      backdrop.className = 'pk-backdrop';

      const sheet = doc.createElement('div');
      sheet.className = 'pk-sheet';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-labelledby', 'pk-title');

      const header = doc.createElement('header');
      header.className = 'pk-header';
      const titleGroup = doc.createElement('div');
      titleGroup.className = 'pk-title-group';
      const title = doc.createElement('h2');
      title.id = 'pk-title';
      title.className = 'pk-title';
      title.textContent = PromptFields.fieldLabel(id);
      const count = doc.createElement('span');
      count.className = 'pk-count';
      titleGroup.appendChild(title);
      titleGroup.appendChild(count);
      const closeButton = button(doc, 'pk-btn', '关闭');
      header.appendChild(titleGroup);
      header.appendChild(closeButton);

      const body = doc.createElement('div');
      body.className = 'pk-body';
      const editor = doc.createElement('textarea');
      editor.className = 'pk-editor';
      editor.readOnly = true;
      editor.spellcheck = false;
      editor.setAttribute('aria-label', '字段内容');
      editor.value = '加载中…';
      const errorBox = doc.createElement('div');
      errorBox.className = 'pk-error';
      errorBox.hidden = true;
      const errorText = doc.createElement('p');
      const retryButton = button(doc, 'pk-btn', '重试');
      errorBox.appendChild(errorText);
      errorBox.appendChild(retryButton);
      body.appendChild(editor);
      body.appendChild(errorBox);

      const warn = doc.createElement('p');
      warn.className = 'pk-warn';
      warn.hidden = true;

      const confirm = doc.createElement('div');
      confirm.className = 'pk-confirm';
      confirm.hidden = true;
      const confirmText = doc.createElement('p');
      const confirmActions = doc.createElement('div');
      confirmActions.className = 'pk-confirm-actions';
      const stayButton = button(doc, 'pk-btn', '继续编辑');
      const discardButton = button(doc, 'pk-btn pk-btn-danger', '放弃改动并关闭');
      confirmActions.appendChild(stayButton);
      confirmActions.appendChild(discardButton);
      confirm.appendChild(confirmText);
      confirm.appendChild(confirmActions);

      const footer = doc.createElement('footer');
      footer.className = 'pk-footer';
      const status = doc.createElement('span');
      status.className = 'pk-status';
      const hint = doc.createElement('span');
      hint.className = 'pk-hint';
      hint.textContent = 'Esc 关闭';
      footer.appendChild(status);
      footer.appendChild(hint);

      sheet.appendChild(header);
      sheet.appendChild(body);
      sheet.appendChild(warn);
      sheet.appendChild(confirm);
      sheet.appendChild(footer);
      backdrop.appendChild(sheet);
      shadow.appendChild(style);
      shadow.appendChild(backdrop);

      return {
        id,
        host,
        shadow,
        backdrop,
        closeButton,
        editor,
        errorBox,
        errorText,
        retryButton,
        warn,
        confirm,
        confirmText,
        stayButton,
        discardButton,
        count,
        status,
        controller: null,
        stopEditing: null,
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

    function showLoading() {
      const ui = session;
      stopEditing(ui);
      ui.editor.hidden = false;
      ui.editor.readOnly = true;
      ui.editor.value = '加载中…';
      ui.errorBox.hidden = true;
      ui.warn.hidden = true;
      ui.confirm.hidden = true;
      ui.count.textContent = '';
      ui.count.classList.remove('pk-over');
      ui.editor.classList.remove('pk-over');
      ui.status.classList.remove('pk-bad');
      ui.status.textContent = '';
    }

    function showError(message) {
      const ui = session;
      stopEditing(ui);
      ui.editor.hidden = true;
      ui.errorBox.hidden = false;
      ui.errorText.textContent = `读取失败：${message}`;
      ui.count.textContent = '';
      ui.status.textContent = '读取失败';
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
      ui.status.classList.toggle('pk-bad', bad);
      if (over) ui.status.textContent = '超出上限，未同步到页面';
      else if (state.status === 'error') ui.status.textContent = `同步失败：${state.error}`;
      else if (state.status === 'pending') ui.status.textContent = '同步中…';
      else ui.status.textContent = '已同步';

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

    function startEditing(ui, result) {
      const display = PromptKit.toDisplay(result.value, result.vars);
      const used = PromptKit.countText(result.value);

      ui.editor.value = display;
      ui.editor.readOnly = false;
      ui.errorBox.hidden = true;
      ui.editor.hidden = false;

      const controller = createController({
        id: ui.id,
        vars: result.vars,
        max: result.max,
        write: (id, value) => fieldIo.write(id, value),
        codec: PromptKit,
        onState: (state) => {
          if (session === ui) renderState(ui, state);
        },
      });
      ui.controller = controller;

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

      ui.editor.addEventListener('input', onInput);
      ui.editor.addEventListener('compositionstart', onCompositionStart);
      ui.editor.addEventListener('compositionend', onCompositionEnd);
      if (hasWin) win.addEventListener('blur', onBlur);
      if (typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);

      ui.stopEditing = () => {
        controller.destroy();
        ui.editor.removeEventListener('input', onInput);
        ui.editor.removeEventListener('compositionstart', onCompositionStart);
        ui.editor.removeEventListener('compositionend', onCompositionEnd);
        if (hasWin) win.removeEventListener('blur', onBlur);
        if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
      };

      controller.start(display, used);
      ui.editor.focus();
      ui.editor.setSelectionRange(0, 0);
      ui.editor.scrollTop = 0;
    }

    async function load() {
      const ui = session;
      if (!ui) return;
      showLoading();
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
      startEditing(ui, result);
    }

    function trapFocus(event) {
      const ui = session;
      if (!ui) return;
      const focusables = [ui.closeButton];
      if (!ui.editor.hidden) focusables.push(ui.editor);
      if (!ui.errorBox.hidden) focusables.push(ui.retryButton);
      if (!ui.confirm.hidden) focusables.push(ui.stayButton, ui.discardButton);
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
        requestClose();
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
        if (event.target !== ui.editor) event.preventDefault();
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
      ui.closeButton.addEventListener('click', requestClose);
      ui.retryButton.addEventListener('click', load);
      ui.stayButton.addEventListener('click', onStay);
      ui.discardButton.addEventListener('click', close);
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
