// 内容脚本的启动时机：登录后通常先落在机器人列表等 /deepvox/* 页面，再通过页内路由
// （history.pushState / replaceState）进入 /deepvox/agentbot。浏览器只在完整加载文档时注入
// manifest 里的 content_scripts，页内路由不会重新注入，所以内容脚本在所有 /deepvox 页面加载，
// 等路径变成 agentbot 后再初始化；否则进配置页时要刷新一次才能连上。
//
// 不碰 DOM、不碰 chrome.*：内容脚本和 node 测试共用。

(function (root) {
  'use strict';

  const AGENTBOT_PATH = /^\/deepvox\/agentbot(\/|$)/;
  const CHECK_INTERVAL_MS = 300;

  function isAgentbotPath(pathname) {
    return AGENTBOT_PATH.test(String(pathname === null || pathname === undefined ? '' : pathname));
  }

  /**
   * 路径已经是 agentbot 就立刻回调；否则等它变成 agentbot 再回调，只回调一次。
   * pushState / replaceState 不发 popstate，所以除 popstate / hashchange 外还轮询兜底。
   * @param callback 进入 agentbot 路径时调用
   * @param env 可选，测试时注入 { window, location, setInterval, clearInterval }
   * @returns 取消等待的函数
   */
  function whenAgentbot(callback, env) {
    const opts = env || {};
    const win = opts.window || window;
    const loc = opts.location || location;
    const setTimer = opts.setInterval || setInterval;
    const clearTimer = opts.clearInterval || clearInterval;
    let timer = null;
    let finished = false;

    function stop() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('popstate', check);
        win.removeEventListener('hashchange', check);
      }
    }

    function check() {
      if (finished || !isAgentbotPath(loc.pathname)) return;
      finished = true;
      stop();
      callback();
    }

    if (isAgentbotPath(loc.pathname)) {
      callback();
      return () => {};
    }
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('popstate', check);
      win.addEventListener('hashchange', check);
    }
    timer = setTimer(check, CHECK_INTERVAL_MS);
    return () => {
      finished = true;
      stop();
    };
  }

  const api = { AGENTBOT_PATH, CHECK_INTERVAL_MS, isAgentbotPath, whenAgentbot };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptRouteWait = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
