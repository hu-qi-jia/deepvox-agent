// MAIN 世界：把新值交给富文本字段组件自己的 onChange。
//
// 为什么需要它：找字段的 onChange 要读页面脚本挂在 DOM 元素上的 __reactFiber$* 属性，
// 隔离世界读不到，所以这一步必须运行在页面自己的 JS 环境里。
// 页面只在挂载时读一次值，外部改值反映不到编辑器里；直接改编辑器的 DOM 做整段替换会丢同步。
// 所以调用字段组件的 onChange，让页面自己重建编辑器（见 .agent/research/FINDINGS.md）。
//
// 这个文件必须自包含，不能用 src/lib/ 下的脚本：Chrome 对同一个脚本文件在一个文档里只注入一次，
// 两个世界的内容脚本清单都列它的话，MAIN 世界拿不到（见 memory/pitfalls.md）。
// 下面的协议常量与 src/lib/messages.js 保持一致，有测试核对。
//
// 通信：window.postMessage。
// - 隔离世界发 { source: 'prompt-kit:isolated', requestId, action: 'write-rich', id, value }
// - 这里回 { source: 'prompt-kit:main', requestId, ok, id, error? }
// 写完是否生效由隔离世界读 DOM 核对，这里只负责「有没有把值交出去」。

(() => {
  'use strict';

  const SOURCE_ISOLATED = 'prompt-kit:isolated';
  const SOURCE_MAIN = 'prompt-kit:main';
  const ACTION_WRITE_RICH = 'write-rich';

  /**
   * 从控件外层向上找 React fiber，取出字段组件的 onChange。
   * 优先认 id 与字段 id 一致的组件；组件没有 id 属性时退而求其次取最近的那个。
   * 空字段的 value 可能是 undefined，所以按 id 命中时不看 value 类型。
   */
  function findOnChange(el, id) {
    let node = el;
    while (node) {
      const key = Object.keys(node).find(
        (name) => name.startsWith('__reactFiber$') || name.startsWith('__reactInternalInstance$'),
      );
      if (key) {
        let fiber = node[key];
        let fallback = null;
        while (fiber) {
          const props = fiber.memoizedProps;
          if (props && typeof props.onChange === 'function') {
            if (props.id === id) return props.onChange;
            if (!fallback && (props.id === undefined || props.id === null)) {
              const value = props.value;
              if (typeof value === 'string' || value === undefined) fallback = props.onChange;
            }
          }
          fiber = fiber.return;
        }
        if (fallback) return fallback;
      }
      node = node.parentElement;
    }
    return null;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    // 这个脚本在 /deepvox 的所有页面都会注入（等页内路由进入配置页），只响应配置页上的消息。
    if (!/^\/deepvox\/agentbot(\/|$)/.test(location.pathname)) return;
    const data = event.data;
    if (!data || data.source !== SOURCE_ISOLATED || typeof data.requestId !== 'string') return;
    if (data.action !== ACTION_WRITE_RICH) return;

    const id = String(data.id || '');
    const el = document.getElementById(id);
    const onChange = el && el.querySelector('.ql-editor') ? findOnChange(el, id) : null;
    if (!onChange) {
      window.postMessage(
        { source: SOURCE_MAIN, requestId: data.requestId, ok: false, id, error: '找不到字段的表单 onChange，页面结构可能已变化' },
        '*',
      );
      return;
    }

    onChange({ target: { value: data.value === null || data.value === undefined ? '' : String(data.value) } });
    window.postMessage({ source: SOURCE_MAIN, requestId: data.requestId, ok: true, id }, '*');
  });
})();
