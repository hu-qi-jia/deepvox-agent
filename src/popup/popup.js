// 配置页逻辑：功能开关、字段白名单、模型配置、当前页面诊断。
//
// 约定：
// - 开关和白名单改动即时保存到 chrome.storage.local，没有「未保存」状态
// - 模型配置要点「保存并授权」才落盘：申请接口域名的主机权限必须在点击的同一个手势里发起
// - 页面上的内容一律用 textContent 写入，不拼 HTML
// - 诊断通过 chrome.tabs.sendMessage 问当前标签页的内容脚本
// - 模型请求一律交给后台（src/background.js），配置页不直接发请求

(() => {
  'use strict';

  const { getStore } = PromptConfig;
  const { DIAGNOSE, MODEL_CHAT } = PromptMessages;
  const { KNOWN_FIELDS, fieldLabel } = PromptFields;
  const client = PromptModelClient;

  const $ = (id) => document.getElementById(id);
  const els = {
    enabled: $('enabled'),
    list: $('field-list'),
    newField: $('new-field'),
    addField: $('add-field'),
    known: $('known-fields'),
    diagnostics: $('diagnostics'),
    pageUrl: $('page-url'),
    recheck: $('recheck'),
    status: $('save-status'),
    modelBaseUrl: $('model-base-url'),
    modelApiKey: $('model-api-key'),
    modelName: $('model-name'),
    modelSave: $('model-save'),
    modelTest: $('model-test'),
    modelClear: $('model-clear'),
    modelStatus: $('model-status'),
  };

  const STATUS_TEXT = { ok: '已找到', hidden: '未展开', missing: '未找到', changed: '结构不符' };
  const STATUS_CLASS = { ok: 'is-ok', hidden: 'is-warn', missing: 'is-bad', changed: 'is-bad' };

  let config = null;
  let statusTimer = null;

  function el(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function flash(text, isError) {
    els.status.textContent = text;
    els.status.classList.toggle('is-error', !!isError);
    els.status.classList.add('is-shown');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      els.status.classList.remove('is-shown');
    }, 1600);
  }

  function renderKnownOptions() {
    for (const [id, info] of Object.entries(KNOWN_FIELDS)) {
      const option = document.createElement('option');
      option.value = id;
      option.label = info.name;
      els.known.appendChild(option);
    }
  }

  function renderFields() {
    els.list.textContent = '';
    if (config.fields.length === 0) {
      els.list.appendChild(el('li', 'row row-empty', '白名单为空，页面上不会出现按钮'));
      return;
    }
    for (const id of config.fields) {
      const li = el('li', 'row');
      const main = el('div', 'row-main');
      main.appendChild(el('span', 'row-label', fieldLabel(id)));
      main.appendChild(el('code', 'row-sub', id));

      const remove = el('button', 'remove-btn', '移除');
      remove.type = 'button';
      remove.setAttribute('aria-label', `移除 ${fieldLabel(id)}`);
      remove.addEventListener('click', () => {
        update({ fields: config.fields.filter((field) => field !== id) }, true);
      });

      li.appendChild(main);
      li.appendChild(remove);
      els.list.appendChild(li);
    }
  }

  function render() {
    els.enabled.checked = config.enabled;
    renderFields();
    renderModel();
  }

  // ---- 模型配置 ----

  function renderModel() {
    els.modelBaseUrl.value = config.model.baseUrl;
    els.modelApiKey.value = config.model.apiKey;
    els.modelName.value = config.model.model;
  }

  function readModelForm() {
    return {
      baseUrl: els.modelBaseUrl.value.trim(),
      apiKey: els.modelApiKey.value.trim(),
      model: els.modelName.value.trim(),
    };
  }

  function sameModel(a, b) {
    const clean = (url) => url.trim().replace(/\/+$/, '');
    return clean(a.baseUrl) === clean(b.baseUrl)
      && a.apiKey.trim() === b.apiKey.trim()
      && a.model.trim() === b.model.trim();
  }

  /** kind: 'ok' | 'bad' | 'warn'，不传就是中性的说明。 */
  function showModelStatus(text, kind) {
    els.modelStatus.hidden = false;
    els.modelStatus.textContent = text;
    els.modelStatus.className = `footnote model-status${kind ? ` is-${kind}` : ''}`;
  }

  async function requestOrigin(origin) {
    try {
      return await chrome.permissions.request({ origins: [origin] });
    } catch (error) {
      console.error('[呼入机器人助手] 申请接口域名权限失败：', error);
      return false;
    }
  }

  async function saveModel() {
    const model = readModelForm();
    const problems = client.validateModel(model);
    if (problems.length) {
      showModelStatus(`${problems.join('；')}。`, 'bad');
      return;
    }

    // 先申请权限再保存：申请必须发生在点击的同一个手势里。
    const granted = await requestOrigin(client.originPattern(model.baseUrl));

    try {
      config = await getStore().save({ model });
    } catch (error) {
      console.error('[呼入机器人助手] 保存模型配置失败：', error);
      showModelStatus('保存失败。', 'bad');
      return;
    }
    render();

    const host = client.hostOf(model.baseUrl);
    if (granted) {
      showModelStatus(`已保存，已获得访问 ${host} 的权限。`, 'ok');
    } else {
      showModelStatus(`已保存，但还没有获得访问 ${host} 的权限。再点一次「保存并授权」，在 Chrome 的提示里选「允许」。`, 'warn');
    }
  }

  async function testModel() {
    if (!sameModel(readModelForm(), config.model)) {
      showModelStatus('表单里有改动，请先点「保存并授权」。', 'warn');
      return;
    }
    const problems = client.validateModel(config.model);
    if (problems.length) {
      showModelStatus(`${problems.join('；')}。`, 'bad');
      return;
    }

    els.modelTest.disabled = true;
    showModelStatus('正在连接…');

    let response;
    try {
      response = await chrome.runtime.sendMessage({ type: MODEL_CHAT, purpose: 'ping' });
    } catch (error) {
      console.error('[呼入机器人助手] 测试连接失败：', error);
      showModelStatus('后台没有响应，请到 chrome://extensions 重新加载本扩展后再试。', 'bad');
      return;
    } finally {
      els.modelTest.disabled = false;
    }

    if (response && response.ok) {
      const reply = String(response.text).trim().replace(/\s+/g, ' ').slice(0, 20);
      showModelStatus(`连接成功，模型回复「${reply}」。`, 'ok');
    } else {
      showModelStatus((response && response.error) || '没有收到后台的回复。', 'bad');
    }
  }

  async function clearModel() {
    const previous = config.model;
    try {
      config = await getStore().save({ model: { baseUrl: '', apiKey: '', model: '' } });
    } catch (error) {
      console.error('[呼入机器人助手] 清除模型配置失败：', error);
      showModelStatus('清除失败。', 'bad');
      return;
    }
    render();

    const origin = client.originPattern(previous.baseUrl);
    if (origin) {
      try {
        await chrome.permissions.remove({ origins: [origin] });
      } catch (error) {
        // 撤不掉也不影响使用，下次保存时会重新申请。
      }
    }
    showModelStatus('已清除模型配置。');
  }

  async function update(patch, rediagnose) {
    try {
      config = await getStore().save(patch);
      render();
      flash('已保存');
      if (rediagnose) await runDiagnosis();
    } catch (error) {
      flash('保存失败', true);
      console.error('[呼入机器人助手] 保存配置失败：', error);
    }
  }

  async function addField() {
    const id = els.newField.value.trim();
    if (!id) return;
    if (config.fields.includes(id)) {
      flash('已在白名单里');
      return;
    }
    els.newField.value = '';
    await update({ fields: [...config.fields, id] }, true);
  }

  function showDiagnosisMessage(text) {
    els.diagnostics.textContent = '';
    els.diagnostics.appendChild(el('div', 'row row-message', text));
  }

  function renderReport(report) {
    els.pageUrl.hidden = !report.url;
    els.pageUrl.textContent = report.url || '';

    if (report.fields.length === 0) {
      showDiagnosisMessage('白名单为空，页面上不会出现按钮。');
      return;
    }

    els.diagnostics.textContent = '';
    for (const field of report.fields) {
      const row = el('div', `row row-diag ${STATUS_CLASS[field.status] || 'is-bad'}`);
      row.appendChild(el('span', 'diag-dot'));

      const main = el('div', 'row-main');
      main.appendChild(el('span', 'row-label', field.name));
      if (field.name !== field.id) main.appendChild(el('code', 'row-sub', field.id));
      if (field.reason) main.appendChild(el('span', 'row-note', field.reason));
      row.appendChild(main);

      row.appendChild(el('span', 'badge', STATUS_TEXT[field.status] || field.status));
      els.diagnostics.appendChild(row);
    }
  }

  async function runDiagnosis() {
    els.pageUrl.hidden = true;
    showDiagnosisMessage('检测中…');

    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (error) {
      console.error('[呼入机器人助手] 读取当前标签页失败：', error);
      showDiagnosisMessage('读取当前标签页失败。');
      return;
    }
    if (!tab || typeof tab.id !== 'number') {
      showDiagnosisMessage('找不到当前标签页。');
      return;
    }

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { type: DIAGNOSE });
    } catch (error) {
      // 目标页没有内容脚本：不是机器人配置页，或扩展刚加载、页面还没刷新。
      showDiagnosisMessage('当前标签页不是机器人配置页。插件只在 b.163.com/deepvox/agentbot 生效；如果刚重新加载过扩展，请刷新页面。');
      return;
    }

    if (!response || !response.ok || !response.report) {
      showDiagnosisMessage('内容脚本没有返回诊断结果，请刷新页面后重试。');
      return;
    }
    renderReport(response.report);
  }

  (async () => {
    renderKnownOptions();
    config = await getStore().load();
    render();

    els.enabled.addEventListener('change', () => update({ enabled: els.enabled.checked }, false));
    els.addField.addEventListener('click', addField);
    els.newField.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      addField();
    });
    els.recheck.addEventListener('click', runDiagnosis);
    els.modelSave.addEventListener('click', saveModel);
    els.modelTest.addEventListener('click', testModel);
    els.modelClear.addEventListener('click', clearModel);
    for (const input of [els.modelBaseUrl, els.modelApiKey, els.modelName]) {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        saveModel();
      });
    }

    await runDiagnosis();
  })().catch((error) => {
    console.error('[呼入机器人助手] 配置页初始化失败：', error);
    showDiagnosisMessage(`配置读取失败：${error && error.message ? error.message : error}`);
  });
})();
