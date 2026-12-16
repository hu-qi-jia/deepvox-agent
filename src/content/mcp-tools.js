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
  const SCENE_ENABLED_API = '/api/deepvox/console/v3/agent/config/scene/enabled/update';
  // 发布相关（只读）：机器人状态和版本历史。发布接口是 robot/release，写入前要单独确认。
  const ROBOT_DETAIL_API = '/api/deepvox/console/robot/detail';
  const ROBOT_LIST_API = '/api/deepvox/console/robot/list';
  const RELEASE_HISTORY_API = '/api/deepvox/console/v3/agent/config/history';
  const RELEASE_API = '/api/deepvox/console/robot/release';
  const VARIABLE_PAGE_API = '/api/deepvox/console/variable/page';
  const VARIABLE_SAVE_API = '/api/deepvox/console/variable/save';
  const VARIABLE_EDIT_API = '/api/deepvox/console/variable/edit';
  const VARIABLE_REMOVE_API = '/api/deepvox/console/variable/remove';
  const VARIABLE_PAGE_SIZE = 200;
  const VARIABLE_MAX_PAGES = 10;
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
  // 语音识别（AgentBot「语音」页签）。热词只认 3 号模型（智能语音模型-高精度），页面脚本里写死的。
  const ASR_API = '/api/deepvox/console/asrHotWord/asr';
  const HOTWORD_MODEL_ID = 3;
  const HOTWORD_LIMITS = Object.freeze({ nonAscii: 15, asciiSegments: 7, superWords: 50, defaultWeight: 4 });
  const REPLACE_WORD_LIMIT = 200;
  const REPLACE_WORD_PAGE_SIZE = 200;
  const REPLACE_WORD_MAX_LENGTH = 50;
  // 问答知识库（知识管理 → 问答；页面脚本，2026-12-16 确认）。FAQ 分类是账号级的，和机器人无关。
  const KNOWLEDGE_API = '/api/deepvox/console/knowledge';
  const CATEGORY_API = '/api/deepvox/console/category';
  const FAQ_CATEGORY_LIST_API = '/api/deepvox/console/v3/agent/config/faq/categories';
  const FAQ_CONFIG_DEFAULTS = Object.freeze({
    enabled: false,
    categoryIds: [],
    answerStrategy: 'ORIGINAL',
    scoreThreshold: 95,
    fallbackTopK: 5,
    fallbackMinScore: 60,
  });
  const FAQ_LIMITS = Object.freeze({
    categoryName: 20,
    categoryLevels: 6,
    standardQa: 20,
    corpus: 200,
    voiceText: 300,
    total: 200,
  });
  // 回答后动作（页面「回答后动作」下拉和转接方式合并后的值）：0 回到主流程、1 挂机、3 转接至客服、
  // 4 转接至客服组、5 默认路由、6 等待用户回答、7 转接至 IVR。3 / 4 / 7 要带转接对象 targetId。
  const FAQ_ACTION_TYPES = Object.freeze([0, 1, 3, 4, 5, 6, 7]);
  const FAQ_ACTION_NAMES = Object.freeze({
    0: '回到主流程',
    1: '挂机',
    3: '转接至客服',
    4: '转接至客服组',
    5: '默认路由',
    6: '等待用户回答',
    7: '转接至IVR',
  });
  const FAQ_ACTION_LABELS = Object.freeze({
    回到主流程: 0,
    挂机: 1,
    转人工: 3,
    转接至客服: 3,
    转接至客服组: 4,
    默认路由: 5,
    等待用户回答: 6,
    转接至IVR: 7,
  });
  // knowledge/batch 的 type：0 启用、1 停用、2 移动、3 删除（和页面状态枚举一致）。
  const FAQ_BATCH_ENABLE = 0;
  const FAQ_BATCH_DISABLE = 1;
  const FAQ_BATCH_DELETE = 3;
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

    // 机器人名称缓存：同一个机器人只问一次；没拿到时 10 秒后允许重试。
    let robotNameCache = { id: '', name: '', at: 0 };
    let robotNameTask = { id: '', promise: null };

    /** 有的页面（如机器人列表）会显示「机器人ID : …」，它上面一行就是名称；配置页通常没有。 */
    function robotNameFromDoc() {
      if (typeof doc.querySelectorAll !== 'function') return '';
      const nodes = doc.querySelectorAll('div');
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (node.children && node.children.length) continue;
        if (!/^机器人\s*ID\s*[:：]/.test(String(node.textContent || '').trim())) continue;
        const label = node.parentElement && node.parentElement.previousElementSibling;
        return label ? String(label.textContent || '').trim() : '';
      }
      return '';
    }

    /** 后台问一次机器人名称：先问详情；详情里没有，再从机器人列表里按 id 找。结果写进缓存。 */
    function startRobotNameTask(id) {
      if (robotNameTask.id === id && robotNameTask.promise) return robotNameTask.promise;
      const fromDetail = () =>
        apiFetch(apiUrl(ROBOT_DETAIL_API, { id }), { timeoutMs: 8000 }).then((detail) =>
          String((detail && (detail.robotName || detail.name || detail.robot_name)) || '').trim(),
        );
      const fromList = () =>
        apiFetch(ROBOT_LIST_API, { timeoutMs: 8000 }).then((data) => {
          const list = Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
          const found = list.find((item) => item && String(item.id || item.robotId || item.robotNum || '') === id);
          return String((found && (found.robotName || found.name)) || '').trim();
        });
      const promise = fromDetail()
        .catch(() => '')
        .then((name) => (name ? name : fromList().catch(() => '')))
        .then((name) => {
          robotNameCache = { id, name: String(name || ''), at: Date.now() };
          return robotNameCache.name;
        });
      robotNameTask = { id, promise };
      return promise;
    }

    /** 同步取名称：有缓存就用；没有就后台问，本次返回空。 */
    function robotName() {
      const id = robotId();
      const now = Date.now();
      if (robotNameCache.id === id && (robotNameCache.name || now - robotNameCache.at < 10000)) {
        return robotNameCache.name;
      }
      const fromDoc = robotNameFromDoc();
      if (fromDoc) {
        robotNameCache = { id, name: fromDoc, at: now };
        return fromDoc;
      }
      if (id && fetchImpl) startRobotNameTask(id);
      return robotNameCache.id === id ? robotNameCache.name : '';
    }

    /** 等名称：最多等 ms 毫秒，拿到就返回；等不到返回缓存里的值（可能是空）。 */
    async function awaitRobotName(ms) {
      const current = robotName();
      if (current) return current;
      const id = robotId();
      if (!id || !fetchImpl) return '';
      const task = startRobotNameTask(id);
      await Promise.race([task.catch(() => ''), new Promise((resolve) => setTimeout(resolve, ms))]);
      return robotNameCache.id === id ? robotNameCache.name : '';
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

    /** 给转人工方式取名字用的函数；条件组和场景级转人工方式都没指向具体对象时不读清单。 */
    async function transferNamer(detail) {
      const completion = (detail && detail.completionConfig) || {};
      const sceneType = PromptMcpList.transferType(completion.transferType) || PromptMcpList.transferType(10);
      const sceneTarget = String(completion.transferTargetId === null || completion.transferTargetId === undefined ? '' : completion.transferTargetId).trim();
      const needs =
        PromptMcpList.normalizeGroups(completion.handoffRuleGroups).some((group) => group.transferTargetId !== null) ||
        (sceneType.needsTarget && sceneTarget !== '');
      if (!needs) return () => '';
      const maps = await transferNames();
      return (type, id) => (maps[type] && maps[type].get(String(id))) || '';
    }

    /** 可用于场景采集的变量清单（采集变量的绑定变量只能从这里选）。 */
    async function extractCatalogSafe() {
      try {
        const list = await PromptVariableCatalogClient.createVariableCatalog(doc, { usageType: 'SCENE_EXTRACT_TARGET' }).list();
        return { list: Array.isArray(list) ? list : [], error: null };
      } catch (error) {
        return { list: [], error: errorText(error) };
      }
    }

    /** 给采集变量取名字用的函数；没有采集变量时不读清单。 */
    async function slotNamer(detail) {
      const slots = detail && detail.slotsConfig && Array.isArray(detail.slotsConfig.slots) ? detail.slotsConfig.slots : [];
      if (!slots.length) return () => '';
      const loaded = await extractCatalogSafe();
      return (id) => {
        const found = loaded.list.find((item) => String(item.id) === String(id));
        return found ? found.name : '';
      };
    }

    /** 接口返回的 detail → 场景字段的展示形态（14 个文本 + 完成条件 / 场景红线 / 转人工条件 + 配置模式 / 启用 / 转人工方式 / 采集变量）。 */
    function sceneFieldsFromDetail(detail, vars, nameOf, variableNameOf) {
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
      // FAQ 配置：接口里没给这一段时按页面默认值显示。
      const faq = faqConfigOf(detail);
      for (const field of table) {
        const raw =
          field.id.indexOf('faqConfig_') === 0 ? readNode({ faqConfig: faq }, fieldPath(field.id)) : readNode(detail, fieldPath(field.id));
        if (field.kind === 'select') {
          const available = typeof raw === 'string';
          const option = available ? field.options.find((item) => item.value === String(raw).toUpperCase()) : null;
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'select',
            available,
            hidden: false,
            text: !available ? '' : option ? option.label : raw,
            count: null,
            max: null,
          });
        } else if (field.kind === 'switch') {
          const available = typeof raw === 'number' || typeof raw === 'boolean';
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'switch',
            available,
            hidden: false,
            text: available ? (Number(raw) !== 0 ? '开' : '关') : '',
            count: null,
            max: null,
          });
        } else if (field.kind === 'transfer') {
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'transfer',
            available: true,
            hidden: false,
            text: PromptMcpList.transferToText(completion.transferType, completion.transferTargetId, nameOf),
            count: null,
            max: null,
          });
        } else if (field.kind === 'slots') {
          const slots = PromptMcpList.normalizeSlots(raw);
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'slots',
            available: Array.isArray(raw),
            hidden: false,
            text: PromptMcpList.slotsToText(slots, variableNameOf),
            count: slots.length,
            max: null,
          });
        } else if (field.kind === 'number') {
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
        } else if (field.kind === 'idList') {
          const list = Array.isArray(raw) ? raw.map(Number).filter((n) => Number.isFinite(n)) : [];
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'idList',
            available: Array.isArray(raw),
            hidden: false,
            text: list.join(', '),
            count: list.length,
            max: null,
          });
        }
      }
      return fields;
    }

    /** 场景的 FAQ 配置：接口里没给这一段（或只给了部分）时补页面默认值。 */
    function faqConfigOf(detail) {
      const raw = detail && detail.faqConfig && typeof detail.faqConfig === 'object' ? detail.faqConfig : {};
      return {
        enabled: raw.enabled === true || Number(raw.enabled) === 1,
        categoryIds: Array.isArray(raw.categoryIds) ? raw.categoryIds.map(Number).filter((n) => Number.isFinite(n)) : [],
        answerStrategy: typeof raw.answerStrategy === 'string' && raw.answerStrategy ? raw.answerStrategy : FAQ_CONFIG_DEFAULTS.answerStrategy,
        scoreThreshold: typeof raw.scoreThreshold === 'number' ? raw.scoreThreshold : FAQ_CONFIG_DEFAULTS.scoreThreshold,
        fallbackTopK: typeof raw.fallbackTopK === 'number' ? raw.fallbackTopK : FAQ_CONFIG_DEFAULTS.fallbackTopK,
        fallbackMinScore: typeof raw.fallbackMinScore === 'number' ? raw.fallbackMinScore : FAQ_CONFIG_DEFAULTS.fallbackMinScore,
      };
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
        if (field.kind !== 'number' && field.kind !== 'select' && field.kind !== 'switch' && field.kind !== 'fixedGroups') continue;
        const raw = readNode(detail, fieldPath(field.id));
        if (field.kind === 'switch') {
          const available = typeof raw === 'boolean';
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'switch',
            available,
            hidden: false,
            text: available ? (raw ? '开' : '关') : '',
            count: null,
            max: null,
          });
          continue;
        }
        if (field.kind === 'fixedGroups') {
          const available = Array.isArray(raw);
          const groups = PromptMcpList.normalizeFixedGroups(raw);
          fields.push({
            id: field.id,
            label: field.label,
            kind: 'fixedGroups',
            available,
            hidden: false,
            text: PromptMcpList.fixedGroupsToText(groups),
            count: groups.length,
            max: null,
          });
          continue;
        }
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
      const namer = await transferNamer(detail);
      const variableNameOf = await slotNamer(detail);

      const fields = sceneFieldsFromDetail(detail, vars, namer, variableNameOf);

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

    /** 正文里解析出的采集变量 → 接口形态：绑定变量按名字或 id 换成变量 id（只认可用于场景采集的变量）。 */
    async function resolveSlots(parsed) {
      const needs = parsed.some((slot) => !slot.variableId || slot.variableRef);
      const loaded = needs ? await extractCatalogSafe() : { list: [], error: null };
      const slots = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const item = parsed[i];
        const name = `${i + 1} 项`;
        let id = item.variableId;
        if (!id) {
          if (loaded.error) return { slots: [], error: `采集变量：第 ${name}的变量清单读取失败（${loaded.error}）` };
          const matches = loaded.list.filter((entry) => entry.name === item.variableRef);
          if (matches.length === 1) id = String(matches[0].id);
          else if (matches.length > 1) return { slots: [], error: `采集变量：第 ${name}有多个叫「${item.variableRef}」的变量，请在括号里写上 id` };
          else return { slots: [], error: `采集变量：第 ${name}没有叫「${item.variableRef}」的采集变量` };
        } else if (!loaded.error && !loaded.list.some((entry) => String(entry.id) === String(id))) {
          return { slots: [], error: `采集变量：第 ${name}绑定的变量 ID ${id} 不可用（不在可用于场景采集的变量清单里）` };
        }
        slots.push({
          variableId: Number(id),
          required: item.required,
          collectMode: item.collectMode,
          extractDesc: item.extractDesc,
          collectDesc: item.collectDesc,
          positiveExamples: item.positiveExamples,
          negativeExamples: item.negativeExamples,
        });
      }
      return { slots, error: '' };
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

      if (field.kind === 'switch') {
        const switched = PromptMcpList.switchValue(entry.text);
        if (switched === null) return { problem: `${field.label}：只能填 开 或 关，现在是「${entry.text}」` };
        return { item: { field, path, value: switched, count: null } };
      }

      if (field.kind === 'transfer') {
        const text = String(entry.text === null || entry.text === undefined ? '' : entry.text).trim();
        if (!text) return { problem: `${field.label}：要填转人工方式（客服 / 客服组 / 默认路由 / IVR / 默认全局）` };
        const parsed = PromptMcpList.parseTransfer(text);
        if (parsed.error) return { problem: `${field.label}：${parsed.error.replace(/^的/, '')}` };
        const type = PromptMcpList.transferTypeByLabel(parsed.label);
        let targetId = parsed.id || '';
        if (type.needsTarget && parsed.name) {
          const maps = await transferNames();
          const matches = [];
          for (const [id, name] of (maps[type.value] || new Map()).entries()) if (name === parsed.name) matches.push(id);
          if (matches.length === 1) targetId = matches[0];
          else if (matches.length > 1) return { problem: `${field.label}：有多个叫「${parsed.name}」的${type.label}，请在括号里写上 id` };
          else if (!targetId) return { problem: `${field.label}：没有叫「${parsed.name}」的${type.label}` };
        }
        if (type.needsTarget && !targetId) return { problem: `${field.label}：选了「${type.label}」但没有转接对象` };
        return {
          item: {
            field,
            path,
            value: type.value,
            targetPath: [...path.slice(0, -1), 'transferTargetId'],
            targetValue: type.needsTarget ? targetId : null,
            count: null,
          },
        };
      }

      if (field.kind === 'idList') {
        const text = String(entry.text === null || entry.text === undefined ? '' : entry.text).trim();
        const ids = [];
        if (text) {
          for (const part of text.split(/[\s,，、;；]+/)) {
            if (!part) continue;
            if (!/^\d+$/.test(part) || Number(part) <= 0) {
              return { problem: `${field.label}：要填正整数 id（用逗号或换行分隔），现在是「${part}」` };
            }
            const number = Number(part);
            if (!ids.includes(number)) ids.push(number);
          }
        }
        return { item: { field, path, value: ids, count: ids.length } };
      }

      if (field.kind === 'slots') {
        const parsed = PromptMcpList.textToSlots(entry.text);
        if (parsed.error) return { problem: parsed.error };
        const resolved = await resolveSlots(parsed.slots);
        if (resolved.error) return { problem: resolved.error };
        const problem = PromptMcpList.checkSlots(field, resolved.slots);
        return problem ? { problem } : { item: { field, path, value: resolved.slots, count: resolved.slots.length } };
      }

      if (field.kind === 'fixedGroups') {
        const parsed = PromptMcpList.textToFixedGroups(entry.text);
        if (parsed.error) return { problem: parsed.error };
        const problem = PromptMcpList.checkFixedGroups(field, parsed.groups);
        return problem ? { problem } : { item: { field, path, value: parsed.groups, count: parsed.groups.length } };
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
      if (kind === 'idList') {
        const sortIds = (value) => (Array.isArray(value) ? value.map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b) : []);
        return JSON.stringify(sortIds(actual)) === JSON.stringify(sortIds(expected));
      }
      if (kind === 'groups') return PromptMcpList.sameGroups(actual, expected);
      if (kind === 'fixedGroups') return PromptMcpList.sameFixedGroups(actual, expected);
      if (kind === 'slots') return PromptMcpList.sameSlots(actual, expected);
      if (kind === 'examples') {
        return JSON.stringify(PromptMcpList.normalizeExamples(actual)) === JSON.stringify(PromptMcpList.normalizeExamples(expected));
      }
      return JSON.stringify(actual) === JSON.stringify(expected);
    }

    /** 回读核对：一条写入在回读到的配置里是否生效。 */
    function matchesAfter(item, after) {
      if (item.targetPath) {
        return (
          Number(readNode(after, item.path)) === Number(item.value) &&
          PromptMcpList.sameTransferTarget(readNode(after, item.targetPath), item.targetValue)
        );
      }
      if (item.field.kind === 'switch') {
        const raw = readNode(after, item.path);
        return (raw === undefined ? false : Number(raw) !== 0) === item.value;
      }
      return sameValue(item.field.kind, readNode(after, item.path), item.value);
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

    const BRIDGE_CUSTOM_IDS = Object.freeze([
      'roleAndStyle_bridge_custom_normal_requirements',
      'roleAndStyle_bridge_custom_normal_style',
      'roleAndStyle_bridge_custom_normal_constraints',
      'roleAndStyle_bridge_custom_rich_requirements',
      'roleAndStyle_bridge_custom_rich_style',
      'roleAndStyle_bridge_custom_rich_constraints',
    ]);
    const BRIDGE_FIELDS = Object.freeze([
      'roleAndStyle_bridge_enabled',
      'roleAndStyle_bridge_mode',
      'roleAndStyle_bridge_strategy_intelligentEnabled',
      'roleAndStyle_bridge_strategy_fixedGroups',
      'roleAndStyle_bridge_strategy_fallbackText',
      ...BRIDGE_CUSTOM_IDS,
    ]);

    /**
     * 全局配置里互相牵连的规则，按写入后的最终状态校验（规则来自页面脚本，2026-12-11 确认）。
     * 只有这一批碰到了相关字段才管，免得历史遗留的不完整配置挡住无关的写入。
     */
    function checkGlobalRules(prepared, detail) {
      const written = new Set(prepared.map((item) => item.field.id));
      const touches = (ids) => ids.some((id) => written.has(id));
      const value = (id) => (written.has(id) ? prepared.find((item) => item.field.id === id).value : readNode(detail, fieldPath(id)));
      const text = (id) => (typeof value(id) === 'string' ? value(id).trim() : '');
      const problems = [];

      if (touches(['silenceReminder_reminderMode', 'silenceReminder_texts_0'])) {
        const mode = value('silenceReminder_reminderMode') || 'FIXED';
        if (mode === 'INTELLIGENT') {
          if (!text('silenceReminder_intelligentPrompt')) problems.push('沉默提醒方式选「智能生成」时，沉默提醒智能提示词必须填写');
          if (!text('silenceReminder_exceedIntelligentPrompt')) problems.push('沉默提醒方式选「智能生成」时，沉默超时智能提示词必须填写');
        } else {
          const current = readNode(detail, ['silenceReminder', 'texts']);
          const texts = Array.isArray(current) ? current.slice() : [];
          if (written.has('silenceReminder_texts_0')) texts[0] = value('silenceReminder_texts_0');
          if (!texts.some((item) => String(item === null || item === undefined ? '' : item).trim())) {
            problems.push('沉默提醒方式选「固定话术」时，沉默提醒话术至少要有一条');
          }
        }
      }

      if (touches(BRIDGE_FIELDS)) {
        const custom = BRIDGE_CUSTOM_IDS.map((id) => text(id));
        const filled = custom.filter(Boolean).length;
        if (touches(BRIDGE_CUSTOM_IDS) && filled > 0 && filled < custom.length) {
          problems.push('承接语的自定义提示词六项（常规和富文本的生成要求、表达风格、内容约束）要么都填，要么都留空');
        }
        if (value('roleAndStyle_bridge_mode') === 'CUSTOM' && filled < custom.length) {
          problems.push('承接语模式选「自定义」时，六项自定义提示词必须都填');
        }
        if (value('roleAndStyle_bridge_enabled') === true) {
          if (typeof value('roleAndStyle_bridge_strategy_intelligentEnabled') !== 'boolean') {
            problems.push('启用承接语时，必须先设置「启用智能承接」');
          }
          const fallback = text('roleAndStyle_bridge_strategy_fallbackText');
          if (!fallback) problems.push('启用承接语时，兜底承接语必须填写');
          else if (fallback.length > 20) problems.push(`启用承接语时，兜底承接语最多 20 个字符，现在 ${fallback.length} 个`);
          const groups = value('roleAndStyle_bridge_strategy_fixedGroups');
          const groupProblem = PromptMcpList.checkFixedGroups({ label: '固定承接组' }, Array.isArray(groups) ? groups : []);
          if (groupProblem) problems.push(`启用承接语时，${groupProblem}`);
        }
      }
      return problems;
    }

    /**
     * 场景配置里互相牵连的规则，按写入后的最终状态校验（规则来自页面脚本，2026-12-11、2026-12-16 确认）：
     * 专家模式要求专家 Prompt 非空；普通模式要求处理流程和完成条件非空；
     * 启用 FAQ 知识库时至少要选一个 FAQ 库，选的库必须还在（读不到分类清单时不拦）。
     * 只有这一批碰到了相关字段才管。
     */
    async function checkSceneRules(prepared, detail) {
      const written = new Set(prepared.map((item) => item.field.id));
      const touches = (ids) => ids.some((id) => written.has(id));
      const value = (id) => (written.has(id) ? prepared.find((item) => item.field.id === id).value : readNode(detail, fieldPath(id)));
      const text = (id) => (typeof value(id) === 'string' ? value(id).trim() : '');
      const problems = [];
      if (touches(['configMode', 'promptConfig_systemPrompt', 'promptConfig_processFlow', 'completionConfig_criteria'])) {
        const mode = String(value('configMode') || 'STANDARD').toUpperCase() === 'EXPERT' ? 'EXPERT' : 'STANDARD';
        if (mode === 'EXPERT') {
          if (!text('promptConfig_systemPrompt')) problems.push('配置模式选「专家」时，专家 Prompt 必须填写');
        } else {
          if (!text('promptConfig_processFlow')) problems.push('配置模式选「普通」时，处理流程必须填写');
          const criteria = value('completionConfig_criteria');
          const list = Array.isArray(criteria) ? criteria : [];
          if (!list.some((item) => String(item === null || item === undefined ? '' : item).trim())) {
            problems.push('配置模式选「普通」时，完成条件至少要有一条');
          }
        }
      }
      if (touches(['faqConfig_enabled', 'faqConfig_categoryIds'])) {
        const faq = faqConfigOf(detail);
        const enabled = written.has('faqConfig_enabled') ? value('faqConfig_enabled') === true : faq.enabled === true;
        const ids = written.has('faqConfig_categoryIds') ? value('faqConfig_categoryIds') : faq.categoryIds;
        const list = Array.isArray(ids) ? ids : [];
        if (enabled && !list.length) problems.push('启用 FAQ 知识库时至少选一个 FAQ 库（FAQ 库）');
        if (list.length) {
          let known = null;
          try {
            const data = await apiFetch(FAQ_CATEGORY_LIST_API);
            if (Array.isArray(data)) {
              known = new Set(
                data
                  .filter((item) => item && typeof item.id === 'number' && (item.status === undefined || Number(item.status) === 0))
                  .map((item) => item.id),
              );
            }
          } catch (error) {
            known = null; // 读不到分类清单就不拦。
          }
          if (known) {
            const missing = list.filter((id) => !known.has(Number(id)));
            if (missing.length) problems.push(`FAQ 库里没有这些 id：${missing.join('、')}（可能已失效，用 huru_faq 的 category_list 重新确认）`);
          }
        }
      }
      return problems;
    }

    /** 保存 → 回读核对 → 组装返回。场景写入和全局写入共用。before 是写入前的配置（默认就是 detail）。 */
    async function saveAndVerify({ extra, save, loadAfter, detail, prepared, snapshot, before }) {
      let saveResponse = null;
      try {
        saveResponse = await save();
      } catch (error) {
        return { ok: false, error: `保存失败：${errorText(error)}` };
      }

      const beforeSource = before || detail;
      const rowVersion = beforeSource.rowVersion;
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
          before: snapshot(beforeSource),
          warning: `已保存，但回读核对失败：${verifyError || '返回格式不对'}`,
        };
      }

      const mismatched = prepared.filter((item) => !matchesAfter(item, after)).map((item) => item.field.label);
      if (mismatched.length) {
        return {
          ok: false,
          ...base,
          verified: false,
          error: `已提交保存，但回读发现这些字段和写入内容不一致：${mismatched.join('、')}`,
          rowVersionAfter: after.rowVersion,
          before: snapshot(beforeSource),
          after: snapshot(after),
        };
      }

      return {
        ok: true,
        ...base,
        verified: true,
        rowVersionAfter: after.rowVersion,
        before: snapshot(beforeSource),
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

      const beforeDetail = detail;
      const loaded = await catalogSafe();
      const vars = PromptVariableCatalog.mergeVariables([], loaded.list);
      const namer = await transferNamer(detail);
      const variableNameOf = await slotNamer(detail);
      const snapshot = (source) => ({
        robotId: robotId(),
        sceneName: scene.sceneName,
        sceneId: scene.sceneId,
        rowVersion: source.rowVersion,
        fields: sceneFieldsFromDetail(source, vars, namer, variableNameOf),
      });
      const prepared = [];
      const problems = [];

      for (const entry of entries) {
        const result = await prepareEntry(entry, PromptMcpFields.resolveSceneApi, detail, vars, loaded);
        if (result.problem) problems.push(result.problem);
        else prepared.push(result.item);
      }
      for (const problem of await checkSceneRules(prepared, detail)) problems.push(problem);

      if (problems.length) return { ok: false, error: `整批未写入：${problems.join('；')}`, problems };

      const extra = { robotId: robotId(), sceneName: scene.sceneName, sceneId: scene.sceneId };
      const resultOf = (item) => ({ id: item.field.id, label: item.field.label, count: item.count, max: item.field.max });

      // 场景启用走单独的接口（页面卡片上的开关也是），不和 scene/save 一起发。
      const enabledItem = prepared.find((item) => item.field.id === 'enabled');
      const rest = prepared.filter((item) => item.field.id !== 'enabled');
      if (enabledItem) {
        try {
          await apiFetch(SCENE_ENABLED_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              robotId: robotId(),
              sceneId: scene.sceneId,
              enabled: enabledItem.value ? 1 : 0,
              rowVersion: detail.rowVersion,
            }),
          });
        } catch (error) {
          return { ok: false, error: `场景启用状态修改失败：${errorText(error)}` };
        }
        if (!rest.length) {
          let after = null;
          try {
            after = await loadSceneDetail(scene.sceneId);
          } catch (error) {
            after = null;
          }
          const base = { written: true, ...extra, rowVersion: beforeDetail.rowVersion, fields: [resultOf(enabledItem)] };
          if (!after || typeof after !== 'object') {
            return { ok: true, ...base, verified: false, before: snapshot(beforeDetail), warning: '已提交修改，但回读核对失败。' };
          }
          if (!matchesAfter(enabledItem, after)) {
            return {
              ok: false,
              ...base,
              verified: false,
              error: '已提交修改，但回读发现场景启用状态和写入内容不一致。',
              rowVersionAfter: after.rowVersion,
              before: snapshot(beforeDetail),
              after: snapshot(after),
            };
          }
          return { ok: true, ...base, verified: true, rowVersionAfter: after.rowVersion, before: snapshot(beforeDetail), after: snapshot(after) };
        }
        // 还要写别的字段：启用状态已经变了，重新读一遍配置（拿到新的 rowVersion）再保存。
        try {
          detail = await loadSceneDetail(scene.sceneId);
        } catch (error) {
          return { ok: false, error: `场景启用状态已修改，但重新读取场景配置失败：${errorText(error)}` };
        }
      }

      const payload = cloneJson(detail);
      delete payload.dbCreateTime;
      delete payload.dbUpdateTime;
      // FAQ 配置：接口里没有这一段时按页面默认值补齐（页面保存时也是整段发）。
      const touchesFaq = rest.some((item) => item.field.id.indexOf('faqConfig_') === 0);
      if (touchesFaq) {
        const currentFaq = payload.faqConfig && typeof payload.faqConfig === 'object' ? payload.faqConfig : {};
        payload.faqConfig = { ...FAQ_CONFIG_DEFAULTS, ...currentFaq };
      }
      for (const item of rest) {
        setPath(payload, item.path, item.value);
        if (item.targetPath) setPath(payload, item.targetPath, item.targetValue);
      }
      // 页面规则：FAQ 与 RAG 二选一；启用 FAQ 时把 RAG 关掉（和页面切换开关时一样）。
      let disabledRag = false;
      if (touchesFaq && payload.faqConfig && (payload.faqConfig.enabled === true || Number(payload.faqConfig.enabled) === 1)) {
        if (payload.ragConfig && typeof payload.ragConfig === 'object' && payload.ragConfig.enabled) {
          payload.ragConfig.enabled = false;
          disabledRag = true;
        }
      }
      if (rest.some((item) => item.field.kind === 'groups')) {
        // 和页面保存时一样：旧的扁平字段 handoffCriteria 不再发，顶层转人工方式规整成数字。
        const completion = payload.completionConfig || (payload.completionConfig = {});
        delete completion.handoffCriteria;
        const type = PromptMcpList.transferType(completion.transferType) || PromptMcpList.transferType(10);
        completion.transferType = type.value;
        if (!type.needsTarget) completion.transferTargetId = null;
      }

      const saved = await saveAndVerify({
        extra,
        save: () =>
          apiFetch(SCENE_SAVE_API, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          }),
        loadAfter: () => loadSceneDetail(scene.sceneId),
        detail,
        prepared: rest,
        snapshot,
        before: beforeDetail,
      });
      if (enabledItem && !saved.ok && /^保存失败/.test(saved.error || '')) {
        saved.error = `场景启用状态已修改，但其余字段保存失败：${saved.error}`;
      }
      if (disabledRag && saved && saved.ok) {
        saved.warning = `${saved.warning ? `${saved.warning}；` : ''}已同时关闭 RAG：页面规则是 FAQ 与 RAG 二选一，启用 FAQ 后 RAG 不生效。`;
      }
      return saved;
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
      for (const problem of checkGlobalRules(prepared, detail)) problems.push(problem);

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
          robotName: await awaitRobotName(500),
          sceneName: name,
          sceneId: null,
          scenes: [],
          warning: name ? '' : '没找到当前场景。请切到左侧「流程」页签，并在右侧选中一个场景。',
        };
      } else {
        info = await sceneInfo();
        info.robotName = await awaitRobotName(500);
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

    /**
     * 变量（知识管理 → 变量，账号级，所有机器人共用）：list / create / update / delete。
     * 校验规则在 src/lib/mcp-variable.js；这里只管调接口、定位和回读核对。
     */
    function postJson(body) {
      return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    }

    /** 变量列表：分页拉全（每页 200，最多 2000 个），按 id 去重。 */
    async function listVariablesApi() {
      const first = await apiFetch(VARIABLE_PAGE_API, postJson({ pageNum: 1, pageSize: VARIABLE_PAGE_SIZE }));
      const list = first && Array.isArray(first.list) ? first.list.slice() : [];
      const total = Number(first && first.total) || list.length;
      const pages = Math.min(VARIABLE_MAX_PAGES, Math.ceil(total / VARIABLE_PAGE_SIZE));
      for (let page = 2; page <= pages; page += 1) {
        const next = await apiFetch(VARIABLE_PAGE_API, postJson({ pageNum: page, pageSize: VARIABLE_PAGE_SIZE }));
        if (next && Array.isArray(next.list)) list.push(...next.list);
      }
      const byId = new Map();
      for (const raw of list) {
        const item = PromptMcpVariable.normalizeItem(raw);
        if (item.id !== null) byId.set(String(item.id), item);
      }
      return { items: [...byId.values()], total };
    }

    /** 按 id 或 code 找变量；code 重名时算找不到（让调用方传 id）。 */
    async function findVariable(selector) {
      const { items } = await listVariablesApi();
      const id = selector && selector.id !== null && selector.id !== undefined && selector.id !== '' ? String(selector.id) : '';
      if (id) return items.find((item) => String(item.id) === id) || null;
      const code = String((selector && selector.code) || '').trim();
      if (!code) return null;
      const matches = items.filter((item) => item.code === code);
      return matches.length === 1 ? matches[0] : null;
    }

    async function variableTool(options) {
      const args = options || {};
      const action = String(args.action || '').trim();
      const id = args.id === undefined || args.id === null || args.id === '' ? '' : String(args.id);
      const code = String(args.code === undefined || args.code === null ? '' : args.code).trim();

      if (action === 'list') {
        let listed;
        try {
          listed = await listVariablesApi();
        } catch (error) {
          return { ok: false, error: `变量列表读取失败：${errorText(error)}` };
        }
        return { ok: true, robotId: robotId(), total: listed.total, variables: listed.items };
      }

      if (action !== 'create' && action !== 'update' && action !== 'delete') {
        return { ok: false, error: 'action 只能是 list、create、update 或 delete。' };
      }
      if (action !== 'create' && !id && !code) return { ok: false, error: '要指定变量：传 id 或 code。' };

      let current = null;
      if (action !== 'create') {
        try {
          current = await findVariable({ id, code });
        } catch (error) {
          return { ok: false, error: `变量列表读取失败：${errorText(error)}` };
        }
        if (!current) {
          return { ok: false, error: id ? `没有 id 为 ${id} 的变量。` : `没有 code 为「${code}」的变量（重名时请传 id）。` };
        }
      }

      if (action === 'delete') {
        try {
          await apiFetch(apiUrl(VARIABLE_REMOVE_API, { id: current.id }));
        } catch (error) {
          return { ok: false, error: `删除失败：${errorText(error)}`, before: current };
        }
        let after = null;
        try {
          after = await findVariable({ id: current.id });
        } catch (error) {
          return {
            ok: true,
            robotId: robotId(),
            deleted: true,
            verified: false,
            before: current,
            warning: `已提交删除，但变量列表回读失败（${errorText(error)}）。`,
          };
        }
        if (after) return { ok: false, error: '已提交删除，但变量列表里还有它，请刷新页面核对。', before: current };
        return { ok: true, robotId: robotId(), deleted: true, verified: true, before: current };
      }

      const prepared = PromptMcpVariable.prepare(args, current);
      if (prepared.problems.length) {
        return { ok: false, error: `整批未写入：${prepared.problems.join('；')}`, problems: prepared.problems, before: current };
      }

      if (action === 'create') {
        // code 重名后端会拦；这里先查一次，给出可读提示。
        try {
          const { items } = await listVariablesApi();
          if (items.some((item) => item.code === prepared.variable.enName)) {
            return { ok: false, error: `已经有 code 为「${prepared.variable.enName}」的变量了。`, problems: [`code「${prepared.variable.enName}」已存在`] };
          }
        } catch (error) {
          // 查不到就交给后端。
        }
        try {
          await apiFetch(VARIABLE_SAVE_API, postJson(prepared.variable));
        } catch (error) {
          return { ok: false, error: `新建失败：${errorText(error)}` };
        }
        let after = null;
        try {
          after = await findVariable({ code: prepared.variable.enName });
        } catch (error) {
          return {
            ok: true,
            robotId: robotId(),
            created: true,
            verified: false,
            variable: PromptMcpVariable.normalizeItem(prepared.variable),
            warning: `已提交新建，但变量列表回读失败（${errorText(error)}）。`,
          };
        }
        if (!after) return { ok: false, error: '已提交新建，但变量列表里没有找到它，请刷新页面核对。' };
        return { ok: true, robotId: robotId(), created: true, verified: true, variable: after };
      }

      try {
        await apiFetch(VARIABLE_EDIT_API, postJson({ id: current.id, ...prepared.variable }));
      } catch (error) {
        return { ok: false, error: `编辑失败：${errorText(error)}`, before: current };
      }
      let after = null;
      try {
        after = await findVariable({ id: current.id });
      } catch (error) {
        return {
          ok: true,
          robotId: robotId(),
          updated: true,
          verified: false,
          before: current,
          variable: PromptMcpVariable.normalizeItem({ ...current, ...prepared.variable }),
          warning: `已提交编辑，但变量列表回读失败（${errorText(error)}）。`,
        };
      }
      if (!after) return { ok: false, error: '已提交编辑，但变量列表里找不到它了，请刷新页面核对。', before: current };
      const expected = PromptMcpVariable.normalizeItem({ ...current, ...prepared.variable });
      if (!PromptMcpVariable.sameVariable(after, expected)) {
        return { ok: false, error: '已提交编辑，但回读发现变量和写入内容不一致。', before: current, variable: after };
      }
      return { ok: true, robotId: robotId(), updated: true, verified: true, before: current, variable: after };
    }

    /**
     * 写完后的刷新由后台发起（结果送出之后 chrome.tabs.reload），这里只回传刷新后要重新选中的卡片。
     * 不碰 DOM、不等页面：真正的重新选中在刷新后的 restore 里做。
     */
    function reloadPage(options) {
      const args = options || {};
      return {
        ok: true,
        reload: true,
        restore: { target: args.target === 'global' ? 'global' : 'scene', sceneName: String(args.sceneName || '') },
      };
    }

    /** 选中左侧列表里名字相同的卡片（场景名或「全局配置」）；已经选中了就什么都不做。 */
    function selectCard(name) {
      if (sceneName() === name) return true;
      if (typeof doc.querySelectorAll !== 'function') return false;
      const cards = doc.querySelectorAll('div.cursor-pointer');
      for (let i = 0; i < cards.length; i += 1) {
        const span = typeof cards[i].querySelector === 'function' ? cards[i].querySelector('span.font-medium') : null;
        if (!span || String(span.textContent || '').trim() !== name) continue;
        cards[i].click();
        return true;
      }
      return false;
    }

    /** 页面刷新后重新选中刷新前的那张卡片；列表还没渲染出来就等一会儿再试，最多 15 秒。 */
    async function restoreSelection(options) {
      const args = options || {};
      const name = args.target === 'global' ? GLOBAL_SCENE_NAME : String(args.sceneName || '');
      if (!name) return { ok: true, restored: false };
      for (let i = 0; i < 50; i += 1) {
        let done = false;
        try {
          done = selectCard(name);
        } catch (error) {
          done = false;
        }
        if (done) return { ok: true, restored: true, name };
        await sleep(300);
      }
      return { ok: true, restored: false, name };
    }

    /** 机器人概况（只读）：场景数量 + 发布记录。弹窗「概览」栏用。 */
    function releaseSummary(detail, history) {
      const info = detail && typeof detail === 'object' ? detail : {};
      const data = history && typeof history === 'object' ? history : {};
      const list = Array.isArray(data.list) ? data.list : [];
      return {
        status: Number.isFinite(Number(info.status)) ? Number(info.status) : null,
        draftRevision: data.draftRevision === undefined ? null : data.draftRevision,
        historyDays: Number(data.historyDays) || 0,
        list: list.map((item) => ({
          versionNo: item && item.versionNo !== undefined ? item.versionNo : null,
          versionName: item && item.versionName ? String(item.versionName) : '',
          publishedAt: item ? item.publishedAt : null,
          updateNote: item && item.updateNote ? String(item.updateNote) : '',
          releaseId: item ? item.releaseId : null,
        })),
      };
    }

    async function overview() {
      const id = robotId();
      if (!id) return { ok: false, error: '当前页面不是机器人配置页。' };
      let scenes;
      try {
        scenes = await listScenes(id);
      } catch (error) {
        return { ok: false, error: `场景列表读取失败：${error && error.message ? error.message : String(error)}` };
      }
      // 版本发布信息读不到不影响场景数量：单独报错，弹窗分开显示。
      let release = null;
      let releaseError = '';
      try {
        const [detail, history] = await Promise.all([
          apiFetch(apiUrl(ROBOT_DETAIL_API, { id }), { timeoutMs: 8000 }),
          apiFetch(apiUrl(RELEASE_HISTORY_API, { robotId: id }), { timeoutMs: 20000 }),
        ]);
        release = releaseSummary(detail, history);
      } catch (error) {
        releaseError = error && error.message ? error.message : String(error);
      }
      return {
        ok: true,
        robotId: id,
        scenes: scenes.map((scene) => ({ sceneId: scene.sceneId, name: scene.sceneName, enabled: scene.enabled !== false })),
        release,
        releaseError,
        fetchedAt: Date.now(),
      };
    }

    // ---- 发布（写操作，影响线上通话） ----

    /** 发布前检查：照页面脚本的规则核对全局和每个场景的必填项。页面不通过就不给发布。 */
    function transferProblems(scope, transferType, transferTargetId, allowDefaultGlobal) {
      const problems = [];
      const fallback = allowDefaultGlobal ? 10 : 2;
      const type = transferType === undefined || transferType === null || transferType === '' ? fallback : Number(transferType);
      const valid = allowDefaultGlobal ? [0, 1, 2, 3, 10] : [0, 1, 2, 3];
      if (!valid.includes(type)) {
        problems.push(`${scope}：转人工方式不合法`);
      } else if ([0, 1, 3].includes(type)) {
        const target = transferTargetId === undefined || transferTargetId === null ? '' : String(transferTargetId).trim();
        if (!target) problems.push(`${scope}：转接对象未选择`);
      }
      return problems;
    }

    function globalPublishProblems(detail) {
      const info = detail && typeof detail === 'object' ? detail : {};
      const role = info.roleAndStyle || {};
      const fallback = info.fallback || {};
      const silence = info.silenceReminder || {};
      const problems = [];
      const text = (value) => (typeof value === 'string' ? value.trim() : '');
      if (!text(role.name)) problems.push('全局配置：角色名称未填写');
      if (!text(role.styleDesc)) problems.push('全局配置：话术风格未填写');
      if (!text(info.greeting)) problems.push('全局配置：开场白话术未填写');
      if (!text(fallback.action)) problems.push('全局配置：兜底动作未选择');
      const timeoutText = text(fallback.firstTokenTimeoutText);
      if (!timeoutText) problems.push('全局配置：模型异常兜底话术未填写');
      else if ([...timeoutText].length > 200) problems.push('全局配置：模型异常兜底话术最多200个字符');
      problems.push(...transferProblems('全局配置', role.transferType, role.transferTargetId, false));
      const mode = String(silence.reminderMode || 'FIXED').toUpperCase();
      if (mode === 'INTELLIGENT') {
        if (!text(silence.intelligentPrompt)) problems.push('全局配置：沉默提醒智能提示词未填写');
        if (!text(silence.exceedIntelligentPrompt)) problems.push('全局配置：沉默超时智能提示词未填写');
      } else if (!(Array.isArray(silence.texts) && silence.texts.some((item) => text(item)))) {
        problems.push('全局配置：沉默提醒话术未填写');
      }
      return problems;
    }

    function scenePublishProblems(scene, detail) {
      const info = detail && typeof detail === 'object' ? detail : {};
      const prompt = info.promptConfig || {};
      const completion = info.completionConfig || {};
      const scope = `「${scene.sceneName || '未命名场景'}」`;
      const problems = [];
      const text = (value) => (typeof value === 'string' ? value.trim() : '');
      const mode = String(info.configMode || 'STANDARD').toUpperCase();
      if (!text(info.sceneName)) problems.push(`${scope}：场景名称未填写`);
      if (!text(info.entryIntentDesc)) problems.push(`${scope}：场景意图未填写`);
      if (!text(info.completionGoalDesc)) problems.push(`${scope}：场景目标未填写`);
      if (mode === 'ADVANCED' || mode === 'EXPERT') {
        if (!text(prompt.systemPrompt)) problems.push(`${scope}：专家 Prompt 未填写`);
      } else {
        if (!text(prompt.processFlow)) problems.push(`${scope}：处理流程未填写`);
        if (!(Array.isArray(completion.criteria) && completion.criteria.some((item) => text(item)))) problems.push(`${scope}：完成条件未填写`);
      }
      problems.push(...transferProblems(scope, completion.transferType, completion.transferTargetId, true));
      const groups = Array.isArray(completion.handoffRuleGroups) ? completion.handoffRuleGroups : [];
      if (groups.length > 5) problems.push(`${scope}：转人工条件组最多配置 5 组`);
      groups.forEach((group, index) => {
        const label = `${scope}转人工条件组 ${index + 1}`;
        const conditions = Array.isArray(group && group.conditions) ? group.conditions : [];
        if (!conditions.length) problems.push(`${label}至少需要 1 条条件`);
        else if (conditions.length > 10) problems.push(`${label}最多配置 10 条条件`);
        for (const condition of conditions) {
          if (!text(condition)) problems.push(`${label}有未填写的条件`);
          else if ([...text(condition)].length > 40) problems.push(`${label}的条件最多 40 字`);
        }
        problems.push(...transferProblems(label, group && group.transferType, group && group.transferTargetId, true));
      });
      return problems;
    }

    /** 读全局和每个场景，返回发布前检查的问题清单。 */
    async function publishCheck(id) {
      const problems = [];
      try {
        const global = await apiFetch(apiUrl(GLOBAL_DETAIL_API, { robotId: id }), { timeoutMs: 15000 });
        problems.push(...globalPublishProblems(global));
      } catch (error) {
        problems.push(`全局配置读取失败：${error && error.message ? error.message : String(error)}`);
      }
      let scenes;
      try {
        scenes = await listScenes(id);
      } catch (error) {
        problems.push(`场景列表读取失败：${error && error.message ? error.message : String(error)}`);
        return problems;
      }
      if (!scenes.length) problems.push('机器人还没有场景');
      for (const scene of scenes) {
        try {
          const detail = await apiFetch(apiUrl(SCENE_DETAIL_API, { robotId: id, sceneId: scene.sceneId }), { timeoutMs: 15000 });
          problems.push(...scenePublishProblems(scene, detail));
        } catch (error) {
          problems.push(`「${scene.sceneName}」读取失败：${error && error.message ? error.message : String(error)}`);
        }
      }
      return problems;
    }

    async function readReleaseState(id) {
      const [detail, history] = await Promise.all([
        apiFetch(apiUrl(ROBOT_DETAIL_API, { id }), { timeoutMs: 8000 }),
        apiFetch(apiUrl(RELEASE_HISTORY_API, { robotId: id }), { timeoutMs: 20000 }),
      ]);
      return { status: Number((detail && detail.status) ?? null), draftRevision: history && history.draftRevision, history };
    }

    /**
     * 发布机器人：先做发布前检查，通过后调 robot/release。
     * 不传 confirm 只检查、不发布；发布影响线上通话，必须显式确认。
     */
    async function publish(args) {
      const opts = args || {};
      const id = robotId();
      if (!id) return { ok: false, error: '当前页面不是机器人配置页。' };
      const text = (value) => (typeof value === 'string' ? value.trim() : '');
      let versionName = text(opts.versionName);
      let updateNote = text(opts.updateNote);
      // 没填的用默认值：版本名「12月12日 22:35 发布」，更新内容「通过 huru 发布（12月12日 22:35），未填写更新说明」。
      const usedDefaults = { versionName: !versionName, updateNote: !updateNote };
      if (usedDefaults.versionName || usedDefaults.updateNote) {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = `${now.getMonth() + 1}月${now.getDate()}日 ${pad(now.getHours())}:${pad(now.getMinutes())}`;
        if (usedDefaults.versionName) versionName = `${stamp} 发布`;
        if (usedDefaults.updateNote) updateNote = `通过 huru 发布（${stamp}），未填写更新说明`;
      }
      if ([...versionName].length > 20) return { ok: false, error: '版本名最多 20 个字。' };
      if ([...updateNote].length > 100) return { ok: false, error: '更新内容最多 100 个字。' };

      let state;
      try {
        state = await readReleaseState(id);
      } catch (error) {
        return { ok: false, error: `机器人状态读取失败：${error && error.message ? error.message : String(error)}` };
      }
      const statusText = { '-1': '未初始化', 0: '草稿', 1: '发布中', 2: '就绪', 3: '有更新' }[String(state.status)] || '未知';
      const base = { robotId: id, status: state.status, statusText, draftRevision: state.draftRevision, versionName, updateNote, usedDefaults };

      const problems = await publishCheck(id);
      if (opts.confirm !== true) {
        return { ok: true, dryRun: true, published: false, ...base, problems };
      }
      if (state.status === 1) return { ok: false, error: '机器人正在发布中，等它发布完再试。', ...base, problems };
      if (state.status === 2) return { ok: false, error: '当前是「就绪」，草稿和线上版本一致，没有需要发布的改动。', ...base, problems };
      if (problems.length) return { ok: false, error: '发布前检查未通过，先把这些问题解决再发布。', ...base, problems };

      try {
        await apiFetch(RELEASE_API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, expectedDraftRevision: state.draftRevision, versionName, updateNote }),
          timeoutMs: 60000,
        });
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        if (message.includes('70002')) {
          return { ok: false, error: '草稿在别处改过了（70002），重新读取后再发布。', ...base, problems };
        }
        return { ok: false, error: `发布失败：${message}`, ...base, problems };
      }

      // 回读确认：状态应从「草稿 / 有更新」变成「发布中」或「就绪」，版本历史里出现这一版。
      let after = null;
      try {
        const latest = await readReleaseState(id);
        const list = latest.history && Array.isArray(latest.history.list) ? latest.history.list : [];
        after = {
          status: latest.status,
          statusText: { 0: '草稿', 1: '发布中', 2: '就绪', 3: '有更新' }[String(latest.status)] || '未知',
          version: list.length ? { versionNo: list[0].versionNo, versionName: list[0].versionName || '', publishedAt: list[0].publishedAt } : null,
        };
      } catch (error) {
        after = null;
      }
      return {
        ok: true,
        published: true,
        ...base,
        after,
        note: after ? `已发布，机器人状态：${after.statusText}。` : '发布请求已提交，状态回读失败，请刷新页面核对。',
      };
    }

    // ---- 语音识别：替换词、热词、ASR 模型 ----

    function normalizeHotwordText(text) {
      return String(text === null || text === undefined ? '' : text).trim().replace(/\s+/gu, ' ');
    }

    /** 热词 → 页面认可的形式；不合规返回 problem。规则和页面脚本一致（2026-12-15 确认）。 */
    function checkHotwords(raw) {
      if (!Array.isArray(raw)) return { problem: 'customHotwords 必须是数组，每项 { text, weight }。' };
      const byText = new Map();
      for (let i = 0; i < raw.length; i += 1) {
        const entry = raw[i];
        const isObject = entry !== null && typeof entry === 'object';
        const text = normalizeHotwordText(isObject ? entry.text : entry);
        const weight = isObject && entry.weight !== undefined && entry.weight !== null ? Number(entry.weight) : HOTWORD_LIMITS.defaultWeight;
        if (!text) return { problem: `第 ${i + 1} 个热词是空的。` };
        const nonAscii = [...text].some((ch) => ch.charCodeAt(0) > 127);
        const size = nonAscii ? [...text].length : text.split(' ').length;
        const max = nonAscii ? HOTWORD_LIMITS.nonAscii : HOTWORD_LIMITS.asciiSegments;
        if (size > max) {
          return { problem: `热词「${text}」${nonAscii ? `最多 ${max} 个字符` : `最多 ${max} 段（空格分隔）`}，现在 ${size} 个。` };
        }
        if (!Number.isInteger(weight) || !((weight >= 1 && weight <= 5) || weight === 50)) {
          return { problem: `热词「${text}」的权重必须是整数 1–5，或 50（超级热词），现在是 ${isObject ? entry.weight : '未填'}。` };
        }
        if (!byText.has(text)) byText.set(text, { text, weight });
      }
      const list = [...byText.values()];
      const superCount = list.filter((item) => item.weight === 50).length;
      if (superCount > HOTWORD_LIMITS.superWords) {
        return { problem: `权重为 50 的超级热词有 ${superCount} 个，最多 ${HOTWORD_LIMITS.superWords} 个。` };
      }
      return { list };
    }

    function hotwordSupported(models) {
      return models.some((model) => model && Number(model.id) === HOTWORD_MODEL_ID && model.supportCustomHotwords === true);
    }

    async function asrLoad() {
      const id = robotId();
      if (!id) return { ok: false, error: '页面上没有机器人 id。' };
      const [config, models, templates] = await Promise.all([
        apiFetch(apiUrl(`${ASR_API}/config/query`, { robotId: id })),
        apiFetch(`${ASR_API}/model/list`),
        apiFetch(`${ASR_API}/hotword/template/list`),
      ]);
      return {
        ok: true,
        robotId: id,
        config: config && typeof config === 'object' ? config : {},
        models: Array.isArray(models) ? models : [],
        templates: Array.isArray(templates) ? templates : [],
      };
    }

    async function asrGet() {
      const loaded = await asrLoad();
      if (!loaded.ok) return loaded;
      const { config, models, templates } = loaded;
      const hotwords = checkHotwords(Array.isArray(config.customHotwords) ? config.customHotwords : []);
      return {
        ok: true,
        robotId: loaded.robotId,
        hotwordModelId: HOTWORD_MODEL_ID,
        hotwordSupported: hotwordSupported(models),
        asrModelId: Number(config.asrModelId),
        hotwordTemplateId: config.hotwordTemplateId === null || config.hotwordTemplateId === undefined ? '' : config.hotwordTemplateId,
        customHotwords: hotwords.list || config.customHotwords || [],
        config,
        models,
        templates,
      };
    }

    /**
     * 改 ASR 配置：先读当前配置，只替换 patch 里的 asrModelId / customHotwords，其余字段原样带回，
     * 按页面自己的规则拼出整份 payload 再保存（页面保存时也是整份发）。写完回读核对。
     */
    async function asrSave(patch) {
      const loaded = await asrLoad();
      if (!loaded.ok) return loaded;
      const id = loaded.robotId;
      const current = loaded.config;
      const supported = hotwordSupported(loaded.models);
      const currentHotwords = Array.isArray(current.customHotwords) ? current.customHotwords : [];
      const pick = (key, fallback) => (patch[key] !== undefined ? patch[key] : current[key] !== undefined ? current[key] : fallback);
      const asrModelId = Number(pick('asrModelId', 1));
      if (!Number.isInteger(asrModelId) || asrModelId < 1) return { ok: false, error: `asrModelId 不对：${patch.asrModelId}。` };

      const touchingHotwords = patch.customHotwords !== undefined;
      let hotwords = currentHotwords;
      if (touchingHotwords) {
        if (!supported) return { ok: false, error: '模型列表里 3 号模型不支持热词（supportCustomHotwords 不为 true），不能配置热词。' };
        if (asrModelId !== HOTWORD_MODEL_ID) {
          return { ok: false, error: `热词只能在 ${HOTWORD_MODEL_ID} 号 ASR 模型（高精度）下配置，当前是 ${asrModelId}。要配热词就在同一次调用里把 asrModelId 设为 ${HOTWORD_MODEL_ID}。` };
        }
        const checked = checkHotwords(patch.customHotwords);
        if (checked.problem) return { ok: false, error: `整批未写入：${checked.problem}` };
        hotwords = checked.list;
      }

      const isZhiLing = (value) => value === 3 || value === 4;
      const threshold = (value) => {
        if (value === null || value === undefined || value === '') return 4;
        const number = Number(value);
        return Number.isNaN(number) ? 4 : Math.min(7, Math.max(1, Math.round(number)));
      };
      const switchOf = (key) => (Number(pick(key, 0)) === 1 ? 1 : 0);
      // 页面规则：模型支持热词时，3 号模型或已有热词才把 customHotwords 发出去；否则保留服务器上的值。
      const sendHotwords = supported && (asrModelId === HOTWORD_MODEL_ID || currentHotwords.length > 0);
      const payload = {
        asrModelId,
        maxSentenceSilence: pick('maxSentenceSilence', 8),
        hotwordTemplateId: pick('hotwordTemplateId', null) || '',
        ...(sendHotwords ? { customHotwords: hotwords } : {}),
        zhiLingNoiseCleanSwitch: isZhiLing(asrModelId) ? switchOf('zhiLingNoiseCleanSwitch') : 0,
        zhiLingNoiseCleanThreshold: threshold(pick('zhiLingNoiseCleanThreshold', 4)),
        zhiLingBianYinSwitch: switchOf('zhiLingBianYinSwitch'),
        genderRecognitionSwitch: isZhiLing(asrModelId) ? switchOf('genderRecognitionSwitch') : 0,
      };
      if (asrModelId === 2 || asrModelId === 3) {
        payload.disfluency = pick('disfluency', 0);
        payload.speechNoiseThreshold = pick('speechNoiseThreshold', 0);
        payload.speechNoiseThresholdSwitch = pick('speechNoiseThresholdSwitch', 0);
      } else if (asrModelId === 4) {
        payload.disfluency = pick('disfluency', 0);
      }

      await apiFetch(apiUrl(`${ASR_API}/config/save`, { robotId: id }), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const after = await apiFetch(apiUrl(`${ASR_API}/config/query`, { robotId: id }));
      const mismatched = [];
      const same = (key, expected, actual) => {
        if (JSON.stringify(expected) !== JSON.stringify(actual)) mismatched.push(key);
      };
      same('asrModelId', asrModelId, Number(after.asrModelId));
      same('hotwordTemplateId', payload.hotwordTemplateId || null, after.hotwordTemplateId || null);
      if (payload.customHotwords !== undefined) {
        const now = checkHotwords(Array.isArray(after.customHotwords) ? after.customHotwords : []);
        same('customHotwords', payload.customHotwords, now.list || []);
      }
      for (const key of ['maxSentenceSilence', 'zhiLingNoiseCleanSwitch', 'zhiLingNoiseCleanThreshold', 'zhiLingBianYinSwitch', 'genderRecognitionSwitch', 'disfluency', 'speechNoiseThreshold', 'speechNoiseThresholdSwitch']) {
        if (key in payload) same(key, payload[key], after[key]);
      }
      const base = { robotId: id, before: current, after, saved: payload, mismatched };
      if (mismatched.length) {
        return { ok: false, verified: false, ...base, error: `已提交保存，但回读发现这些字段和写入内容不一致：${mismatched.join('、')}` };
      }
      return { ok: true, verified: true, ...base };
    }

    /** 替换词列表：页面按 200 条一页循环拉全，这里一样。 */
    async function replaceWordList() {
      const id = robotId();
      if (!id) return { ok: false, error: '页面上没有机器人 id。' };
      const first = await apiFetch(apiUrl(`${ASR_API}/replace-word/list`, { robotId: id, page: 1, pageSize: REPLACE_WORD_PAGE_SIZE }));
      const total = Number(first && first.total) || 0;
      const list = Array.isArray(first && first.list) ? [...first.list] : [];
      for (let page = 2; list.length < total; page += 1) {
        const next = await apiFetch(apiUrl(`${ASR_API}/replace-word/list`, { robotId: id, page, pageSize: REPLACE_WORD_PAGE_SIZE }));
        const items = Array.isArray(next && next.list) ? next.list : [];
        if (!items.length) break;
        list.push(...items);
      }
      return { ok: true, robotId: id, total, enabled: list.filter((item) => Number(item.enableStatus) === 1).length, list };
    }

    function checkReplaceWord(entry) {
      const originalWord = String(entry.originalWord === null || entry.originalWord === undefined ? '' : entry.originalWord).trim();
      const replacementWord = String(entry.replacementWord === null || entry.replacementWord === undefined ? '' : entry.replacementWord).trim();
      const matchMode = entry.matchMode === undefined || entry.matchMode === null ? 1 : Number(entry.matchMode);
      if (!originalWord) return { problem: 'originalWord（原始词）不能为空。' };
      if (!replacementWord) return { problem: 'replacementWord（替换词）不能为空。' };
      if (originalWord.length > REPLACE_WORD_MAX_LENGTH) return { problem: `原始词不能超过 ${REPLACE_WORD_MAX_LENGTH} 个字符，现在 ${originalWord.length} 个。` };
      if (replacementWord.length > REPLACE_WORD_MAX_LENGTH) return { problem: `替换词不能超过 ${REPLACE_WORD_MAX_LENGTH} 个字符，现在 ${replacementWord.length} 个。` };
      if (originalWord === replacementWord) return { problem: '原始词与替换词不能相同。' };
      if (matchMode !== 1 && matchMode !== 2) return { problem: `matchMode 只能是 1（精确）或 2（模糊），现在是 ${entry.matchMode}。` };
      return { value: { originalWord, replacementWord, matchMode } };
    }

    function replaceWordId(args) {
      const id = Number(args.id);
      return Number.isInteger(id) && id > 0 ? id : null;
    }

    async function replaceWordPost(path, id, body) {
      return apiFetch(apiUrl(`${ASR_API}/replace-word/${path}`, { robotId: id }), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    async function replaceWordCreate(args) {
      const checked = checkReplaceWord(args);
      if (checked.problem) return { ok: false, error: checked.problem };
      const before = await replaceWordList();
      if (!before.ok) return before;
      if (before.total >= REPLACE_WORD_LIMIT) {
        return { ok: false, error: `替换词已有 ${before.total} 条，页面上限 ${REPLACE_WORD_LIMIT} 条。` };
      }
      await replaceWordPost('create', before.robotId, checked.value);
      const after = await replaceWordList();
      if (!after.ok) return after;
      const item = [...after.list].reverse().find((entry) => entry.originalWord === checked.value.originalWord && entry.replacementWord === checked.value.replacementWord && Number(entry.matchMode) === checked.value.matchMode);
      return {
        ok: true,
        robotId: after.robotId,
        verified: !!item,
        item: item || null,
        total: after.total,
        enabled: after.enabled,
        ...(item ? {} : { warning: '已提交，但回读没找到这条替换词。' }),
      };
    }

    async function replaceWordUpdate(args) {
      const id = replaceWordId(args);
      if (id === null) return { ok: false, error: '要传替换词 id（正整数）。' };
      const checked = checkReplaceWord(args);
      if (checked.problem) return { ok: false, error: checked.problem };
      const before = await replaceWordList();
      if (!before.ok) return before;
      await replaceWordPost('update', before.robotId, { id, ...checked.value });
      const after = await replaceWordList();
      if (!after.ok) return after;
      const item = after.list.find((entry) => Number(entry.id) === id) || null;
      const ok = !!item && item.originalWord === checked.value.originalWord && item.replacementWord === checked.value.replacementWord && Number(item.matchMode) === checked.value.matchMode;
      return { ok, robotId: after.robotId, verified: ok, item, total: after.total, enabled: after.enabled, ...(ok ? {} : { error: '已提交更新，但回读发现这条替换词和写入内容不一致。' }) };
    }

    async function replaceWordStatus(args) {
      const id = replaceWordId(args);
      if (id === null) return { ok: false, error: '要传替换词 id（正整数）。' };
      const enableStatus = args.enableStatus === true ? 1 : args.enableStatus === false ? 0 : Number(args.enableStatus);
      if (enableStatus !== 0 && enableStatus !== 1) return { ok: false, error: `enableStatus 只能是 1（启用）或 0（停用），现在是 ${args.enableStatus}。` };
      const before = await replaceWordList();
      if (!before.ok) return before;
      await replaceWordPost('status', before.robotId, { id, enableStatus });
      const after = await replaceWordList();
      if (!after.ok) return after;
      const item = after.list.find((entry) => Number(entry.id) === id) || null;
      const ok = !!item && Number(item.enableStatus) === enableStatus;
      return { ok, robotId: after.robotId, verified: ok, item, total: after.total, enabled: after.enabled, ...(ok ? {} : { error: '已提交，但回读发现启用状态和写入内容不一致。' }) };
    }

    async function replaceWordDelete(args) {
      const id = replaceWordId(args);
      if (id === null) return { ok: false, error: '要传替换词 id（正整数）。' };
      const before = await replaceWordList();
      if (!before.ok) return before;
      const target = before.list.find((entry) => Number(entry.id) === id) || null;
      if (!target) return { ok: false, error: `没有 id 为 ${id} 的替换词。` };
      await replaceWordPost('delete', before.robotId, { id });
      const after = await replaceWordList();
      if (!after.ok) return after;
      const still = after.list.some((entry) => Number(entry.id) === id);
      return { ok: !still, robotId: after.robotId, verified: !still, deleted: target, total: after.total, enabled: after.enabled, ...(still ? { error: '已提交删除，但回读发现这条替换词还在。' } : {}) };
    }

    async function voiceTool(args) {
      const action = String(args.action || '').trim();
      try {
        switch (action) {
          case 'asr_get':
            return await asrGet();
          case 'asr_save':
            if (args.asrModelId === undefined && args.customHotwords === undefined) {
              return { ok: false, error: 'asr_save 至少要传 asrModelId 或 customHotwords 之一。' };
            }
            return await asrSave(args);
          case 'replace_list':
            return await replaceWordList();
          case 'replace_create':
            return await replaceWordCreate(args);
          case 'replace_update':
            return await replaceWordUpdate(args);
          case 'replace_status':
            return await replaceWordStatus(args);
          case 'replace_delete':
            return await replaceWordDelete(args);
          default:
            return { ok: false, error: `不认识的 action：${action}` };
        }
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    }

    // ---- 问答知识库（知识管理 → 问答）：FAQ 分组（问答知识分类）和 FAQ ----

    function faqText(value) {
      return String(value === null || value === undefined ? '' : value).trim();
    }

    function faqId(value) {
      const number = Number(value);
      return Number.isInteger(number) && number > 0 ? number : null;
    }

    function faqLines(value) {
      if (Array.isArray(value)) return value.map(faqText).filter(Boolean);
      if (typeof value === 'string') return value.split(/\r?\n/).map(faqText).filter(Boolean);
      return [];
    }

    function faqJsonPost(path, body) {
      return apiFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    }

    /** ${变量id} → 变量 id 数组（和页面里一样）。 */
    function faqVariables(text) {
      const ids = [];
      const re = /\$\{(-?\d+)\}/g;
      let match = re.exec(text);
      while (match) {
        const id = Number(match[1]);
        if (!ids.includes(id)) ids.push(id);
        match = re.exec(text);
      }
      return ids;
    }

    /** FAQ 分组：category/list 返回全部，按 parentId 拼成树；根节点的 parentId 记成 -1。 */
    async function faqCategories() {
      const data = await apiFetch(`${CATEGORY_API}/list`);
      const raw = Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
      const list = [];
      const visit = (items, parentHint) => {
        for (const item of Array.isArray(items) ? items : []) {
          if (!item || item.id === undefined || item.id === null) continue;
          const id = Number(item.id);
          if (!Number.isFinite(id)) continue;
          const rawParent = item.parentId !== undefined ? item.parentId : item.parentid;
          const parentId =
            parentHint !== undefined ? parentHint : rawParent === undefined || rawParent === null || Number(rawParent) <= 0 ? -1 : Number(rawParent);
          list.push({ id, name: faqText(item.name), parentId });
          if (Array.isArray(item.children) && item.children.length) visit(item.children, id);
        }
      };
      visit(raw);
      const byId = new Map(list.map((item) => [item.id, { id: item.id, name: item.name, parentId: item.parentId, children: [] }]));
      const roots = [];
      for (const node of byId.values()) {
        const parent = node.parentId === -1 ? null : byId.get(node.parentId);
        if (parent) parent.children.push(node);
        else roots.push(node);
      }
      return { list, tree: roots };
    }

    function faqCategoryLevel(list, id) {
      const byId = new Map(list.map((item) => [item.id, item]));
      let level = 1;
      let current = byId.get(id);
      const seen = new Set();
      while (current && current.parentId !== -1 && !seen.has(current.id)) {
        seen.add(current.id);
        const parent = byId.get(current.parentId);
        if (!parent) break;
        current = parent;
        level += 1;
      }
      return level;
    }

    async function faqCategoryCreate(args) {
      const name = faqText(args.name);
      if (!name) return { ok: false, error: '要填 FAQ 分组名称（name）。' };
      if ([...name].length > FAQ_LIMITS.categoryName) {
        return { ok: false, error: `FAQ 分组名称最多 ${FAQ_LIMITS.categoryName} 个字，现在 ${[...name].length} 个。` };
      }
      const parentId = args.parentId === undefined || args.parentId === null || args.parentId === '' ? -1 : Number(args.parentId);
      if (!Number.isInteger(parentId) || parentId < -1) return { ok: false, error: `parentId 不对：${args.parentId}。` };
      const before = await faqCategories();
      if (parentId !== -1) {
        if (!before.list.some((item) => item.id === parentId)) return { ok: false, error: `没有 id 为 ${parentId} 的 FAQ 分组。` };
        if (faqCategoryLevel(before.list, parentId) >= FAQ_LIMITS.categoryLevels) {
          return { ok: false, error: `最多支持 ${FAQ_LIMITS.categoryLevels} 级 FAQ 分组。` };
        }
      }
      const added = await faqJsonPost(`${CATEGORY_API}/add`, { name, parentId });
      const after = await faqCategories();
      const addedId = added && typeof added === 'object' ? faqId(added.id) : faqId(added);
      const oldIds = new Set(before.list.map((item) => item.id));
      const created =
        (addedId !== null ? after.list.find((item) => item.id === addedId) : null) ||
        after.list.find((item) => !oldIds.has(item.id) && item.name === name && item.parentId === parentId) ||
        null;
      if (!created) return { ok: true, verified: false, warning: '已提交，但回读没找到这个 FAQ 分组。' };
      return { ok: true, verified: true, category: created };
    }

    async function faqCategoryUpdate(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 分组 id（正整数）。' };
      const name = faqText(args.name);
      if (!name) return { ok: false, error: '要填 FAQ 分组名称（name）。' };
      if ([...name].length > FAQ_LIMITS.categoryName) {
        return { ok: false, error: `FAQ 分组名称最多 ${FAQ_LIMITS.categoryName} 个字，现在 ${[...name].length} 个。` };
      }
      const before = await faqCategories();
      if (!before.list.some((item) => item.id === id)) return { ok: false, error: `没有 id 为 ${id} 的 FAQ 分组。` };
      await faqJsonPost(`${CATEGORY_API}/edit`, { id, name });
      const after = await faqCategories();
      const item = after.list.find((entry) => entry.id === id) || null;
      if (!item || item.name !== name) {
        return { ok: false, verified: false, category: item, error: '已提交，但回读发现这个 FAQ 分组的名称和写入内容不一致。' };
      }
      return { ok: true, verified: true, category: item };
    }

    async function faqCategoryDelete(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 分组 id（正整数）。' };
      const before = await faqCategories();
      const target = before.list.find((item) => item.id === id) || null;
      if (!target) return { ok: false, error: `没有 id 为 ${id} 的 FAQ 分组。` };
      await faqJsonPost(`${CATEGORY_API}/delete`, { id });
      const after = await faqCategories();
      if (after.list.some((item) => item.id === id)) {
        return { ok: false, verified: false, error: '已提交删除，但回读发现这个 FAQ 分组还在。' };
      }
      return { ok: true, verified: true, deleted: target };
    }

    async function faqList(args) {
      const page = args.page === undefined || args.page === null ? 1 : Number(args.page);
      const pageSize = args.pageSize === undefined || args.pageSize === null ? 20 : Number(args.pageSize);
      if (!Number.isInteger(page) || page < 1) return { ok: false, error: `page 要填正整数，现在是 ${args.page}。` };
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
        return { ok: false, error: `pageSize 要在 1 到 200 之间，现在是 ${args.pageSize}。` };
      }
      const params = { page, pageSize };
      if (args.keyword !== undefined && args.keyword !== null && String(args.keyword).trim()) params.keyword = String(args.keyword).trim();
      if (args.status !== undefined && args.status !== null && args.status !== '') {
        const status = Number(args.status);
        if (status !== 0 && status !== 1) return { ok: false, error: `status 只能是 0（启用）或 1（停用），现在是 ${args.status}。` };
        params.status = status;
      }
      if (args.categoryId !== undefined && args.categoryId !== null && args.categoryId !== '') {
        const categoryId = faqId(args.categoryId);
        if (categoryId === null) return { ok: false, error: `categoryId 不对：${args.categoryId}。` };
        params.categoryId = categoryId;
      }
      const data = await apiFetch(apiUrl(`${KNOWLEDGE_API}/list`, params));
      const list = Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
      const total = data && !Array.isArray(data) && typeof data.total === 'number' ? data.total : list.length;
      return { ok: true, total, page, pageSize, list };
    }

    async function faqGet(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 的 id（正整数）。' };
      const data = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      if (!data || typeof data !== 'object') return { ok: false, error: `没有读到 id 为 ${id} 的 FAQ。` };
      return { ok: true, faq: data };
    }

    async function faqFindByText(standardQa, categoryId) {
      try {
        const data = await apiFetch(apiUrl(`${KNOWLEDGE_API}/list`, { page: 1, pageSize: 50, keyword: standardQa, categoryId }));
        const list = Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
        return list.filter((item) => faqText(item.standardQa) === standardQa);
      } catch (error) {
        return [];
      }
    }

    function faqActionTypeOf(value) {
      let raw = value;
      if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) raw = Number(raw.trim());
      if (typeof raw === 'string') {
        const label = raw.trim();
        if (Object.prototype.hasOwnProperty.call(FAQ_ACTION_LABELS, label)) return { value: FAQ_ACTION_LABELS[label] };
        return { error: `actionType 不认识「${value}」。只能是 ${FAQ_ACTION_TYPES.join(' / ')}，或写中文：${Object.keys(FAQ_ACTION_LABELS).join('、')}` };
      }
      if (FAQ_ACTION_TYPES.includes(raw)) return { value: raw };
      return { error: `actionType 只能是 ${FAQ_ACTION_TYPES.join(' / ')}，现在是 ${JSON.stringify(value)}` };
    }

    /**
     * 校验并按页面保存时的格式拼 knowledge/save 的 body（页面脚本里的 th 函数，2026-12-16 确认）。
     * current 是编辑前的详情（新建传 null）。返回 { body } 或 { problem }。
     */
    async function buildFaqBody(input, current) {
      const pick = (key, fallback) => (input[key] !== undefined ? input[key] : current && current[key] !== undefined ? current[key] : fallback);
      const problems = [];
      const categoryId = faqId(pick('categoryId', null));
      if (categoryId === null) problems.push('categoryId（FAQ 所属分组 id）必填，且要是正整数');
      const standardQa = faqText(pick('standardQa', ''));
      if (!standardQa) problems.push('standardQa（标准问）不能为空');
      else if ([...standardQa].length > FAQ_LIMITS.standardQa) problems.push(`标准问最多 ${FAQ_LIMITS.standardQa} 个字符，现在 ${[...standardQa].length} 个`);
      const corpus = faqLines(pick('corpus', []));
      for (const line of corpus) {
        if ([...line].length > FAQ_LIMITS.corpus) problems.push(`问法语料每条最多 ${FAQ_LIMITS.corpus} 个字符，现在有一条 ${[...line].length} 个`);
      }
      const keywords = faqLines(pick('keywords', []));
      if (!corpus.length && !keywords.length) problems.push('关键词 / 正则（keywords）和问法语料（corpus）至少要填一个');
      const voiceText = faqText(pick('voiceText', ''));
      if (!voiceText) problems.push('voiceText（回复话术）不能为空');
      else if ([...voiceText].length > FAQ_LIMITS.voiceText) problems.push(`回复话术最多 ${FAQ_LIMITS.voiceText} 个字符，现在 ${[...voiceText].length} 个`);
      const classifyRaw = pick('attributeClassifyId', 1);
      const attributeClassifyId = Number(classifyRaw === null || classifyRaw === '' ? 1 : classifyRaw);
      if (![1, 2, 3].includes(attributeClassifyId)) problems.push('attributeClassifyId 只能是 1（常规知识）、2（敏感词）或 3（寒暄词）');
      const actionParsed = faqActionTypeOf(pick('actionType', 0));
      if (actionParsed.error) problems.push(actionParsed.error);
      const actionType = actionParsed.value;
      let targetId = pick('targetId', null);
      if (targetId === '' || targetId === undefined) targetId = null;
      const needsTarget = [3, 4, 7].includes(actionType);
      if (needsTarget && (targetId === null || String(targetId).trim() === '')) {
        problems.push(`actionType 选「${FAQ_ACTION_NAMES[actionType]}」时要传 targetId（转接对象 id）`);
      }
      if (!needsTarget) targetId = null;
      let allowInterrupt = pick('allowInterrupt', null);
      if (allowInterrupt === '') allowInterrupt = null;
      if (allowInterrupt !== null && allowInterrupt !== undefined) allowInterrupt = Number(allowInterrupt);
      if (allowInterrupt !== null && allowInterrupt !== undefined && allowInterrupt !== 0 && allowInterrupt !== 1) {
        problems.push('allowInterrupt 只能是 1（允许打断）、0（不允许）或 null');
      }
      let interruptPercent = pick('interruptPercent', null);
      if (allowInterrupt === 1) {
        const percent = Number(interruptPercent);
        if (interruptPercent === null || interruptPercent === undefined || interruptPercent === '' || !Number.isInteger(percent) || percent < 0 || percent > 100) {
          problems.push('allowInterrupt 为 1 时要传 interruptPercent（0~100 的整数）');
        }
        interruptPercent = percent;
      } else {
        interruptPercent = null;
      }
      if (allowInterrupt === undefined) allowInterrupt = null;
      let extraConfig = pick('extraConfig', {});
      if (extraConfig === null || extraConfig === undefined) extraConfig = {};
      if (typeof extraConfig !== 'object' || Array.isArray(extraConfig)) problems.push('extraConfig 要传对象（没有就传 {} 或不传）');
      if (problems.length) return { problem: problems.join('；') };
      return {
        body: {
          id: current && current.id !== undefined ? current.id : null,
          attributeClassifyId,
          categoryId,
          standardQa,
          corpus,
          voiceText,
          variableId: faqVariables(voiceText),
          actionType,
          targetId,
          keywords,
          allowInterrupt,
          interruptPercent,
          extraConfig,
        },
      };
    }

    async function faqCheckRepeat(text, id) {
      const data = await faqJsonPost(`${KNOWLEDGE_API}/checkRepeat`, { text, id: id === undefined ? null : id });
      const success = data && data.success !== undefined ? Number(data.success) : 1;
      const message = data && Array.isArray(data.failInfo) && data.failInfo[0] ? String(data.failInfo[0]) : '';
      return { duplicate: success === 0, message };
    }

    async function faqCreate(args) {
      const built = await buildFaqBody(args, null);
      if (built.problem) return { ok: false, error: `整批未写入：${built.problem}` };
      const body = built.body;
      const cats = await faqCategories();
      if (!cats.list.some((item) => item.id === body.categoryId)) {
        return { ok: false, error: `没有 id 为 ${body.categoryId} 的 FAQ 分组。先用 category_list 查看，或 category_create 新建。` };
      }
      const repeat = await faqCheckRepeat(body.standardQa, null);
      if (repeat.duplicate) return { ok: false, error: repeat.message || `标准问「${body.standardQa}」已存在（重复）。` };
      const saved = await faqJsonPost(`${KNOWLEDGE_API}/save`, body);
      const savedId = saved && typeof saved === 'object' ? faqId(saved.id) : null;
      const found = await faqFindByText(body.standardQa, body.categoryId);
      const faq = (savedId !== null ? found.find((item) => Number(item.id) === savedId) : null) || found.find((item) => Number(item.categoryId) === body.categoryId) || found[0] || null;
      if (!faq) return { ok: true, verified: false, ...(savedId !== null ? { id: savedId } : {}), warning: '已提交，但回读列表没找到这条 FAQ。' };
      return { ok: true, verified: true, faq, id: faq.id };
    }

    function faqMismatched(body, after) {
      if (!after || typeof after !== 'object') return ['回读失败'];
      const mismatched = [];
      const same = (name, a, b) => {
        if (JSON.stringify(a) !== JSON.stringify(b)) mismatched.push(name);
      };
      same('标准问', body.standardQa, faqText(after.standardQa));
      same('回复话术', body.voiceText, faqText(after.voiceText));
      same('问法语料', body.corpus, faqLines(after.corpus));
      same('关键词', body.keywords, faqLines(after.keywords));
      same('所属分组', Number(body.categoryId), Number(after.categoryId));
      same('回答后动作', Number(body.actionType), Number(after.actionType));
      if (Number(after.attributeClassifyId) !== Number(body.attributeClassifyId)) mismatched.push('知识类型');
      return mismatched;
    }

    async function faqUpdate(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 的 id（正整数）。' };
      let current = null;
      try {
        current = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        return { ok: false, error: `读取原 FAQ 失败：${errorText(error)}` };
      }
      if (!current || typeof current !== 'object') return { ok: false, error: `没有 id 为 ${id} 的 FAQ。` };
      const built = await buildFaqBody(args, current);
      if (built.problem) return { ok: false, error: `整批未写入：${built.problem}` };
      const body = built.body;
      const cats = await faqCategories();
      if (!cats.list.some((item) => item.id === body.categoryId)) return { ok: false, error: `没有 id 为 ${body.categoryId} 的 FAQ 分组。` };
      if (body.standardQa !== faqText(current.standardQa)) {
        const repeat = await faqCheckRepeat(body.standardQa, id);
        if (repeat.duplicate) return { ok: false, error: repeat.message || `标准问「${body.standardQa}」已存在（重复）。` };
      }
      await faqJsonPost(`${KNOWLEDGE_API}/save`, body);
      let after = null;
      try {
        after = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        after = null;
      }
      const mismatched = faqMismatched(body, after);
      if (mismatched.length) {
        return { ok: false, verified: false, faq: after || undefined, error: `已提交保存，但回读发现这些字段和写入内容不一致：${mismatched.join('、')}` };
      }
      return { ok: true, verified: true, faq: after };
    }

    async function faqDelete(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 的 id（正整数）。' };
      let current = null;
      try {
        current = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        current = null;
      }
      if (!current || typeof current !== 'object') return { ok: false, error: `没有 id 为 ${id} 的 FAQ。` };
      await faqJsonPost(`${KNOWLEDGE_API}/batch`, { ids: [id], type: FAQ_BATCH_DELETE });
      let remaining = null;
      try {
        remaining = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        remaining = null;
      }
      if (remaining && typeof remaining === 'object') return { ok: false, verified: false, error: '已提交删除，但回读发现这条 FAQ 还在。' };
      return { ok: true, verified: true, deleted: { id, standardQa: current.standardQa } };
    }

    async function faqSetStatus(args) {
      const id = faqId(args.id);
      if (id === null) return { ok: false, error: '要传 FAQ 的 id（正整数）。' };
      let raw = args.status !== undefined ? args.status : args.enableStatus;
      if (raw === '启用') raw = 0;
      else if (raw === '停用') raw = 1;
      const status = Number(raw);
      if (status !== 0 && status !== 1) return { ok: false, error: `status 只能是 0（启用）或 1（停用），现在是 ${args.status}。` };
      let current = null;
      try {
        current = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        current = null;
      }
      if (!current || typeof current !== 'object') return { ok: false, error: `没有 id 为 ${id} 的 FAQ。` };
      await faqJsonPost(`${KNOWLEDGE_API}/batch`, { ids: [id], type: status === 0 ? FAQ_BATCH_ENABLE : FAQ_BATCH_DISABLE });
      let after = null;
      try {
        after = await apiFetch(apiUrl(`${KNOWLEDGE_API}/detail`, { id }));
      } catch (error) {
        after = null;
      }
      if (!after || typeof after !== 'object' || Number(after.status) !== status) {
        return { ok: false, verified: false, faq: after || undefined, error: '已提交，但回读发现启用状态和写入内容不一致。' };
      }
      return { ok: true, verified: true, faq: after };
    }

    async function faqTool(args) {
      const action = String(args.action || '').trim();
      try {
        switch (action) {
          case 'category_list': {
            const cats = await faqCategories();
            return { ok: true, total: cats.list.length, list: cats.list, tree: cats.tree };
          }
          case 'category_create':
            return await faqCategoryCreate(args);
          case 'category_update':
            return await faqCategoryUpdate(args);
          case 'category_delete':
            return await faqCategoryDelete(args);
          case 'list':
            return await faqList(args);
          case 'get':
            return await faqGet(args);
          case 'create':
            return await faqCreate(args);
          case 'update':
            return await faqUpdate(args);
          case 'delete':
            return await faqDelete(args);
          case 'set_status':
            return await faqSetStatus(args);
          default:
            return { ok: false, error: `不认识的 action：${action}` };
        }
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    }

    async function call(method, params) {
      const args = params || {};
      // 服务端按 robot 选标签页；万一选错，也不能落到这个页面的机器人上。
      if (args.robot && String(args.robot) !== robotId()) {
        return { ok: false, error: `这个页面是机器人 ${robotId() || '（未识别）'}，不是机器人 ${args.robot}。请打开机器人 ${args.robot} 的配置页。` };
      }
      switch (method) {
        case 'status':
          return status(args);
        case 'overview':
          return overview();
        case 'publish':
          return publish(args);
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
        case 'reload_page':
          return reloadPage(args);
        case 'restore':
          return restoreSelection(args);
        case 'huru_variable':
          return variableTool(args);
        case 'voice':
          return voiceTool(args);
        case 'faq':
          return faqTool(args);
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
