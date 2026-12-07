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
  const SCENE_DETAIL_API = '/api/deepvox/console/v3/agent/config/scene/detail';
  const SCENE_SAVE_API = '/api/deepvox/console/v3/agent/config/scene/save';
  const CATALOG_TIMEOUT_MS = 3000;
  const API_TIMEOUT_MS = 15000;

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

    function apiUrl(path, params) {
      if (!params) return path;
      const query = Object.keys(params)
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
        .join('&');
      return `${path}?${query}`;
    }

    async function apiFetch(path, options) {
      if (!fetchImpl) throw new Error('当前页面不能发请求');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
      try {
        const response = await fetchImpl(path, { credentials: 'include', ...options, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = await response.json();
        // 页面接口的成功码实测不统一：业务接口用 0，部分接口用 200。
        const code = json ? json.code : undefined;
        const okCode = code === undefined || code === null || code === 0 || code === 200 || code === '0' || code === '200';
        if (!okCode) {
          throw new Error(`接口返回 code ${code}${json.msg || json.message ? `：${json.msg || json.message}` : ''}`);
        }
        return json && json.data !== undefined ? json.data : json;
      } finally {
        clearTimeout(timer);
      }
    }

    /** 场景字段 id → 场景配置里的路径：promptConfig_x → ['promptConfig','x']，其余是顶层。 */
    function fieldPath(id) {
      if (id.indexOf('promptConfig_') === 0) return ['promptConfig', id.slice('promptConfig_'.length)];
      if (id.indexOf('completionConfig_') === 0) return ['completionConfig', id.slice('completionConfig_'.length)];
      return [id];
    }

    function readPath(source, path) {
      const node = readNode(source, path);
      return typeof node === 'string' ? node : '';
    }

    function readNode(source, path) {
      let node = source;
      for (let i = 0; i < path.length; i += 1) {
        if (node === null || node === undefined) return undefined;
        node = node[path[i]];
      }
      return node;
    }

    /** 接口返回的 detail → 15 个字段的展示形态。读场景和写场景后的快照共用。 */
    function sceneFieldsFromDetail(detail, vars) {
      const fields = PromptMcpFields.SCENE_FIELDS.map((field) => {
        const raw = readPath(detail, fieldPath(field.id));
        const text = field.kind === 'rich' ? PromptKit.toDisplay(raw, vars) : raw;
        return {
          id: field.id,
          label: field.label,
          kind: field.kind,
          available: true,
          hidden: false,
          text,
          count: field.kind === 'rich' ? PromptKit.countText(raw) : raw.length,
          max: field.max,
        };
      });
      const criteria = detail.completionConfig && Array.isArray(detail.completionConfig.criteria) ? detail.completionConfig.criteria : [];
      fields.push({
        id: 'completionConfig_criteria',
        label: '完成条件',
        kind: 'list',
        available: true,
        hidden: false,
        text: criteria.map((item) => String(item)).join('\n'),
        count: criteria.length,
        max: null,
      });
      return fields;
    }

    /** 不打开场景，用页面接口读它的完整配置（只读）。raw=true 时附带原始 detail，便于排查接口结构。 */
    async function readSceneApi(name, options) {
      const opts = options || {};
      if (!name) return { ok: false, error: '要指定场景名。' };
      let scene = null;
      try {
        const scenes = await listScenes(robotId());
        scene = scenes.find((item) => item.sceneName === name);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${error && error.message ? error.message : String(error)}` };
      }
      if (!scene) return { ok: false, error: `没有叫「${name}」的场景。` };

      let detail = null;
      try {
        detail = await apiFetch(apiUrl(SCENE_DETAIL_API, { robotId: robotId(), sceneId: scene.sceneId }));
      } catch (error) {
        return { ok: false, error: `场景配置读取失败：${error && error.message ? error.message : String(error)}` };
      }
      if (!detail || typeof detail !== 'object') return { ok: false, error: '场景配置返回格式不对。' };

      const loaded = await catalogSafe();
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);

      const fields = sceneFieldsFromDetail(detail, vars);

      return {
        ok: true,
        robotId: robotId(),
        sceneName: scene.sceneName,
        sceneId: scene.sceneId,
        structure: Object.keys(detail),
        rowVersion: detail.rowVersion,
        fields,
        catalogError: loaded.error,
        ...(opts.includeRaw ? { detail } : {}),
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

    /** 页面变量清单（只读）：写富文本时 {{变量名}} 必须来自这里。 */
    async function listVariables() {
      const loaded = await catalogSafe();
      if (loaded.error) return { ok: false, error: `变量清单读取失败：${loaded.error}` };
      return {
        ok: true,
        variables: loaded.list.map((item) => ({ id: item.id, name: item.name, description: item.description || '' })),
      };
    }

    function cloneJson(value) {
      return JSON.parse(JSON.stringify(value));
    }

    function setPath(target, path, value) {
      let node = target;
      for (let i = 0; i < path.length - 1; i += 1) {
        if (!node[path[i]] || typeof node[path[i]] !== 'object') node[path[i]] = {};
        node = node[path[i]];
      }
      node[path[path.length - 1]] = value;
    }

    async function findScene(name) {
      const scenes = await listScenes(robotId());
      return scenes.find((item) => item.sceneName === name) || null;
    }

    async function loadSceneDetail(sceneId) {
      return apiFetch(apiUrl(SCENE_DETAIL_API, { robotId: robotId(), sceneId }));
    }

    /**
     * 不打开场景，直接把字段写进服务器：从 scene/detail 出发只替换指定字段，
     * POST scene/save（带 rowVersion 防并发），写完再读一遍核对。
     * 校验规则和页面写入一致：未知变量、超限整批拒绝。
     */
    async function writeSceneApi(name, fields) {
      if (!name) return { ok: false, error: '要指定场景名。' };
      const entries = normalizeEntries(fields);
      if (!entries.length) return { ok: false, error: '没有要写入的字段。' };

      let scene = null;
      try {
        scene = await findScene(name);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${error && error.message ? error.message : String(error)}` };
      }
      if (!scene) return { ok: false, error: `没有叫「${name}」的场景。` };

      let detail = null;
      try {
        detail = await loadSceneDetail(scene.sceneId);
      } catch (error) {
        return { ok: false, error: `场景配置读取失败：${error && error.message ? error.message : String(error)}` };
      }
      if (!detail || typeof detail !== 'object') return { ok: false, error: '场景配置返回格式不对。' };

      const loaded = await catalogSafe();
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);
      const snapshot = (source) => ({
        robotId: robotId(),
        sceneName: scene.sceneName,
        sceneId: scene.sceneId,
        rowVersion: source.rowVersion,
        fields: sceneFieldsFromDetail(source, vars),
      });
      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const field = PromptMcpFields.resolveSceneApi(entry.key) || PromptMcpFields.resolve(entry.key, 'scene');
        if (!field) {
          problems.push(`不认识的字段「${entry.key}」`);
          continue;
        }
        const path = fieldPath(field.id);
        const currentRaw = readPath(detail, path);
        let value = entry.text;
        if (field.kind === 'rich') {
          const converted = PromptKit.fromDisplay(value, vars, currentRaw);
          if (converted.unknown.length) {
            const reason = loaded.error ? `变量清单读取失败（${loaded.error}）` : '变量名不在页面清单里';
            problems.push(`${field.label}：${converted.unknown.join('、')} ${reason}`);
            continue;
          }
          value = converted.value;
        }
        if (field.kind === 'list') {
          const items = String(value || '')
            .split(/\r?\n/)
            .map((item) => item.trim())
            .filter(Boolean);
          if (!items.length) {
            problems.push(`${field.label}：至少写一条`);
            continue;
          }
          prepared.push({ field, path, value: items, count: items.length });
          continue;
        }
        const count = field.kind === 'rich' ? PromptKit.countText(value) : String(value).length;
        if (field.max !== null && count > field.max) {
          problems.push(`${field.label}：${count}/${field.max} 超出上限`);
          continue;
        }
        prepared.push({ field, path, value, count });
      }

      if (problems.length) return { ok: false, error: `整批未写入：${problems.join('；')}`, problems };

      const payload = cloneJson(detail);
      delete payload.dbCreateTime;
      delete payload.dbUpdateTime;
      for (const item of prepared) setPath(payload, item.path, item.value);

      let saveResponse = null;
      try {
        saveResponse = await apiFetch(SCENE_SAVE_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        return { ok: false, error: `保存失败：${error && error.message ? error.message : String(error)}` };
      }

      const rowVersion = detail.rowVersion;
      let after = null;
      let verifyError = '';
      try {
        after = await loadSceneDetail(scene.sceneId);
      } catch (error) {
        verifyError = error && error.message ? error.message : String(error);
      }

      const results = prepared.map((item) => ({
        id: item.field.id,
        label: item.field.label,
        count: item.count,
        max: item.field.max,
      }));

      if (!after || typeof after !== 'object') {
        return {
          ok: true,
          written: true,
          verified: false,
          robotId: robotId(),
          sceneName: scene.sceneName,
          sceneId: scene.sceneId,
          rowVersion,
          fields: results,
          before: snapshot(detail),
          saveResponse,
          warning: `已保存，但回读核对失败：${verifyError || '返回格式不对'}`,
        };
      }

      const mismatched = prepared
        .filter((item) => JSON.stringify(readNode(after, item.path)) !== JSON.stringify(item.value))
        .map((item) => item.field.label);
      if (mismatched.length) {
        return {
          ok: false,
          written: true,
          verified: false,
          error: `已提交保存，但回读发现这些字段和写入内容不一致：${mismatched.join('、')}`,
          robotId: robotId(),
          sceneName: scene.sceneName,
          sceneId: scene.sceneId,
          rowVersion,
          rowVersionAfter: after.rowVersion,
          fields: results,
          before: snapshot(detail),
          after: snapshot(after),
        };
      }

      return {
        ok: true,
        written: true,
        verified: true,
        robotId: robotId(),
        sceneName: scene.sceneName,
        sceneId: scene.sceneId,
        rowVersion,
        rowVersionAfter: after.rowVersion,
        fields: results,
        before: snapshot(detail),
        after: snapshot(after),
      };
    }

    function pageInfo() {
      return {
        url: doc.location ? doc.location.href : '',
        title: doc.title || '',
      };
    }

    /**
     * 当前表单是哪一套字段：选中「全局配置」卡片时页面换成 roleAndStyle_* 字段。
     * 用它判断比读卡片文字稳（场景名是用户可改的）。
     */
    function activeTarget() {
      if (typeof doc.getElementById !== 'function') return 'scene';
      return doc.getElementById('roleAndStyle_name') ? 'global' : 'scene';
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

    async function status(options) {
      const opts = options || {};
      let info;
      if (opts.light) {
        const name = sceneName();
        info = {
          robotId: robotId(),
          sceneName: name,
          sceneId: null,
          scenes: [],
          warning: name ? '' : '没找到当前场景。请切到左侧「流程」页签，并在右侧选中一个场景。',
        };
      } else {
        info = await sceneInfo();
      }
      const target = activeTarget();
      const fields = PromptMcpFields.tableFor(target).map((field) => {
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
      return { ok: true, target, ...info, page: pageInfo(), fields };
    }

    async function readAll() {
      const info = await sceneInfo();
      const target = activeTarget();
      const fields = [];
      let catalog = null;
      let catalogError = null;

      for (const field of PromptMcpFields.tableFor(target)) {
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

      return { ok: true, target, ...info, page: pageInfo(), fields, catalogError };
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

      const target = activeTarget();
      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const field = PromptMcpFields.resolve(entry.key, target);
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
        if (field.max !== null && count > field.max) {
          problems.push(`${field.label}：${count}/${field.max} 超出上限`);
          continue;
        }
        prepared.push({ field, value, count });
      }

      if (problems.length) return { ok: false, error: `整批未写入：${problems.join('；')}`, problems, target };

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

      if (failures.length) return { ok: false, error: failures.join('；'), results, target };
      return { ok: true, results, target };
    }

    /** 页面自己的「保存」按钮：可见、没禁用、文字含「保存」且不是「保存草稿」之类。 */
    function saveButtonCandidates() {
      if (typeof doc.querySelectorAll !== 'function') return [];
      const nodes = doc.querySelectorAll('button, [role="button"], .ant-btn');
      const candidates = [];
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        const text = String((el && el.textContent) || '').replace(/\s+/g, '');
        if (!text || text.indexOf('保存') < 0 || text.indexOf('草稿') >= 0) continue;
        if (text.length > 6) continue;
        const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        candidates.push({
          el,
          text,
          visible: !!rect && rect.width > 0 && rect.height > 0,
          disabled: !!el.disabled,
        });
      }
      return candidates;
    }

    function bestSaveButton(candidates) {
      const usable = candidates.filter((item) => item.visible && !item.disabled);
      if (!usable.length) return null;
      usable.sort((a, b) => {
        const exact = (item) => (item.text === '保存' ? 0 : 1);
        return exact(a) - exact(b) || a.text.length - b.text.length;
      });
      return usable[0];
    }

    /** 写入页面表单后，自动点页面自己的「保存」；dryRun 只报告找到的按钮，不点。 */
    async function savePage(options) {
      const candidates = saveButtonCandidates();
      if (options && options.dryRun) {
        return {
          ok: true,
          dryRun: true,
          buttons: candidates.map((item) => ({ text: item.text, visible: item.visible, disabled: item.disabled })),
        };
      }
      const picked = bestSaveButton(candidates);
      if (!picked) {
        const seen = candidates.map((item) => item.text).join('、') || '无';
        return { ok: false, error: `页面上没找到可点的「保存」按钮（看到的：${seen}）` };
      }
      try {
        picked.el.click();
      } catch (error) {
        return { ok: false, error: `点保存按钮失败：${error && error.message ? error.message : String(error)}` };
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { ok: true, label: picked.text, page: pageInfo() };
    }

    async function call(method, params) {
      const args = params || {};
      switch (method) {
        case 'status':
          return status(args);
        case 'read_all':
          return readAll();
        case 'scan_fields':
          return scanFields();
        case 'list_variables':
          return listVariables();
        case 'read_scene':
          return readSceneApi(args.scene, { includeRaw: args.raw === true });
        case 'write_scene':
          return writeSceneApi(args.scene, args.fields);
        case 'write_fields':
          return writeFields(args.fields);
        case 'save_page':
          return savePage(args);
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
