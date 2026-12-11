// 隔离世界：Claude Code 通过 MCP 操作当前场景字段的实现。
//
// 调用链：Claude Code → tools/mcp-server.mjs → WebSocket → 扩展后台 → 内容脚本（这里）→ 页面。
// 本文件只认「方法名 + 参数」，返回可以 JSON 序列化的结果；不碰 UI，也不写文件。
//
// 约定：
// - 只操作当前打开的场景；场景名从右侧场景卡片里选中那张读出来
// - 隐藏页签里的字段照常读写（所有面板同时挂载，只是 display:none）
// - 富文本字段里的变量写成 {{变量名}}；变量名不在页面清单里就拒绝，避免变成普通文本
// - 每个字段写入前按页面自己的上限校验
// - 标签 / 列表类字段（完成条件、场景红线、转人工条件、全局红线、意图调教）只走接口：
//   场景用 scene/detail + scene/save，全局用 global/detail + global/save，不模拟页面上的「添加」

(function (root) {
  'use strict';

  const HIDDEN = Object.freeze({ allowHidden: true });
  const SCENE_API = '/api/deepvox/console/v3/agent/config/scene/list';
  const SCENE_DETAIL_API = '/api/deepvox/console/v3/agent/config/scene/detail';
  const SCENE_SAVE_API = '/api/deepvox/console/v3/agent/config/scene/save';
  const SCENE_CREATE_API = '/api/deepvox/console/v3/agent/config/scene/create';
  const SCENE_DELETE_API = '/api/deepvox/console/v3/agent/config/scene/delete';
  const GLOBAL_DETAIL_API = '/api/deepvox/console/v3/agent/config/global/detail';
  const GLOBAL_SAVE_API = '/api/deepvox/console/v3/agent/config/global/save';
  const STAFF_API = '/api/deepvox/console/qiyu/staffList';
  const STAFF_GROUP_API = '/api/deepvox/console/qiyu/staffGroupList';
  const IVR_API = '/api/deepvox/console/qiyu/ivrList';
  const TEST_CLEAN_API = '/api/deepvox/console/test/call/text/cleanOnGoingSession';
  const TEST_START_API = '/api/deepvox/console/test/call/text/startCall';
  const TEST_SPEAK_API = '/api/deepvox/console/test/call/text/userSpeak';
  const TEST_HANGUP_API = '/api/deepvox/console/test/call/text/userHangup';
  const TEST_DIALOGUE_API = '/api/deepvox/console/dialogue/getDialogueAndDetails';
  const TEST_TENANT_API = '/api/deepvox/console/tenant/info';
  const DAVINCI_API = 'https://gate.netease.com/davinci/api/v2';
  const DAVINCI_LOGIN_HINT =
    '达芬奇未登录或登录态没有带上：请在 Chrome 里打开并登录 https://gate.netease.com/davinci/v2/model/monitor/logs 后重试。';
  const GLOBAL_SCENE_NAME = '全局配置';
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
          .map((item) => ({
            sceneId: item.sceneId,
            sceneName: item.sceneName,
            enabled: item.enabled !== 0,
            rowVersion: item.rowVersion,
          }));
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

    /** options 里可以带 timeoutMs（不进 fetch）；不传用默认的 API_TIMEOUT_MS。 */
    async function apiFetch(path, options) {
      if (!fetchImpl) throw new Error('当前页面不能发请求');
      const { timeoutMs, ...init } = options || {};
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs || API_TIMEOUT_MS);
      try {
        const response = await fetchImpl(path, { credentials: 'include', ...init, signal: controller.signal });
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

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function newClientInputId() {
      try {
        if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
      } catch (error) {
        // 老环境退回时间戳。
      }
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    }

    function callIdOf(value) {
      if (value && typeof value === 'object') {
        const id = value.callId !== undefined ? value.callId : value.id;
        return id === undefined || id === null ? '' : String(id);
      }
      return value === undefined || value === null ? '' : String(value);
    }

    function dialogueOf(payload) {
      const data = payload && typeof payload === 'object' ? payload : {};
      return {
        details: Array.isArray(data.details) ? data.details : Array.isArray(data.messages) ? data.messages : [],
        dialogue: data.dialogue && typeof data.dialogue === 'object' ? data.dialogue : {},
      };
    }

    /** 平台「测试记录」里的测试编号（dialogue.recordId），和 callId 不是同一个值。 */
    function recordIdOf(dialogue) {
      if (!dialogue || typeof dialogue !== 'object') return null;
      const value = dialogue.recordId !== undefined ? dialogue.recordId : dialogue.record_id;
      if (value === undefined || value === null || value === '') return null;
      return typeof value === 'number' ? value : String(value);
    }

    function isBotMessage(message) {
      return !!message && String(message.speaker || '').toLowerCase() === 'bot';
    }

    /** 正式回复 / 转人工 / 完成才算本轮答案；沉默提醒和开场白不算。 */
    function isFormalBotMessage(message) {
      if (!isBotMessage(message)) return false;
      const type = String(message.type || '').toLowerCase();
      const sub = String(message.subContext || '');
      if (type === 'reminder' || type === 'greeting') return false;
      if (type.indexOf('ack') >= 0 || sub.indexOf('类型：承接语') >= 0) return false;
      if (sub.indexOf('类型：正式回复') >= 0 || sub.indexOf('类型：转人工') >= 0 || sub.indexOf('类型：完成') >= 0) return true;
      return type === 'response_stream' || type === 'handoff' || type === 'response' || type === 'answer';
    }

    function messageKey(message, index) {
      if (message) {
        if (message.id !== undefined && message.id !== null) return `id:${message.id}`;
        if (message.uniqueId !== undefined && message.uniqueId !== null) return `uid:${message.uniqueId}`;
      }
      return `at:${index}`;
    }

    function listKey(list) {
      return list.map((message, index) => messageKey(message, index)).join('|');
    }

    function postJson(value) {
      return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
    }

    async function testClean(robotIdValue) {
      return apiFetch(TEST_CLEAN_API, postJson({ robotId: Number(robotIdValue) }));
    }

    async function testStart(robotIdValue, presetVariable) {
      const data = await apiFetch(TEST_START_API, postJson({ robotId: Number(robotIdValue), presetVariable: presetVariable || [] }));
      const callId = callIdOf(data);
      if (!callId) throw new Error('startCall 没有返回 callId');
      return callId;
    }

    async function testSpeak(callId, content) {
      return apiFetch(TEST_SPEAK_API, postJson({ callId, content: String(content), clientInputId: newClientInputId() }));
    }

    async function testHangup(callId) {
      return apiFetch(TEST_HANGUP_API, postJson({ callId }));
    }

    async function testDialogue(callId) {
      return apiFetch(`${TEST_DIALOGUE_API}?callId=${encodeURIComponent(callId)}`);
    }

    async function testProbe(options) {
      const args = options || {};
      const id = String(args.robotId || robotId() || '');
      let auth = 'unknown';
      let authError = '';
      try {
        await apiFetch(TEST_TENANT_API, { timeoutMs: 5000 });
        auth = 'ok';
      } catch (error) {
        auth = /HTTP 40[13]/.test(errorText(error)) ? 'unauthorized' : 'error';
        authError = errorText(error);
      }
      return { ok: auth === 'ok', robotId: id, auth, authError, page: pageInfo() };
    }

    /**
     * 跑一个用例的指定轮次：clean → startCall → 逐轮 userSpeak + 轮询 → userHangup。
     * 每轮要等新机器人气泡出现后连续 quietPolls 次轮询无变化，才认为本轮回复完整。
     */
    async function testRunCase(options) {
      const args = options || {};
      const id = String(args.robotId || robotId() || '');
      if (!id) return { ok: false, error: '页面上没有机器人 id，请打开配置页或传 robotId。' };
      const inputTurns = Array.isArray(args.turns) ? args.turns : [];
      if (!inputTurns.length) return { ok: false, error: 'turns 不能为空。' };
      for (let i = 0; i < inputTurns.length; i += 1) {
        const turn = inputTurns[i];
        if (!turn || typeof turn.userInput !== 'string' || !turn.userInput.trim()) {
          return { ok: false, error: `第 ${i + 1} 轮缺少 userInput。` };
        }
      }

      const timeoutMs = Math.max(1000, Math.min(Number(args.timeoutMs) || 30000, 120000));
      const pollIntervalMs = Math.max(300, Math.min(Number(args.pollIntervalMs) || 1000, 5000));
      const quietPolls = Math.max(1, Math.min(Number(args.quietPolls) || 3, 8));
      const presetVariable = Array.isArray(args.presetVariable) ? args.presetVariable : [];
      const warnings = [];
      const results = [];
      let callId = '';
      let recordId = null;

      try {
        try {
          await testClean(id);
        } catch (error) {
          warnings.push(`清理旧会话失败：${errorText(error)}`);
        }
        callId = await testStart(id, presetVariable);

        const known = new Set();
        let beforeCount = 0;
        const readyTimeoutMs = Math.max(500, Math.min(Number(args.readyTimeoutMs) || 3000, 10000));
        const readyStarted = Date.now();
        while (Date.now() - readyStarted < readyTimeoutMs) {
          try {
            const initial = dialogueOf(await testDialogue(callId));
            const initialRecordId = recordIdOf(initial.dialogue);
            if (initialRecordId !== null) recordId = initialRecordId;
            initial.details.forEach((message, index) => known.add(messageKey(message, index)));
            beforeCount = initial.details.length;
            if (beforeCount > 0) break;
          } catch (error) {
            warnings.push(`读取初始会话失败：${errorText(error)}`);
            break;
          }
          await sleep(200);
        }
        // 平台返回 callId 不代表会话已经可输入；开场白之后稍等一下再发第一轮。
        await sleep(Math.max(0, Math.min(Number(args.readyDelayMs) || 500, 3000)));

        for (let i = 0; i < inputTurns.length; i += 1) {
          const turn = inputTurns[i];
          const turnId = turn.turnId || `T${i + 1}`;
          const sentAt = Date.now();
          try {
            await testSpeak(callId, turn.userInput);
          } catch (error) {
            results.push({ turnId, userInput: turn.userInput, status: 'send_failed', messages: [], recordId, error: errorText(error), waitedMs: Date.now() - sentAt });
            break;
          }

          const deadline = Date.now() + timeoutMs;
          let lastKey = '';
          let stable = 0;
          let lastDetails = [];
          let lastDialogue = {};
          let fresh = [];
          let status = 'timeout';
          let pollError = '';
          let sawReminder = false;

          while (Date.now() < deadline) {
            try {
              const payload = await testDialogue(callId);
              const parsed = dialogueOf(payload);
              lastDetails = parsed.details;
              lastDialogue = parsed.dialogue;
              const parsedRecordId = recordIdOf(lastDialogue);
              if (parsedRecordId !== null) recordId = parsedRecordId;
              fresh = lastDetails.filter((message, index) => !known.has(messageKey(message, index)) && index >= beforeCount);
              const hasFormal = fresh.some(isFormalBotMessage);
              if (fresh.some((message) => String(message.type || '').toLowerCase() === 'reminder' || String(message.subContext || '').indexOf('类型：沉默提醒') >= 0)) {
                sawReminder = true;
              }
              const key = listKey(lastDetails);
              if (hasFormal) {
                if (key === lastKey) stable += 1;
                else {
                  stable = 0;
                  lastKey = key;
                }
                if (stable >= quietPolls) {
                  status = 'replied';
                  break;
                }
              }
              if (Number(lastDialogue.callEndTime) > 0) {
                status = 'ended';
                break;
              }
            } catch (error) {
              status = 'poll_failed';
              pollError = errorText(error);
              break;
            }
            await sleep(pollIntervalMs);
          }

          const ended = Number(lastDialogue.callEndTime) > 0;
          const finalStatus = status === 'timeout' && ended ? 'ended' : status;
          results.push({
            turnId,
            userInput: turn.userInput,
            status: finalStatus,
            recordId,
            messages: fresh,
            allMessages: lastDetails,
            dialogue: lastDialogue,
            ended,
            reminderOnly: sawReminder && !fresh.some(isFormalBotMessage),
            error: pollError || undefined,
            waitedMs: Date.now() - sentAt,
          });
          fresh.forEach((message, index) => known.add(messageKey(message, beforeCount + index)));
          beforeCount = lastDetails.length;
          if (finalStatus !== 'replied' && finalStatus !== 'ended') {
            for (let j = i + 1; j < inputTurns.length; j += 1) {
              results.push({ turnId: inputTurns[j].turnId || `T${j + 1}`, userInput: inputTurns[j].userInput, status: 'not_run', messages: [], recordId });
            }
            break;
          }
          if (ended) {
            for (let j = i + 1; j < inputTurns.length; j += 1) {
              results.push({ turnId: inputTurns[j].turnId || `T${j + 1}`, userInput: inputTurns[j].userInput, status: 'not_run', messages: [], recordId });
            }
            break;
          }
        }
      } catch (error) {
        return { ok: false, error: errorText(error), robotId: id, callId, recordId, turns: results, warnings };
      } finally {
        if (callId) {
          try {
            await testHangup(callId);
          } catch (error) {
            warnings.push(`结束会话失败：${errorText(error)}`);
          }
        }
      }

      return {
        ok: results.every((item) => item.status === 'replied' || item.status === 'ended' || item.status === 'not_run'),
        robotId: id,
        callId,
        recordId,
        turns: results,
        warnings,
      };
    }

    async function testTool(options) {
      const args = options || {};
      const action = String(args.action || '').trim();
      if (action === 'probe') return testProbe(args);
      if (action === 'clean') {
        const id = String(args.robotId || robotId() || '');
        if (!id) return { ok: false, error: '页面上没有机器人 id。' };
        await testClean(id);
        return { ok: true, robotId: id };
      }
      if (action === 'run_case') return testRunCase(args);
      return { ok: false, error: `不认识的 action：${action || '(空)'}` };
    }

    /**
     * 达芬奇模型链路日志（gate.netease.com）。从机器人配置页跨域带 Cookie 调，
     * 网关允许 b.163.com 的来源并允许凭据；未登录时返回 code 302 和登录地址。
     */
    async function davinciFetch(path, params) {
      if (!fetchImpl) throw new Error('当前页面不能发请求');
      const query = Object.keys(params || {})
        .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
        .join('&');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
      try {
        const response = await fetchImpl(`${DAVINCI_API}${path}${query ? `?${query}` : ''}`, {
          method: 'GET',
          credentials: 'include',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`达芬奇接口 HTTP ${response.status}`);
        const json = await response.json();
        if (json && Number(json.code) === 302) throw new Error(DAVINCI_LOGIN_HINT);
        const code = json ? json.code : undefined;
        const okCode = code === undefined || code === null || code === 0 || code === 200 || code === '0' || code === '200';
        if (!okCode) {
          throw new Error(`达芬奇接口返回 code ${code}${json.msg || json.message ? `：${json.msg || json.message}` : ''}`);
        }
        return json && json.data !== undefined ? json.data : json;
      } finally {
        clearTimeout(timer);
      }
    }

    async function davinciLogs(options) {
      const args = options || {};
      const action = String(args.action || 'list').trim();
      if (action === 'whoami') return { ok: true, data: await davinciFetch('/user/me', null) };
      if (action === 'list') {
        const params = {};
        for (const key of ['startTime', 'endTime', 'page', 'pageSize', 'appKey', 'agentId', 'robotToken', 'sessionId', 'messageId']) {
          if (args[key] !== undefined && args[key] !== null && args[key] !== '') params[key] = String(args[key]);
        }
        if (!params.startTime || !params.endTime) return { ok: false, error: 'startTime 和 endTime（毫秒时间戳）必填。' };
        if (!params.page) params.page = '1';
        if (!params.pageSize) params.pageSize = '50';
        return { ok: true, data: await davinciFetch('/model/log/list', params) };
      }
      if (action === 'detail') {
        if (!args.dbId || !args.createTime) return { ok: false, error: 'dbId 和 createTime 必填。' };
        return { ok: true, data: await davinciFetch('/model/log/detail', { dbId: String(args.dbId), createTime: String(args.createTime) }) };
      }
      return { ok: false, error: `不认识的 action：${action || '(空)'}` };
    }

    /** 字段 id → 配置对象里的路径（promptConfig_x → ['promptConfig','x']，其余是顶层）。 */
    function fieldPath(id) {
      return PromptMcpFields.pathOf(id);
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

    /** 字符串数组 → 展示形态：变量显示成 {{名称}}，一行一条。 */
    function listField(field, raw, vars) {
      const items = Array.isArray(raw) ? raw.map((item) => String(item === null || item === undefined ? '' : item)) : [];
      return {
        id: field.id,
        label: field.label,
        kind: field.kind,
        available: true,
        hidden: false,
        text: items.map((item) => PromptKit.toDisplay(item, vars)).join('\n'),
        count: items.length,
        max: field.max,
      };
    }

    function apiField(table, id) {
      return table.find((field) => field.id === id);
    }

    /**
     * 转接对象的 id → 页面下拉框里显示的名字（客服 / 客服组 / IVR）。
     * 读不到就只显示 id，不影响读写。
     */
    async function transferNames() {
      const maps = { 0: new Map(), 1: new Map(), 3: new Map() };
      const load = async (url, type, labelOf) => {
        try {
          const data = await apiFetch(url);
          const list = Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
          for (const item of list) {
            if (!item || item.id === null || item.id === undefined) continue;
            maps[type].set(String(item.id), String(labelOf(item) || ''));
          }
        } catch (error) {
          // 读不到就只显示 id。
        }
      };
      await Promise.all([
        load(STAFF_API, 0, (item) => item.realname || item.username),
        load(STAFF_GROUP_API, 1, (item) => item.path),
        load(IVR_API, 3, (item) => item.diagramName || item.name),
      ]);
      return maps;
    }

    /** 给 groupsToText 用的取名函数；没有条件组指向具体对象时不读清单。 */
    async function groupNamer(groups) {
      const needs = PromptMcpList.normalizeGroups(groups).some((group) => group.transferTargetId !== null);
      if (!needs) return () => '';
      const maps = await transferNames();
      return (type, id) => (maps[type] && maps[type].get(String(id))) || '';
    }

    /** 接口返回的 detail → 场景字段的展示形态（14 个文本 + 完成条件 / 场景红线 / 转人工条件）。 */
    function sceneFieldsFromDetail(detail, vars, nameOf) {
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
      const table = PromptMcpFields.SCENE_API_FIELDS;
      const completion = detail.completionConfig || {};
      const prompt = detail.promptConfig || {};
      fields.push(listField(apiField(table, 'completionConfig_criteria'), completion.criteria, vars));
      fields.push(listField(apiField(table, 'promptConfig_redLines'), prompt.redLines, vars));
      const groups = PromptMcpList.normalizeGroups(completion.handoffRuleGroups);
      fields.push({
        id: 'completionConfig_handoffRuleGroups',
        label: '转人工条件',
        kind: 'groups',
        available: true,
        hidden: false,
        text: PromptMcpList.groupsToText(groups, nameOf),
        count: groups.length,
        max: apiField(table, 'completionConfig_handoffRuleGroups').max,
      });
      return fields;
    }

    /** 接口返回的 detail → 全局字段的展示形态（22 个文本 + 全局红线 / 意图调教 + 数字 / 选择）。 */
    function globalFieldsFromDetail(detail, vars, sceneNameOf) {
      const fields = PromptMcpFields.GLOBAL_FIELDS.map((field) => {
        const raw = readNode(detail, fieldPath(field.id));
        const available = typeof raw === 'string';
        const text = !available ? '' : field.kind === 'rich' ? PromptKit.toDisplay(raw, vars) : raw;
        return {
          id: field.id,
          label: field.label,
          kind: field.kind,
          available,
          hidden: false,
          text,
          count: !available ? null : field.kind === 'rich' ? PromptKit.countText(raw) : raw.length,
          max: field.max,
        };
      });
      const table = PromptMcpFields.GLOBAL_API_FIELDS;
      for (const field of table) {
        if (field.kind !== 'number' && field.kind !== 'select') continue;
        const raw = readNode(detail, fieldPath(field.id));
        if (field.kind === 'select') {
          const available = typeof raw === 'string';
          const option = available ? field.options.find((item) => item.value === raw) : null;
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'select',
            available,
            hidden: false,
            // 快照里写中文名（转接人工 / 挂断通话），推回去时中文名和英文值都认。
            text: !available ? '' : option ? option.label : raw,
            count: null,
            max: null,
          });
          continue;
        }
        const available = typeof raw === 'number';
        fields.push({
          id: field.id,
          label: field.label,
          kind: 'number',
          available,
          hidden: false,
          text: available ? String(raw) : '',
          count: available ? raw : null,
          max: field.max,
          min: field.min,
        });
      }
      fields.push(listField(apiField(table, 'roleAndStyle_globalRedLines'), readNode(detail, fieldPath('roleAndStyle_globalRedLines')), vars));
      const examples = PromptMcpList.normalizeExamples(readNode(detail, fieldPath('intentExamples_examples')));
      fields.push({
        id: 'intentExamples_examples',
        label: '意图调教',
        kind: 'examples',
        available: true,
        hidden: false,
        text: PromptMcpList.examplesToText(examples, sceneNameOf),
        count: examples.length,
        max: apiField(table, 'intentExamples_examples').max,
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
      const namer = await groupNamer(detail.completionConfig && detail.completionConfig.handoffRuleGroups);

      const fields = sceneFieldsFromDetail(detail, vars, namer);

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
        const key = path[i];
        if (!node[key] || typeof node[key] !== 'object') {
          // 下一段是数组下标就建数组，否则建对象：silenceReminder.texts.0 不能写成 {"0": …}。
          node[key] = typeof path[i + 1] === 'number' ? [] : {};
        }
        node = node[key];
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

    async function loadGlobalDetail() {
      return apiFetch(apiUrl(GLOBAL_DETAIL_API, { robotId: robotId() }));
    }

    async function listScenesSafe() {
      try {
        return await listScenes(robotId());
      } catch (error) {
        return [];
      }
    }

    const errorText = (error) => (error && error.message ? error.message : String(error));

    /**
     * 新建一个只有名称的空场景（页面「添加场景」用的是 scene/create）。
     * 接口偶尔会返回「结果待核对」的业务码，所以不管成败都回读场景列表，以列表为准。
     */
    async function createSceneApi(name) {
      const sceneName = String(name === null || name === undefined ? '' : name).trim();
      if (!sceneName) return { ok: false, error: '要指定场景名称。' };
      if (sceneName.length > 20) return { ok: false, error: `场景名称最多 20 个字符，现在 ${sceneName.length} 个。` };
      const id = robotId();
      let scenes;
      try {
        scenes = await listScenes(id);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${errorText(error)}` };
      }
      if (scenes.some((scene) => scene.sceneName === sceneName)) {
        return { ok: false, error: `已经有叫「${sceneName}」的场景了。` };
      }

      let failure = '';
      try {
        await apiFetch(SCENE_CREATE_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ robotId: id, sceneName }),
          timeoutMs: 25000,
        });
      } catch (error) {
        failure = errorText(error);
      }

      let after;
      try {
        after = await listScenes(id);
      } catch (error) {
        return failure
          ? { ok: false, error: `新建失败：${failure}` }
          : {
              ok: true,
              created: true,
              verified: false,
              robotId: id,
              sceneName,
              warning: `已提交新建，但场景列表回读失败（${errorText(error)}），请刷新页面确认。`,
            };
      }
      const found = after.find((scene) => scene.sceneName === sceneName);
      if (!found) {
        return {
          ok: false,
          error: failure ? `新建失败：${failure}` : '已提交新建，但场景列表里没有找到它，请刷新页面核对。',
        };
      }
      return {
        ok: true,
        created: true,
        verified: true,
        robotId: id,
        sceneName,
        sceneId: found.sceneId,
        scenes: after,
        ...(failure ? { warning: `接口返回「${failure}」（结果待核对），但场景列表里已经有这个场景。` } : {}),
      };
    }

    /**
     * 删除场景（页面卡片菜单里的「删除」用的是 scene/delete）。不可撤销。
     * rowVersion 取场景列表里的值（和页面一样）；列表里没有就现读一次场景配置。
     */
    async function deleteSceneApi(name) {
      const sceneName = String(name === null || name === undefined ? '' : name).trim();
      if (!sceneName) return { ok: false, error: '要指定场景名称。' };
      const id = robotId();
      let scenes;
      try {
        scenes = await listScenes(id);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${errorText(error)}` };
      }
      const scene = scenes.find((item) => item.sceneName === sceneName);
      if (!scene) return { ok: false, error: `没有叫「${sceneName}」的场景。` };

      let rowVersion = scene.rowVersion;
      if (rowVersion === null || rowVersion === undefined) {
        try {
          const detail = await loadSceneDetail(scene.sceneId);
          rowVersion = detail && detail.rowVersion;
        } catch (error) {
          return { ok: false, error: `场景配置读取失败：${errorText(error)}` };
        }
      }

      try {
        await apiFetch(SCENE_DELETE_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ robotId: id, sceneId: scene.sceneId, rowVersion }),
        });
      } catch (error) {
        return { ok: false, error: `删除失败：${errorText(error)}` };
      }

      let after;
      try {
        after = await listScenes(id);
      } catch (error) {
        return {
          ok: true,
          deleted: true,
          verified: false,
          robotId: id,
          sceneName,
          sceneId: scene.sceneId,
          warning: `已提交删除，但场景列表回读失败（${errorText(error)}），请刷新页面确认。`,
        };
      }
      if (after.some((item) => item.sceneId === scene.sceneId)) {
        return { ok: false, deleted: false, error: '已提交删除，但场景列表里还有它，请刷新页面核对。' };
      }
      return { ok: true, deleted: true, verified: true, robotId: id, sceneName, sceneId: scene.sceneId, scenes: after };
    }

    /** 正文里解析出的条件组 → 接口形态：方式换成数字，转接对象按名字换成 id。 */
    async function resolveGroups(parsed) {
      const maps = parsed.some((group) => group.targetName) ? await transferNames() : null;
      const groups = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const item = parsed[i];
        const type = PromptMcpList.transferTypeByLabel(item.transferType);
        let targetId = item.targetId || '';
        if (type.needsTarget && item.targetName) {
          const map = (maps && maps[type.value]) || new Map();
          const matches = [];
          for (const [id, name] of map.entries()) if (name === item.targetName) matches.push(id);
          if (matches.length === 1) {
            targetId = matches[0];
          } else if (matches.length > 1) {
            return { groups: [], error: `转人工条件：第 ${i + 1} 组有多个叫「${item.targetName}」的${type.label}，请在括号里写上 id` };
          } else if (!targetId) {
            return { groups: [], error: `转人工条件：第 ${i + 1} 组没有叫「${item.targetName}」的${type.label}` };
          }
          // 清单读不到但写了 id：按 id 写。
        }
        groups.push({
          transferType: type.value,
          transferTargetId: type.needsTarget ? targetId : null,
          conditions: item.conditions,
        });
      }
      return { groups, error: '' };
    }

    /** 正文里解析出的示例 → 接口形态：命中场景（名字或 id）换成 sceneId。 */
    async function resolveExamples(parsed) {
      const wanted = parsed.filter((item) => String(item.intent || '').trim());
      let scenes = [];
      if (wanted.length) {
        try {
          scenes = await listScenes(robotId());
        } catch (error) {
          return { examples: [], error: `意图调教：场景列表读取失败：${errorText(error)}` };
        }
      }
      const examples = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const item = parsed[i];
        const key = String(item.intent || '').trim();
        if (!key) {
          examples.push({ input: item.input, intent: '', reason: item.reason });
          continue;
        }
        const found = scenes.find((scene) => scene.sceneId === key) || scenes.find((scene) => scene.sceneName === key);
        if (!found) {
          return { examples: [], error: `意图调教：第 ${i + 1} 条示例的命中场景「${key}」不存在（用 huru_status 看场景列表）` };
        }
        examples.push({ input: item.input, intent: found.sceneId, reason: item.reason });
      }
      return { examples, error: '' };
    }

    /**
     * 一个字段 → 可以直接写进配置对象的值；不合规返回 problem（调用方整批拒绝）。
     * resolveApi 决定认哪些字段（场景接口 / 全局接口）。
     */
    async function prepareEntry(entry, resolveApi, detail, vars, loaded) {
      const field = resolveApi(entry.key);
      if (!field) return { problem: `不认识的字段「${entry.key}」` };
      const path = fieldPath(field.id);
      const currentRaw = readPath(detail, path);
      const unknownReason = () => (loaded.error ? `变量清单读取失败（${loaded.error}）` : '变量名不在页面清单里');

      if (field.kind === 'list') {
        const items = PromptMcpList.textToList(entry.text);
        const current = readNode(detail, path);
        const originals = Array.isArray(current) ? current : [];
        const values = [];
        for (let i = 0; i < items.length; i += 1) {
          const converted = PromptKit.fromDisplay(items[i], vars, originals[i] === undefined ? '' : originals[i]);
          if (converted.unknown.length) {
            return { problem: `${field.label}：第 ${i + 1} 条的 ${converted.unknown.join('、')} ${unknownReason()}` };
          }
          values.push(converted.value);
        }
        const problem = PromptMcpList.checkList(field, values, PromptKit.countText);
        return problem ? { problem } : { item: { field, path, value: values, count: values.length } };
      }

      if (field.kind === 'groups') {
        const parsed = PromptMcpList.textToGroups(entry.text);
        if (parsed.error) return { problem: parsed.error };
        const resolved = await resolveGroups(parsed.groups);
        if (resolved.error) return { problem: resolved.error };
        const problem = PromptMcpList.checkGroups(field, resolved.groups, PromptKit.countText);
        return problem ? { problem } : { item: { field, path, value: resolved.groups, count: resolved.groups.length } };
      }

      if (field.kind === 'examples') {
        const parsed = PromptMcpList.textToExamples(entry.text);
        if (parsed.error) return { problem: parsed.error };
        const resolved = await resolveExamples(parsed.examples);
        if (resolved.error) return { problem: resolved.error };
        const problem = PromptMcpList.checkExamples(field, resolved.examples);
        return problem ? { problem } : { item: { field, path, value: resolved.examples, count: resolved.examples.length } };
      }

      if (field.kind === 'number') {
        const text = String(entry.text === null || entry.text === undefined ? '' : entry.text).trim();
        if (!/^-?\d+$/.test(text)) return { problem: `${field.label}：要填整数，现在是「${entry.text}」` };
        const number = Number(text);
        if (number < field.min || number > field.max) {
          return { problem: `${field.label}：要在 ${field.min} 到 ${field.max} 之间，现在是 ${number}` };
        }
        return { item: { field, path, value: number, count: number } };
      }

      if (field.kind === 'select') {
        const text = String(entry.text === null || entry.text === undefined ? '' : entry.text).trim();
        const option = field.options.find((item) => item.value === text || item.label === text);
        if (!option) {
          const choices = field.options.map((item) => `${item.value}（${item.label}）`).join(' 或 ');
          return { problem: `${field.label}：只能填 ${choices}，现在是「${entry.text}」` };
        }
        return { item: { field, path, value: option.value, count: null } };
      }

      let value = entry.text;
      if (field.kind === 'rich') {
        const converted = PromptKit.fromDisplay(value, vars, currentRaw);
        if (converted.unknown.length) {
          return { problem: `${field.label}：${converted.unknown.join('、')} ${unknownReason()}` };
        }
        value = converted.value;
      }
      const count = field.kind === 'rich' ? PromptKit.countText(value) : String(value).length;
      if (field.max !== null && count > field.max) return { problem: `${field.label}：${count}/${field.max} 超出上限` };
      return { item: { field, path, value, count } };
    }

    /** 回读核对：列表类字段先规整再比（接口会省掉值为 null 的键、键的顺序也不一定）。 */
    function sameValue(kind, actual, expected) {
      if (kind === 'groups') return PromptMcpList.sameGroups(actual, expected);
      if (kind === 'examples') {
        return JSON.stringify(PromptMcpList.normalizeExamples(actual)) === JSON.stringify(PromptMcpList.normalizeExamples(expected));
      }
      return JSON.stringify(actual) === JSON.stringify(expected);
    }

    const BRIDGE_PROMPTS = Object.freeze([
      Object.freeze({ name: '常规', ids: ['roleAndStyle_bridge_custom_normal_requirements', 'roleAndStyle_bridge_custom_normal_style', 'roleAndStyle_bridge_custom_normal_constraints'] }),
      Object.freeze({ name: '富文本', ids: ['roleAndStyle_bridge_custom_rich_requirements', 'roleAndStyle_bridge_custom_rich_style', 'roleAndStyle_bridge_custom_rich_constraints'] }),
    ]);

    /** 承接语的三段提示词要么都填、要么都留空（页面保存时也这么拦）。 */
    function checkBridgePrompts(prepared, detail) {
      const values = new Map(prepared.map((item) => [item.field.id, String(item.value)]));
      for (const group of BRIDGE_PROMPTS) {
        if (!group.ids.some((id) => values.has(id))) continue;
        const filled = group.ids.filter((id) => (values.has(id) ? values.get(id) : readPath(detail, fieldPath(id))).trim()).length;
        if (filled > 0 && filled < group.ids.length) {
          return `承接语（${group.name}）的生成要求、表达风格、内容约束要么都填，要么都留空`;
        }
      }
      return '';
    }

    /** 保存 → 回读核对 → 组装返回。场景写入和全局写入共用。 */
    async function saveAndVerify({ extra, save, loadAfter, detail, prepared, snapshot }) {
      let saveResponse = null;
      try {
        saveResponse = await save();
      } catch (error) {
        return { ok: false, error: `保存失败：${errorText(error)}` };
      }

      const rowVersion = detail.rowVersion;
      let after = null;
      let verifyError = '';
      try {
        after = await loadAfter();
      } catch (error) {
        verifyError = errorText(error);
      }

      const results = prepared.map((item) => ({
        id: item.field.id,
        label: item.field.label,
        count: item.count,
        max: item.field.max,
      }));
      const base = { written: true, ...extra, rowVersion, fields: results, saveResponse };

      if (!after || typeof after !== 'object') {
        return {
          ok: true,
          ...base,
          verified: false,
          before: snapshot(detail),
          warning: `已保存，但回读核对失败：${verifyError || '返回格式不对'}`,
        };
      }

      const mismatched = prepared
        .filter((item) => !sameValue(item.field.kind, readNode(after, item.path), item.value))
        .map((item) => item.field.label);
      if (mismatched.length) {
        return {
          ok: false,
          ...base,
          verified: false,
          error: `已提交保存，但回读发现这些字段和写入内容不一致：${mismatched.join('、')}`,
          rowVersionAfter: after.rowVersion,
          before: snapshot(detail),
          after: snapshot(after),
        };
      }

      return {
        ok: true,
        ...base,
        verified: true,
        rowVersionAfter: after.rowVersion,
        before: snapshot(detail),
        after: snapshot(after),
      };
    }

    /**
     * 不打开场景，直接把字段写进服务器：从 scene/detail 出发只替换指定字段，
     * POST scene/save（带 rowVersion 防并发），写完再读一遍核对。
     * 校验规则和页面写入一致：未知变量、超限整批拒绝；列表类字段按页面脚本的条数和字数规则校验。
     */
    async function writeSceneApi(name, fields) {
      if (!name) return { ok: false, error: '要指定场景名。' };
      const entries = normalizeEntries(fields);
      if (!entries.length) return { ok: false, error: '没有要写入的字段。' };

      let scene = null;
      try {
        scene = await findScene(name);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${errorText(error)}` };
      }
      if (!scene) return { ok: false, error: `没有叫「${name}」的场景。` };

      let detail = null;
      try {
        detail = await loadSceneDetail(scene.sceneId);
      } catch (error) {
        return { ok: false, error: `场景配置读取失败：${errorText(error)}` };
      }
      if (!detail || typeof detail !== 'object') return { ok: false, error: '场景配置返回格式不对。' };

      const loaded = await catalogSafe();
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);
      const namer = await groupNamer(detail.completionConfig && detail.completionConfig.handoffRuleGroups);
      const snapshot = (source) => ({
        robotId: robotId(),
        sceneName: scene.sceneName,
        sceneId: scene.sceneId,
        rowVersion: source.rowVersion,
        fields: sceneFieldsFromDetail(source, vars, namer),
      });
      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const result = await prepareEntry(entry, PromptMcpFields.resolveSceneApi, detail, vars, loaded);
        if (result.problem) problems.push(result.problem);
        else prepared.push(result.item);
      }

      if (problems.length) return { ok: false, error: `整批未写入：${problems.join('；')}`, problems };

      const payload = cloneJson(detail);
      delete payload.dbCreateTime;
      delete payload.dbUpdateTime;
      for (const item of prepared) setPath(payload, item.path, item.value);
      if (prepared.some((item) => item.field.kind === 'groups')) {
        // 和页面保存时一样：旧的扁平字段 handoffCriteria 不再发，顶层转人工方式规整成数字。
        const completion = payload.completionConfig || (payload.completionConfig = {});
        delete completion.handoffCriteria;
        const type = PromptMcpList.transferType(completion.transferType) || PromptMcpList.transferType(10);
        completion.transferType = type.value;
        if (!type.needsTarget) completion.transferTargetId = null;
      }

      return saveAndVerify({
        extra: { robotId: robotId(), sceneName: scene.sceneName, sceneId: scene.sceneId },
        save: () =>
          apiFetch(SCENE_SAVE_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        loadAfter: () => loadSceneDetail(scene.sceneId),
        detail,
        prepared,
        snapshot,
      });
    }

    /**
     * 不切到「全局配置」也能读写全局配置：global/detail 出发只替换指定字段，
     * POST global/save（整份配置 + rowVersion），写完再读一遍核对。
     */
    async function writeGlobalApi(fields) {
      const id = robotId();
      if (!id) return { ok: false, error: '页面上没有机器人 id。' };
      const entries = normalizeEntries(fields);
      if (!entries.length) return { ok: false, error: '没有要写入的字段。' };

      let detail = null;
      try {
        detail = await loadGlobalDetail();
      } catch (error) {
        return { ok: false, error: `全局配置读取失败：${errorText(error)}` };
      }
      if (!detail || typeof detail !== 'object') return { ok: false, error: '全局配置返回格式不对。' };

      const loaded = await catalogSafe();
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);
      const scenes = await listScenesSafe();
      const sceneNameOf = (sceneId) => {
        const found = scenes.find((scene) => scene.sceneId === String(sceneId));
        return found ? found.sceneName : '';
      };
      const snapshot = (source) => ({
        robotId: id,
        sceneName: GLOBAL_SCENE_NAME,
        sceneId: null,
        target: 'global',
        rowVersion: source.rowVersion,
        fields: globalFieldsFromDetail(source, vars, sceneNameOf),
      });
      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const result = await prepareEntry(entry, PromptMcpFields.resolveGlobalApi, detail, vars, loaded);
        if (result.problem) problems.push(result.problem);
        else prepared.push(result.item);
      }
      const bridgeProblem = checkBridgePrompts(prepared, detail);
      if (bridgeProblem) problems.push(bridgeProblem);

      if (problems.length) return { ok: false, error: `整批未写入：${problems.join('；')}`, problems };

      const payload = cloneJson(detail);
      // 页面保存时也不发这两份默认配置（它们只是给表单填默认值用的）。
      delete payload.bridgePromptDefaults;
      delete payload.bridgeStrategyDefaults;
      payload.robotId = id;
      payload.rowVersion = detail.rowVersion;
      for (const item of prepared) setPath(payload, item.path, item.value);

      return saveAndVerify({
        extra: { robotId: id, sceneName: GLOBAL_SCENE_NAME, sceneId: null, target: 'global' },
        save: () =>
          apiFetch(GLOBAL_SAVE_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        loadAfter: () => loadGlobalDetail(),
        detail,
        prepared,
        snapshot,
      });
    }

    /** 不切到「全局配置」，用页面接口读全局配置（只读）。raw=true 时附带原始 detail。 */
    async function readGlobalApi(options) {
      const opts = options || {};
      const id = robotId();
      if (!id) return { ok: false, error: '页面上没有机器人 id。' };

      let detail = null;
      try {
        detail = await loadGlobalDetail();
      } catch (error) {
        return { ok: false, error: `全局配置读取失败：${errorText(error)}` };
      }
      if (!detail || typeof detail !== 'object') return { ok: false, error: '全局配置返回格式不对。' };

      const [loaded, scenes] = await Promise.all([catalogSafe(), listScenesSafe()]);
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);
      const sceneNameOf = (sceneId) => {
        const found = scenes.find((scene) => scene.sceneId === String(sceneId));
        return found ? found.sceneName : '';
      };

      return {
        ok: true,
        robotId: id,
        sceneName: GLOBAL_SCENE_NAME,
        sceneId: null,
        target: 'global',
        structure: Object.keys(detail),
        rowVersion: detail.rowVersion,
        fields: globalFieldsFromDetail(detail, vars, sceneNameOf),
        catalogError: loaded.error,
        ...(opts.includeRaw ? { detail } : {}),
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
        case 'read_global':
          return readGlobalApi({ includeRaw: args.raw === true });
        case 'write_global':
          return writeGlobalApi(args.fields);
        case 'create_scene':
          return createSceneApi(args.scene);
        case 'delete_scene':
          return deleteSceneApi(args.scene);
        case 'write_fields':
          return writeFields(args.fields);
        case 'save_page':
          return savePage(args);
        case 'huru_test':
          return testTool(args);
        case 'davinci_logs':
          return davinciLogs(args);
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
