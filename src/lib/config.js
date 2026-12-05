// 配置：默认值 + chrome.storage.local 读写封装。只在隔离世界和扩展页面里用。
//
// 存储位置：chrome.storage.local 的 promptKit.config 键，值形如
//   { enabled: true,
//     fields: ['promptConfig_processFlow', 'promptConfig_knowledge'],
//     useModel: false,
//     model: { baseUrl: '', apiKey: '', model: '' } }   // model 三个字段打开 useModel 才用到
//
// 分两层：
// - 纯函数 normalizeConfig / mergeConfig：不碰 chrome，node 测试直接用
// - createConfigStore(area)：把 chrome.storage.local（或测试里的假实现）包成 load / save / onChange
//
// 约定：
// - 读出来的配置永远是规整过的（类型正确、字段去重、URL 去掉尾部斜杠），调用方不用再校验
// - apiKey 是敏感信息：不打日志，不放进任何错误信息或上报内容里

(function (root) {
  'use strict';

  const STORAGE_KEY = 'promptKit.config';

  const DEFAULT_FIELDS = Object.freeze(['promptConfig_processFlow', 'promptConfig_knowledge']);

  /** 模型的思考强度：off 关掉思考，low 是最低档。 */
  const MODEL_EFFORTS = Object.freeze(['off', 'low', 'medium', 'high']);

  const DEFAULT_CONFIG = Object.freeze({
    enabled: true,
    fields: DEFAULT_FIELDS,
    // 一键结构化默认在本地排版（瞬间完成）；打开才走模型（较慢）。
    useModel: false,
    model: Object.freeze({ baseUrl: '', apiKey: '', model: '', effort: 'low' }),
  });

  const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

  function normalizeFields(value) {
    if (!Array.isArray(value)) return DEFAULT_FIELDS.slice();
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  }

  function normalizeModel(value) {
    const src = isPlainObject(value) ? value : {};
    const text = (key) => (typeof src[key] === 'string' ? src[key].trim() : '');
    return {
      baseUrl: text('baseUrl').replace(/\/+$/, ''),
      apiKey: text('apiKey'),
      model: text('model'),
      // 默认最低档；不认识的写法回落到 low。
      effort: MODEL_EFFORTS.includes(src.effort) ? src.effort : 'low',
    };
  }

  /** 把任意来源的值规整成合法配置。 */
  function normalizeConfig(raw) {
    const src = isPlainObject(raw) ? raw : {};
    return {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_CONFIG.enabled,
      fields: normalizeFields(src.fields),
      useModel: typeof src.useModel === 'boolean' ? src.useModel : DEFAULT_CONFIG.useModel,
      model: normalizeModel(src.model),
    };
  }

  /** 在 current 之上应用 patch，只覆盖 patch 里给了值的项。 */
  function mergeConfig(current, patch) {
    const base = normalizeConfig(current);
    const p = isPlainObject(patch) ? patch : {};
    const model = { ...base.model };
    if (isPlainObject(p.model)) {
      for (const key of Object.keys(model)) {
        if (p.model[key] !== undefined) model[key] = p.model[key];
      }
    }
    return normalizeConfig({
      enabled: p.enabled !== undefined ? p.enabled : base.enabled,
      fields: p.fields !== undefined ? p.fields : base.fields,
      useModel: p.useModel !== undefined ? p.useModel : base.useModel,
      model,
    });
  }

  /**
   * @param area 形如 chrome.storage.local：get(key) / set(items) 返回 Promise，onChanged 可增删监听
   */
  function createConfigStore(area) {
    if (!area || typeof area.get !== 'function' || typeof area.set !== 'function' || !area.onChanged) {
      throw new TypeError('createConfigStore(area) 需要带 get / set / onChanged 的 storage area');
    }

    async function load() {
      const result = await area.get(STORAGE_KEY);
      return normalizeConfig(result ? result[STORAGE_KEY] : undefined);
    }

    async function save(patch) {
      const next = mergeConfig(await load(), patch);
      await area.set({ [STORAGE_KEY]: next });
      return next;
    }

    function onChange(callback) {
      if (typeof callback !== 'function') return () => {};
      const listener = (changes) => {
        if (changes && Object.prototype.hasOwnProperty.call(changes, STORAGE_KEY)) {
          callback(normalizeConfig(changes[STORAGE_KEY].newValue));
        }
      };
      area.onChanged.addListener(listener);
      return () => area.onChanged.removeListener(listener);
    }

    return { load, save, onChange };
  }

  let store = null;

  /** 懒创建单例。MAIN 世界和 node 里没有 chrome.storage，调用会抛错。 */
  function getStore() {
    if (!store) {
      const area = typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null;
      if (!area) {
        throw new Error('当前环境没有 chrome.storage.local（配置只能在隔离世界或扩展页面里读）');
      }
      store = createConfigStore(area);
    }
    return store;
  }

  const api = {
    STORAGE_KEY,
    MODEL_EFFORTS,
    DEFAULT_CONFIG,
    normalizeConfig,
    mergeConfig,
    createConfigStore,
    getStore,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptConfig = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
