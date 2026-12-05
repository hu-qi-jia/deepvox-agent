// 隔离世界：从页面自己的接口读变量清单（弹窗里「插入变量」用）。
//
// 为什么直接请求页面接口：清单是页面的数据，同源请求带上登录态即可；
// 写回仍然走字段自己的 onChange，页面会把它渲染成和它自己插入的变量一样的元素。

(function (root) {
  'use strict';

  const ENDPOINT = '/api/deepvox/console/v3/agent/variable/query';
  const DEFAULT_TIMEOUT_MS = 2500;

  /**
   * @param doc 页面文档
   * @param options { fetchImpl?, timeoutMs? } 测试时注入
   */
  function createVariableCatalog(doc, options = {}) {
    const win = doc.defaultView;
    const fetchImpl =
      options.fetchImpl || (win && typeof win.fetch === 'function' ? win.fetch.bind(win) : null);
    const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;

    /** @returns {Promise<Array<{id, name, description}>>} 失败时抛错，由调用方决定退路 */
    async function list() {
      if (!fetchImpl) throw new Error('当前环境不能发请求');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetchImpl(ENDPOINT, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ usageType: 'SCENE_REFERENCE', variableIds: [] }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new Error(`变量清单接口返回 HTTP ${response.status}`);
      return PromptVariableCatalog.parseVariableCatalog(await response.json());
    }

    return { list, ENDPOINT };
  }

  const api = { ENDPOINT, DEFAULT_TIMEOUT_MS, createVariableCatalog };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptVariableCatalogClient = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
