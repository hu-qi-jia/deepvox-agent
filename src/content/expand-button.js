// 「展开」按钮：在白名单字段的标签行挂一个按钮，点击后发出 prompt-kit:expand 事件。
//
// 设计要点：
// - 按钮放在 Shadow DOM 里，页面的样式进不来，我们的样式也出不去；宿主元素挂在字段的
//   标签行（.ant-form-item-label）末尾，所以位置跟着页面布局走，不用自己算坐标。
// - 页面是 React 渲染的，可能随时把我们的宿主节点移除，也可能把面板折叠 / 展开。
//   所以用 MutationObserver 监听页面变化，防抖后重新对齐：缺了就补，多了就删，
//   位置不对就挪，字段不可见（面板没展开）就不挂。
// - 不直接改页面的业务状态，只往页面上加一个按钮；弹窗由 T5 监听 prompt-kit:expand 打开。

(function (root) {
  'use strict';

  const HOST_CLASS = 'prompt-kit-expand-host';
  const EXPAND_EVENT = 'prompt-kit:expand';
  const SYNC_DELAY_MS = 80;

  const HOST_STYLE_LABEL = 'display:inline-flex;align-items:center;margin-left:8px;vertical-align:middle;';
  const HOST_STYLE_ABOVE = 'display:flex;margin-bottom:4px;';

  // Claude Code 桌面端那种小按钮的形态：细描边、小圆角、克制的灰字，悬停时加深；
  // 色调是中性的黑白灰，配色跟随系统浅色 / 深色外观。
  const SHADOW_CSS = `
    :host { all: initial; }
    button {
      all: unset;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 22px;
      padding: 0 8px 0 6px;
      border: 1px solid rgba(0, 0, 0, .14);
      border-radius: 5px;
      background: #FFF;
      color: #5F5F5F;
      font: 500 12px/1 -apple-system, "SF Pro Text", "PingFang SC", "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
    }
    button:hover { color: #1A1A1A; border-color: rgba(0, 0, 0, .3); background: #F5F5F5; }
    button:active { background: #EAEAEA; }
    button:focus-visible { outline: 2px solid #2F6FED; outline-offset: 1px; }
    @media (prefers-color-scheme: dark) {
      button { background: #252525; border-color: rgba(255, 255, 255, .14); color: #A0A0A0; }
      button:hover { color: #EDEDED; border-color: rgba(255, 255, 255, .28); background: #2E2E2E; }
      button:active { background: #383838; }
    }
    @media (prefers-reduced-motion: reduce) { button { transition: none; } }
    svg { width: 12px; height: 12px; flex: none; }
  `;

  // 「四角展开」图标（使用者提供的图形），用 currentColor 跟着按钮颜色走。
  // 原图的图形只占 1024 视图框的中间约六成，这里裁掉四周空白，小尺寸下才看得清。
  const ICON_VIEW_BOX = '225 170 630 684';
  const ICON_PATH =
    'M788.701405 407.385946V249.081081a13.837838 13.837838 0 0 0-13.837837-13.837838h-166.330811v-55.351351h166.330811a69.189189 69.189189 0 0 1 69.189189 69.189189v158.304865h-55.351352zM235.298595 616.614054V774.918919a13.837838 13.837838 0 0 0 13.837837 13.837838h166.330811v55.351351h-166.330811a69.189189 69.189189 0 0 1-69.189189-69.189189V616.614054h55.351352zM235.298595 407.385946V249.081081a13.837838 13.837838 0 0 1 13.837837-13.837838h166.330811v-55.351351h-166.330811a69.189189 69.189189 0 0 0-69.189189 69.189189v158.304865h55.351352zM788.687568 616.614054V774.918919a13.837838 13.837838 0 0 1-13.837838 13.837838h-166.330811v55.351351h166.330811a69.189189 69.189189 0 0 0 69.189189-69.189189V616.614054h-55.351351z';

  function createIcon(doc) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(NS, 'svg');
    for (const [name, value] of Object.entries({
      viewBox: ICON_VIEW_BOX,
      fill: 'none',
      'aria-hidden': 'true',
    })) {
      svg.setAttribute(name, value);
    }
    const path = doc.createElementNS(NS, 'path');
    path.setAttribute('d', ICON_PATH);
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  /**
   * 把按钮的垂直中线对到标签文字的中线。不同字体、缩放、行高下，光靠
   * vertical-align: middle 会差 1 ~ 3px，这里量一次再补上。
   */
  function alignToLabel(host, mount) {
    if (!mount || mount.mode !== 'label') return;
    const doc = host.ownerDocument;
    const win = doc && doc.defaultView;
    const run = () => {
      if (!host.isConnected || typeof mount.target.querySelector !== 'function') return;
      const label = mount.target.querySelector('label');
      if (!label || typeof label.getBoundingClientRect !== 'function') return;
      const labelRect = label.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      if (!labelRect.height || !hostRect.height) return;
      const dy = labelRect.top + labelRect.height / 2 - (hostRect.top + hostRect.height / 2);
      host.style.transform = Math.abs(dy) >= 0.5 ? `translateY(${Math.round(dy * 100) / 100}px)` : '';
    };
    if (win && typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(run);
    else run();
  }

  /** mode：'label' 挂在标签行末尾；'above' 字段没有标签行时挂在控件区最前面。 */
  function createButton(doc, id, mode) {
    const host = doc.createElement('span');
    host.className = HOST_CLASS;
    host.setAttribute('data-prompt-kit-field', id);
    host.style.cssText = mode === 'label' ? HOST_STYLE_LABEL : HOST_STYLE_ABOVE;

    const shadow = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = SHADOW_CSS;

    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('title', '展开查看全部内容');
    button.setAttribute('aria-label', '展开查看全部内容');
    button.appendChild(createIcon(doc));
    button.appendChild(doc.createTextNode('展开'));
    button.addEventListener('click', () => {
      host.dispatchEvent(new CustomEvent(EXPAND_EVENT, { detail: { id }, bubbles: true, composed: true }));
    });

    shadow.appendChild(style);
    shadow.appendChild(button);
    return host;
  }

  function findMount(field) {
    const item = field.formItem;
    if (!item || typeof item.querySelector !== 'function') return null;
    const labelCol = item.querySelector('.ant-form-item-label');
    if (labelCol) return { target: labelCol, mode: 'label' };
    const content = item.querySelector('.ant-form-item-control-input-content');
    if (content) return { target: content, mode: 'above' };
    return null;
  }

  /**
   * @param doc 页面文档
   * @param env 可选，测试时注入 { MutationObserver, setTimeout, clearTimeout }
   */
  function createExpandButtons(doc, env) {
    const setTimer = (env && env.setTimeout) || setTimeout;
    const clearTimer = (env && env.clearTimeout) || clearTimeout;

    const hosts = new Map(); // 字段 id -> 宿主元素
    let config = { enabled: false, fields: [] };
    let observer = null;
    let timer = null;

    function removeHost(id) {
      const host = hosts.get(id);
      if (!host) return;
      host.remove();
      hosts.delete(id);
    }

    /** 把页面上的按钮对齐到当前配置和页面状态。 */
    function sync() {
      timer = null;
      const wanted = config.enabled ? config.fields : [];

      for (const id of [...hosts.keys()]) {
        if (!wanted.includes(id)) removeHost(id);
      }

      for (const id of wanted) {
        const field = PromptFields.locateField(doc, id);
        const mount = field.status === 'ok' ? findMount(field) : null;
        const host = hosts.get(id);

        if (!mount) {
          if (host) removeHost(id);
          continue;
        }
        if (host && host.isConnected && mount.target.contains(host)) continue;

        if (host) removeHost(id);
        const next = createButton(doc, id, mount.mode);
        if (mount.mode === 'label') {
          mount.target.appendChild(next);
          alignToLabel(next, mount);
        } else {
          mount.target.insertBefore(next, mount.target.firstChild || null);
        }
        hosts.set(id, next);
      }
    }

    function schedule() {
      if (timer !== null) return;
      timer = setTimer(sync, SYNC_DELAY_MS);
    }

    function setConfig(next) {
      config = {
        enabled: !!(next && next.enabled),
        fields: next && Array.isArray(next.fields) ? next.fields.slice() : [],
      };
      sync();
    }

    function start() {
      if (observer) return;
      const ObserverImpl =
        (env && env.MutationObserver) || (typeof MutationObserver === 'function' ? MutationObserver : null);
      if (!ObserverImpl) {
        sync();
        return;
      }
      observer = new ObserverImpl(schedule);
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden'],
      });
      sync();
    }

    function destroy() {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      for (const id of [...hosts.keys()]) removeHost(id);
    }

    return { setConfig, start, destroy, sync };
  }

  const api = { HOST_CLASS, EXPAND_EVENT, SYNC_DELAY_MS, createExpandButtons };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptExpandButtons = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
