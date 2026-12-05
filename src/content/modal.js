// 全屏编辑弹窗（隔离世界）。
//
// 设计要点：
// - 整个弹窗挂在一个 body 下的 Shadow DOM 宿主里：样式与页面隔离，页面的 React 重渲染碰不到它；
//   关闭时把宿主整个移除，页面上不留任何痕迹。
// - 打开时向页面桥接读字段值，转成显示文本（变量显示成 {{名称}}）放进文本域。
// - 键盘：Esc 关闭；Tab 在弹窗内的可聚焦元素之间循环，焦点不会跑到页面后面去。
// - 滚轮 / 触摸滑动：不在文本域上的滚动事件一律拦掉，避免滚动页面背后的内容。
// - 点遮罩不关闭（防误触丢内容），只保留「关闭」按钮和 Esc。
//
// 当前阶段：只读预览。编辑与同步见后续任务。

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
    .pk-error {
      flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 12px; padding: 24px; color: #646a73; text-align: center;
    }
    .pk-error[hidden] { display: none; }
    .pk-error p { margin: 0; }
    .pk-footer {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 10px 18px; border-top: 1px solid #e5e6eb; font-size: 12px; color: #8f959e;
    }
  `;

  /**
   * @param doc 页面文档
   * @param options { fieldIo, onClose? }
   */
  function createModal(doc, options) {
    const fieldIo = options.fieldIo;
    let session = null;

    function isOpen() {
      return session !== null;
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
      const closeButton = doc.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'pk-btn';
      closeButton.textContent = '关闭';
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
      const retryButton = doc.createElement('button');
      retryButton.type = 'button';
      retryButton.className = 'pk-btn';
      retryButton.textContent = '重试';
      errorBox.appendChild(errorText);
      errorBox.appendChild(retryButton);
      body.appendChild(editor);
      body.appendChild(errorBox);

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
        count,
        status,
        cleanup: null,
      };
    }

    function showLoading() {
      const ui = session;
      ui.editor.hidden = false;
      ui.editor.value = '加载中…';
      ui.errorBox.hidden = true;
      ui.count.textContent = '';
      ui.status.textContent = '';
    }

    function showContent(result) {
      const ui = session;
      const used = PromptKit.countText(result.value);
      ui.editor.value = PromptKit.toDisplay(result.value, result.vars);
      ui.count.textContent = result.max ? `${used} / ${result.max}` : `${used}`;
      ui.count.classList.toggle('pk-over', !!result.max && used > result.max);
      ui.status.textContent = '只读预览';
      ui.errorBox.hidden = true;
      ui.editor.hidden = false;
      ui.editor.focus();
      ui.editor.setSelectionRange(0, 0);
      ui.editor.scrollTop = 0;
    }

    function showError(message) {
      const ui = session;
      ui.editor.hidden = true;
      ui.errorBox.hidden = false;
      ui.errorText.textContent = `读取失败：${message}`;
      ui.count.textContent = '';
      ui.status.textContent = '读取失败';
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
      showContent(result);
    }

    function trapFocus(event) {
      const ui = session;
      if (!ui) return;
      const focusables = [ui.closeButton];
      if (!ui.editor.hidden) focusables.push(ui.editor);
      if (!ui.errorBox.hidden) focusables.push(ui.retryButton);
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
        close();
        return;
      }
      if (event.key === 'Tab') trapFocus(event);
    }

    function close() {
      if (!session) return;
      const ui = session;
      session = null;
      if (ui.cleanup) ui.cleanup();
      ui.host.remove();
      if (typeof options.onClose === 'function') options.onClose(ui.id);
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
      ui.closeButton.addEventListener('click', close);
      ui.retryButton.addEventListener('click', load);
      ui.cleanup = () => {
        ui.backdrop.removeEventListener('keydown', onKeydown);
        ui.backdrop.removeEventListener('wheel', onScroll);
        ui.backdrop.removeEventListener('touchmove', onScroll);
        ui.backdrop.removeEventListener('mousedown', onBackdropMouseDown);
        for (const type of INPUT_EVENTS) ui.backdrop.removeEventListener(type, onSwallow);
        if (canCapture) {
          for (const type of KEY_EVENTS) win.removeEventListener(type, onKeyCapture, true);
        }
        ui.closeButton.removeEventListener('click', close);
        ui.retryButton.removeEventListener('click', load);
      };

      doc.body.appendChild(ui.host);
      ui.editor.focus();
      load();
    }

    return { open, close, isOpen };
  }

  const api = { HOST_ID, createModal };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptModal = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
