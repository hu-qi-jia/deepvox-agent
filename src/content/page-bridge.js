// MAIN 世界：读写页面字段状态。
//
// 为什么需要它：找字段的表单 onChange 要读页面脚本挂在 DOM 元素上的 __reactFiber$* 属性，
// 隔离世界读不到，所以这段代码必须运行在页面自己的 JS 环境里。
// 代价：这里拿不到 chrome.* API，配置和模型请求都要交给隔离世界。
//
// 通信：window.postMessage。隔离世界发请求，这里回结果，用 requestId 对应。
// 数据里只有字段 id、文本和状态，不含任何凭据。
//
// 只暴露两个操作：
// - read：读出字段当前值、变量清单、字数上限和页面计数
// - write：把新值交给页面自己的表单 onChange，再读回页面核对是否生效
//
// 写入为什么这样写（见 .agent/research/FINDINGS.md 与 memory/decisions.md）：
// - 富文本编辑器只在挂载时读一次值，外部改值不会反映到编辑器里；直接改它的 DOM 做整段替换
//   会丢同步。所以调用字段组件的 onChange，让页面自己重建编辑器。
// - 文本域是受控组件，用原生 setter + input 事件。

(() => {
  'use strict';

  if (!/^\/deepvox\/agentbot(\/|$)/.test(location.pathname)) return;

  const { BRIDGE_SOURCE_ISOLATED, BRIDGE_SOURCE_MAIN, ACTION_READ, ACTION_WRITE } = PromptMessages;
  const { locateField } = PromptFields;
  const { readEditorValue } = PromptEditorDom;
  const { countText, extractTokenIds } = PromptKit;

  const WRITE_SETTLE_MS = 350; // 写入后等页面重渲染再核对
  const WRITE_RECHECK_MS = 400; // 第一次核对不上时，隔一会儿再核对一次
  const COUNTER_RE = /^\s*(\d+)\s*\/\s*(\d+)\s*$/;
  const GUARD_RE = /\uFEFF/g;

  const writeSeq = new Map(); // 字段 id -> 最近一次写入的序号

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

  function readField(id) {
    const field = locateField(document, id);
    if (field.status !== 'ok') return { ok: false, id, error: describeStatus(field) };

    const counter = readCounter(field);
    const base = {
      ok: true,
      id,
      kind: field.kind,
      counter: counter ? counter.count : null,
      max: counter ? counter.max : null,
    };

    if (field.kind === 'textarea') {
      return { ...base, value: field.element.value, vars: [] };
    }

    const editor = field.element.querySelector('.ql-editor');
    if (!editor) return { ok: false, id, error: '找不到富文本编辑区（.ql-editor）' };
    const { value, vars } = readEditorValue(editor);
    // 值里有标记但 DOM 上没有对应标签时用 id 顶上，保证写回时不会把这个变量变成普通文本。
    for (const tokenId of extractTokenIds(value)) {
      if (!vars.some((item) => item.id === tokenId)) vars.push({ id: tokenId, name: tokenId });
    }
    return { ...base, value, vars };
  }

  /**
   * 从控件外层向上找 React fiber，取出字段组件的 onChange。
   * 只认「onChange 是函数、value 是字符串、id 与字段 id 一致」的组件，避免写错对象。
   */
  function findOnChange(el, id) {
    let node = el.parentElement;
    while (node) {
      const key = Object.keys(node).find(
        (name) => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'),
      );
      if (key) {
        let fiber = node[key];
        let fallback = null;
        while (fiber) {
          const props = fiber.memoizedProps;
          if (props && typeof props.onChange === 'function' && typeof props.value === 'string') {
            if (props.id === id) return props.onChange;
            // 组件没有 id 属性时退而求其次：离控件最近的那个带 onChange + 字符串 value 的组件。
            if (!fallback && (props.id === undefined || props.id === null)) fallback = props.onChange;
          }
          fiber = fiber.return;
        }
        if (fallback) return fallback;
      }
      node = node.parentElement;
    }
    return null;
  }

  function writeRich(field, id, value) {
    const onChange = findOnChange(field.element, id);
    if (!onChange) return { ok: false, id, error: '找不到字段的表单 onChange，页面结构可能已变化' };
    onChange({ target: { value } });
    return null;
  }

  function writeTextarea(field, id, value) {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (!descriptor || typeof descriptor.set !== 'function') {
      return { ok: false, id, error: '浏览器不支持用原生 setter 写入文本域' };
    }
    descriptor.set.call(field.element, value);
    field.element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
    return null;
  }

  /**
   * 写入后读回页面核对。
   * - 内容：保护字符和结尾换行不参与比较（页面会自行规整它们）
   * - 计数：与写入的值按页面公式算出的字数比较
   */
  function verify(id, expected) {
    const current = readField(id);
    if (!current.ok) return { ok: false, id, error: `写入后读不回字段：${current.error}` };

    const normalize = (text) => String(text).replace(GUARD_RE, '').replace(/\n+$/, '');
    if (normalize(current.value) !== normalize(expected)) {
      return { ok: false, id, error: '写入后页面内容与预期不一致', actual: current.value };
    }
    if (current.counter !== null && current.counter !== countText(expected)) {
      return { ok: false, id, error: '写入后页面计数与预期不一致', actual: current.value };
    }
    return { ok: true, id, counter: current.counter, max: current.max };
  }

  function respond(requestId, result) {
    window.postMessage({ source: BRIDGE_SOURCE_MAIN, requestId, ...result }, '*');
  }

  function handleWrite(requestId, id, value) {
    const field = locateField(document, id);
    if (field.status !== 'ok') {
      respond(requestId, { ok: false, id, error: describeStatus(field) });
      return;
    }

    const seq = (writeSeq.get(id) || 0) + 1;
    writeSeq.set(id, seq);

    const failure = field.kind === 'textarea' ? writeTextarea(field, id, value) : writeRich(field, id, value);
    if (failure) {
      respond(requestId, failure);
      return;
    }

    const respondIfCurrent = (result) => {
      // 有更新的写入在路上时，由那次写入负责核对。
      if (writeSeq.get(id) !== seq) {
        respond(requestId, { ok: true, id, superseded: true });
        return;
      }
      respond(requestId, result);
    };

    setTimeout(() => {
      const first = verify(id, value);
      if (first.ok) {
        respondIfCurrent(first);
        return;
      }
      // 页面偶尔渲染得慢：第一次核对不上时再等一会儿复核一次，避免误报。
      setTimeout(() => respondIfCurrent(verify(id, value)), WRITE_RECHECK_MS);
    }, WRITE_SETTLE_MS);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== BRIDGE_SOURCE_ISOLATED || typeof data.requestId !== 'string') return;

    const id = String(data.id || '');
    if (data.action === ACTION_READ) {
      respond(data.requestId, readField(id));
      return;
    }
    if (data.action === ACTION_WRITE) {
      handleWrite(data.requestId, id, data.value === null || data.value === undefined ? '' : String(data.value));
    }
  });
})();
