// 隔离世界：Claude Code 通过 MCP 操作当前场景文本字段的实现。
//
// 调用链：Claude Code → tools/mcp-server.mjs → WebSocket → 扩展后台 → 内容脚本（这里）→ 页面。
// 本文件只认「方法名 + 参数」，返回可以 JSON 序列化的结果；不碰 UI，也不写文件。
//
// 约定：
// - 只操作当前打开的场景；场景名从右侧场景卡片里选中那张读出来
// - 隐藏页签里的字段照常读写（所有面板同时挂载，只是 display:none）
// - 富文本字段里的变量写成 {{变量名}}；变量名不在页面清单里就拒绝，避免变成普通文本
// - 每个字段写入前按页面自己的上限校验

(function (root) {
  'use strict';

  const HIDDEN = Object.freeze({ allowHidden: true });
  const SCENE_API = '/api/deepvox/console/v3/agent/config/scene/list';
  const CATALOG_TIMEOUT_MS = 3000;

  function createMcpTools(options) {
    const opts = options || {};
    const doc = opts.doc;
    const fieldIo = opts.fieldIo;
    const fetchImpl =
      opts.fetchImpl ||
      (doc.defaultView && typeof doc.defaultView.fetch === 'function' ? doc.defaultView.fetch.bind(doc.defaultView) : null);

    function robotId() {
      try {
        return new URL(doc.location.href).searchParams.get('id') || '';
      } catch (error) {
        return '';
      }
    }

    /** 当前选中的场景名：右侧场景列表里带 border-blue-400 + bg-blue-50 的那张卡片。 */
    function sceneName() {
      if (typeof doc.querySelectorAll !== 'function') return '';
      const nodes = doc.querySelectorAll('.border-blue-400');
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (!node.classList || !node.classList.contains('bg-blue-50')) continue;
        const span = typeof node.querySelector === 'function' ? node.querySelector('span.font-medium') : null;
        const text = span ? String(span.textContent || '').trim() : '';
        if (text) return text;
      }
      return '';
    }

    async function listScenes(id) {
      if (!fetchImpl || !id) return [];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CATALOG_TIMEOUT_MS);
      try {
        const response = await fetchImpl(`${SCENE_API}?robotId=${encodeURIComponent(id)}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        const list = json && Array.isArray(json.data) ? json.data : [];
        return list
          .filter((item) => item && item.sceneId !== undefined && item.sceneName)
          .map((item) => ({ sceneId: item.sceneId, sceneName: item.sceneName, enabled: item.enabled !== 0 }));
      } finally {
        clearTimeout(timer);
      }
    }

    async function sceneInfo() {
      const id = robotId();
      const name = sceneName();
      let scenes = [];
      let warning = '';
      try {
        scenes = await listScenes(id);
      } catch (error) {
        warning = `场景列表读取失败：${error && error.message ? error.message : String(error)}`;
      }
      const found = name ? scenes.find((item) => item.sceneName === name) : null;
      if (!name) {
        warning = '没找到当前场景。请切到左侧「流程」页签，并在右侧选中一个场景。';
      }
      return {
        robotId: id,
        sceneName: name,
        sceneId: found ? found.sceneId : null,
        scenes,
        warning,
      };
    }

    async function catalogSafe() {
      try {
        const list = await PromptVariableCatalogClient.createVariableCatalog(doc).list();
        return { list: Array.isArray(list) ? list : [], error: null };
      } catch (error) {
        return { list: [], error: error && error.message ? error.message : String(error) };
      }
    }

    function pageInfo() {
      return {
        url: doc.location ? doc.location.href : '',
        title: doc.title || '',
      };
    }

    function describeControl(el, isEditor) {
      const item = el && typeof el.closest === 'function' ? el.closest('.ant-form-item') : null;
      const labelNode = item && typeof item.querySelector === 'function' ? item.querySelector('.ant-form-item-label') : null;
      const label = labelNode ? String(labelNode.textContent || '').replace(/[\s:：]+$/, '').trim() : '';
      const rect = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
      const editor = isEditor && typeof el.querySelector === 'function' ? el.querySelector('.ql-editor') : null;
      const value = isEditor
        ? String((editor && editor.innerText) || '')
        : String(el && el.value !== undefined ? el.value : '');
      const tag = String((el && el.tagName) || '').toLowerCase();
      return {
        id: (el && el.id) || '',
        tag,
        kind: isEditor ? 'rich' : tag === 'input' ? 'input' : 'textarea',
        label,
        maxLength: el && Number(el.maxLength) > 0 ? Number(el.maxLength) : null,
        visible: !!rect && rect.width > 0 && rect.height > 0,
        length: value.length,
      };
    }

    /** 列出页面上所有带 id 的可填控件，用来发现 14 个场景字段以外的字段。 */
    function scanFields() {
      const fields = [];
      if (typeof doc.querySelectorAll === 'function') {
        const controls = doc.querySelectorAll('input, textarea');
        for (let i = 0; i < controls.length; i += 1) {
          const el = controls[i];
          const type = String((el && el.type) || '').toLowerCase();
          if (!el || !el.id) continue;
          if (type === 'hidden' || type === 'checkbox' || type === 'radio' || type === 'file') continue;
          fields.push(describeControl(el, false));
        }
        const editors = doc.querySelectorAll('.ql-editor');
        for (let i = 0; i < editors.length; i += 1) {
          const root = editors[i] && typeof editors[i].closest === 'function' ? editors[i].closest('[id]') : null;
          if (root && root.id) fields.push(describeControl(root, true));
        }
      }
      return { ok: true, robotId: robotId(), sceneName: sceneName(), page: pageInfo(), fields };
    }

    async function status() {      const info = await sceneInfo();
      const fields = PromptMcpFields.FIELDS.map((field) => {
        const read = PromptFieldIo.readField(doc, field.id, HIDDEN);
        return {
          id: field.id,
          label: field.label,
          kind: field.kind,
          available: read.ok,
          hidden: !!read.hidden,
          count: read.ok ? read.counter : null,
          max: field.max,
          reason: read.ok ? '' : read.error,
        };
      });
      return { ok: true, ...info, page: pageInfo(), fields };
    }

    async function readAll() {
      const info = await sceneInfo();
      const fields = [];
      let catalog = null;
      let catalogError = null;

      for (const field of PromptMcpFields.FIELDS) {
        const result = await fieldIo.read(field.id, HIDDEN);
        if (!result.ok) {
          fields.push({ id: field.id, label: field.label, available: false, error: result.error });
          continue;
        }
        let text = result.value;
        let variables = [];
        if (field.kind === 'rich') {
          if (!catalog) {
            const loaded = await catalogSafe();
            catalog = loaded.list;
            catalogError = loaded.error;
          }
          const vars = PromptVariableCatalog.mergeVariables(result.vars, catalog);
          text = PromptKit.toDisplay(result.value, vars);
          variables = vars.filter((item) => result.vars.some((fieldVar) => fieldVar.id === item.id));
        }
        fields.push({
          id: field.id,
          label: field.label,
          kind: field.kind,
          available: true,
          hidden: !!result.hidden,
          text,
          count: result.counter,
          max: field.max,
          variables,
        });
      }

      return { ok: true, ...info, page: pageInfo(), fields, catalogError };
    }

    function normalizeEntries(fields) {
      if (Array.isArray(fields)) {
        return fields.map((item) => ({
          key: item && (item.key || item.id || item.field || item.label),
          text: item && typeof item.text === 'string' ? item.text : '',
        }));
      }
      if (fields && typeof fields === 'object') {
        return Object.keys(fields).map((key) => ({ key, text: String(fields[key] === null || fields[key] === undefined ? '' : fields[key]) }));
      }
      return [];
    }

    /** 先全部校验（变量、上限），都通过才逐个写，避免写到一半停下。 */
    async function writeFields(fields) {
      if (!sceneName()) {
        return { ok: false, error: '没有识别到当前场景。请切到左侧「流程」页签，并在右侧选中一个场景。' };
      }
      const entries = normalizeEntries(fields);
      if (!entries.length) return { ok: false, error: '没有要写入的字段。' };

      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const field = PromptMcpFields.resolve(entry.key);
        if (!field) {
          problems.push(`不认识的字段「${entry.key}」`);
          continue;
        }
        const current = await fieldIo.read(field.id, HIDDEN);
        if (!current.ok) {
          problems.push(`${field.label}：${current.error}`);
          continue;
        }

        let value = entry.text;
        if (field.kind === 'rich') {
          const loaded = await catalogSafe();
          const vars = PromptVariableCatalog.mergeVariables(current.vars, loaded.list);
          const converted = PromptKit.fromDisplay(value, vars, current.value);
          if (converted.unknown.length) {
            problems.push(`${field.label}：变量名 ${converted.unknown.join('、')} 不在页面清单里`);
            continue;
          }
          value = converted.value;
        }

        const count = field.kind === 'rich' ? PromptKit.countText(value) : String(value).length;
        if (count > field.max) {
          problems.push(`${field.label}：${count}/${field.max} 超出上限`);
          continue;
        }
        prepared.push({ field, value, count });
      }

      if (problems.length) return { ok: false, error: problems.join('；'), problems };

      const results = [];
      const failures = [];
      for (const item of prepared) {
        const written = await fieldIo.write(item.field.id, item.value, HIDDEN);
        if (!written.ok) {
          failures.push(`${item.field.label}：${written.error}`);
          continue;
        }
        results.push({
          id: item.field.id,
          label: item.field.label,
          count: written.counter === null || written.counter === undefined ? item.count : written.counter,
          max: item.field.max,
        });
      }

      if (failures.length) return { ok: false, error: failures.join('；'), results };
      return { ok: true, results };
    }

    async function call(method, params) {
      const args = params || {};
      switch (method) {
        case 'status':
          return status();
        case 'read_all':
          return readAll();
        case 'scan_fields':
          return scanFields();
        case 'write_fields':
          return writeFields(args.fields);
        case 'list_scenes': {
          const info = await sceneInfo();
          return { ok: true, ...info };
        }
        default:
          return { ok: false, error: `不认识的方法：${method}` };
      }
    }

    return { call, status };
  }

  const api = { createMcpTools, SCENE_API };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptMcpTools = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
