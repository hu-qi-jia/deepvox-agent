// 隔离世界里的字段读写。
//
// 读：直接读 DOM——字段定位、字数计数、文本域的值、富文本编辑器的文本和变量标签。
//
// 写：
// - 文本域：原生 setter + input 事件，让页面自己的受控组件更新
// - 富文本编辑器：页面只在挂载时读一次值，外部改值反映不到编辑器里，必须调用字段组件的 onChange；
//   找 onChange 要读 React 挂在 DOM 元素上的属性，隔离世界读不到，所以这一步通过
//   window.postMessage 交给 MAIN 世界的 page-bridge.js
//
// 写完读回页面核对（内容 + 计数）。核对不上时隔一会儿再核对一次，避免页面渲染慢时误报。
// 同一个字段连续写入时，旧的那次返回 superseded，由新的一次负责核对。

(function (root) {
  'use strict';

  const { BRIDGE_SOURCE_ISOLATED, BRIDGE_SOURCE_MAIN, ACTION_WRITE_RICH } = PromptMessages;

  const WRITE_SETTLE_MS = 350; // 写入后等页面重渲染再核对
  const WRITE_RECHECK_MS = 400; // 第一次核对不上时，隔一会儿再核对一次
  const BRIDGE_TIMEOUT_MS = 6000;
  const COUNTER_RE = /^\s*(\d+)\s*\/\s*(\d+)\s*$/;
  const GUARD_RE = /﻿/g;

  function describeStatus(field) {
    if (field.status === 'missing') return '页面上找不到这个字段';
    if (field.status === 'hidden') return '字段所在的面板没有展开';
    if (field.status === 'changed') return `字段结构与预期不符：${field.reason}`;
    return field.reason || '字段不可用';
  }

  /** 表单项里形如 "2805/4000" 的计数元素（叶子节点，且不在编辑器里）。 */
  function readCounter(field) {
    const item = field.formItem;
    if (!item || typeof item.querySelectorAll !== 'function') return null;
    const nodes = item.querySelectorAll('*');
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.children.length > 0) continue;
      if (node.tagName === 'TEXTAREA' || node.tagName === 'SCRIPT' || node.tagName === 'STYLE') continue;
      if (typeof node.closest === 'function' && node.closest('.ql-editor')) continue;
      const match = COUNTER_RE.exec(node.textContent || '');
      if (match) return { count: Number(match[1]), max: Number(match[2]) };
    }
    return null;
  }

  function readField(doc, id, options) {
    const allowHidden = !!(options && options.allowHidden);
    const field = PromptFields.locateField(doc, id);
    const hiddenOk = allowHidden && field.status === 'hidden' && !!field.element;
    if (field.status !== 'ok' && !hiddenOk) return { ok: false, id, error: describeStatus(field) };

    const counter = readCounter(field);
    const base = {
      ok: true,
      id,
      kind: field.kind,
      counter: counter ? counter.count : null,
      max: counter ? counter.max : null,
      // 隐藏面板里的字段也能读写（MCP 用），标记出来让调用方知道它现在看不见。
      hidden: field.status === 'hidden',
    };

    if (field.kind === 'textarea' || field.kind === 'input') {
      return { ...base, value: field.element.value, vars: [] };
    }

    const editor = field.element.querySelector('.ql-editor');
    if (!editor) return { ok: false, id, error: '找不到富文本编辑区（.ql-editor）' };
    const { value, vars } = PromptEditorDom.readEditorValue(editor);
    // 值里有标记但 DOM 上没有对应标签时用 id 顶上，保证写回时不会把这个变量变成普通文本。
    for (const tokenId of PromptKit.extractTokenIds(value)) {
      if (!vars.some((item) => item.id === tokenId)) vars.push({ id: tokenId, name: tokenId });
    }
    return { ...base, value, vars };
  }

  function writeNative(el, value) {
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    const view = win || (typeof window !== 'undefined' ? window : null);
    const proto = el.tagName === 'INPUT'
      ? (view && view.HTMLInputElement ? view.HTMLInputElement.prototype : HTMLInputElement.prototype)
      : (view && view.HTMLTextAreaElement ? view.HTMLTextAreaElement.prototype : HTMLTextAreaElement.prototype);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (!descriptor || typeof descriptor.set !== 'function') {
      return '浏览器不支持用原生 setter 写入文本域';
    }
    descriptor.set.call(el, value);
    const InputEventImpl = view && view.InputEvent ? view.InputEvent : InputEvent;
    el.dispatchEvent(new InputEventImpl('input', { bubbles: true, inputType: 'insertText', data: null }));
    return null;
  }

  /**
   * 写入后读回页面核对。
   * - 内容：保护字符和结尾换行不参与比较（页面会自行规整它们）
   * - 计数：与写入的值按页面公式算出的字数比较
   */
  function verify(doc, id, expected, options) {
    const current = readField(doc, id, options);
    if (!current.ok) return { ok: false, id, error: `写入后读不回字段：${current.error}` };

    const normalize = (text) => String(text).replace(GUARD_RE, '').replace(/\n+$/, '');
    if (normalize(current.value) !== normalize(expected)) {
      return { ok: false, id, error: '写入后页面内容与预期不一致' };
    }
    if (current.counter !== null && current.counter !== PromptKit.countText(expected)) {
      return { ok: false, id, error: '写入后页面计数与预期不一致' };
    }
    return { ok: true, id, counter: current.counter, max: current.max };
  }

  /**
   * @param doc 页面文档
   * @param options 可选，测试时注入 { win, setTimer, clearTimer, writeTextarea, settleMs, recheckMs, bridgeTimeoutMs }
   */
  function createFieldIo(doc, options) {
    const opts = options || {};
    const win = opts.win || doc.defaultView || (typeof window !== 'undefined' ? window : null);
    const setTimer = opts.setTimer || setTimeout;
    const clearTimer = opts.clearTimer || clearTimeout;
    const writeTextareaImpl = opts.writeTextarea || writeNative;
    const settleMs = opts.settleMs === undefined ? WRITE_SETTLE_MS : opts.settleMs;
    const recheckMs = opts.recheckMs === undefined ? WRITE_RECHECK_MS : opts.recheckMs;
    const bridgeTimeoutMs = opts.bridgeTimeoutMs === undefined ? BRIDGE_TIMEOUT_MS : opts.bridgeTimeoutMs;

    const pending = new Map(); // requestId -> { resolve, timer }
    const writeSeq = new Map(); // 字段 id -> 最近一次写入的序号
    let seq = 0;

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('message', (event) => {
        if (event.source !== win) return;
        const data = event.data;
        if (!data || data.source !== BRIDGE_SOURCE_MAIN) return;
        const entry = pending.get(data.requestId);
        if (!entry) return;
        pending.delete(data.requestId);
        clearTimer(entry.timer);
        const { source, requestId, ...result } = data;
        entry.resolve(result);
      });
    }

    function askBridge(id, value) {
      return new Promise((resolve) => {
        if (!win || typeof win.postMessage !== 'function') {
          resolve({ ok: false, error: '页面桥接不可用' });
          return;
        }
        seq += 1;
        const requestId = `pk-${Date.now()}-${seq}`;
        const timer = setTimer(() => {
          pending.delete(requestId);
          resolve({ ok: false, error: '页面桥接没有响应，请刷新页面后重试' });
        }, bridgeTimeoutMs);
        pending.set(requestId, { resolve, timer });
        win.postMessage({ source: BRIDGE_SOURCE_ISOLATED, requestId, action: ACTION_WRITE_RICH, id, value }, '*');
      });
    }

    const wait = (ms) => new Promise((resolve) => setTimer(resolve, ms));

    function read(id, options) {
      return Promise.resolve(readField(doc, id, options));
    }

    async function write(id, value, options) {
      const allowHidden = !!(options && options.allowHidden);
      const field = PromptFields.locateField(doc, id);
      const hiddenOk = allowHidden && field.status === 'hidden' && !!field.element;
      if (field.status !== 'ok' && !hiddenOk) return { ok: false, id, error: describeStatus(field) };

      const current = (writeSeq.get(id) || 0) + 1;
      writeSeq.set(id, current);

      let failure = null;
      if (field.kind === 'rich') {
        const ack = await askBridge(id, value);
        if (!ack || !ack.ok) failure = (ack && ack.error) || '页面桥接没有响应，请刷新页面后重试';
      } else {
        failure = writeTextareaImpl(field.element, value);
      }
      if (failure) return { ok: false, id, error: failure };

      await wait(settleMs);
      if (writeSeq.get(id) !== current) return { ok: true, id, superseded: true };

      const first = verify(doc, id, value, options);
      if (first.ok) return first;

      await wait(recheckMs);
      if (writeSeq.get(id) !== current) return { ok: true, id, superseded: true };
      return verify(doc, id, value, options);
    }

    return { read, write };
  }

  const api = { createFieldIo, readField, verify };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptFieldIo = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
