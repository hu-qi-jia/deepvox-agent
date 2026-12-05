// 变量清单的纯函数：规整页面接口返回的清单、和字段里已有的变量合并、按关键字筛选。
// 不碰 DOM，不发请求，node 测试直接用。
//
// 页面接口：POST /api/deepvox/console/v3/agent/variable/query
// 请求体 { usageType: "SCENE_REFERENCE", variableIds: [] }（variableIds 传空也能拿到全部）
// 返回 { code, data: { list: [{ id, code, name, description, valueType, source, scope }] } }

(function (root) {
  'use strict';

  /** 把接口返回的 JSON 规整成 [{ id, name, description }]；丢掉缺 id 或缺名称的项，按 id 去重。 */
  function parseVariableCatalog(json) {
    const list = json && json.data && Array.isArray(json.data.list) ? json.data.list : [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id === null || item.id === undefined ? '' : item.id).trim();
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!/^-?\d+$/.test(id) || !name || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        name,
        description: typeof item.description === 'string' ? item.description.trim() : '',
      });
    }
    return out;
  }

  /**
   * 合并「页面清单」和「字段里已有的变量」，按 id 去重。
   * 清单在前：同一个 id 用清单里的名称（写回后页面按 id 渲染，显示的名称要和页面一致）。
   * 清单里没有、但字段里有的（接口不可用时的退路）跟在后面。
   * 保留说明，弹窗的变量列表要显示它。
   */
  function mergeVariables(fieldVars, catalog) {
    const out = [];
    const seen = new Set();
    for (const source of [catalog, fieldVars]) {
      if (!Array.isArray(source)) continue;
      for (const item of source) {
        if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push({
          id: item.id,
          name: item.name,
          description: typeof item.description === 'string' ? item.description : '',
        });
      }
    }
    return out;
  }

  /** 按名称或说明筛选；关键字为空时返回全部。 */
  function searchVariables(list, query) {
    const items = Array.isArray(list) ? list : [];
    const keyword = String(query === null || query === undefined ? '' : query).trim().toLowerCase();
    if (!keyword) return items.slice();
    return items.filter((item) => `${item.name}\n${item.description || ''}`.toLowerCase().includes(keyword));
  }

  const api = { parseVariableCatalog, mergeVariables, searchVariables };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptVariableCatalog = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
