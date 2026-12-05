// 配置页逻辑：功能开关、字段白名单、当前页面诊断。
//
// 约定：
// - 所有改动即时保存到 chrome.storage.local，没有「未保存」状态
// - 页面上的内容一律用 textContent 写入，不拼 HTML
// - 诊断通过 chrome.tabs.sendMessage 问当前标签页的内容脚本

(() => {
  'use strict';

  const { getStore } = PromptConfig;
  const { DIAGNOSE } = PromptMessages;
  const { KNOWN_FIELDS, fieldLabel } = PromptFields;

  const $ = (id) => document.getElementById(id);
  const els = {
    enabled: $('enabled'),
    list: $('field-list'),
    newField: $('new-field'),
    addField: $('add-field'),
    known: $('known-fields'),
    diagnostics: $('diagnostics'),
    recheck: $('recheck'),
    status: $('save-status'),
  };

  const STATUS_TEXT = { ok: '已找到', hidden: '未展开', missing: '未找到', changed: '结构不符' };
  const STATUS_CLASS = { ok: 'ok', hidden: 'warn', missing: 'bad', changed: 'bad' };

  let config = null;
  let statusTimer = null;

  function flash(text) {
    els.status.textContent = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      els.status.textContent = '';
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
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '白名单为空，页面上不会出现按钮';
      els.list.appendChild(li);
      return;
    }
    for (const id of config.fields) {
      const li = document.createElement('li');

      const name = document.createElement('span');
      name.className = 'field-name';
      name.textContent = fieldLabel(id);

      const code = document.createElement('code');
      code.textContent = id;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link danger';
      remove.textContent = '移除';
      remove.addEventListener('click', () => {
        update({ fields: config.fields.filter((field) => field !== id) }, true);
      });

      li.append(name, code, remove);
      els.list.appendChild(li);
    }
  }

  function render() {
    els.enabled.checked = config.enabled;
    renderFields();
  }

  async function update(patch, rediagnose) {
    try {
      config = await getStore().save(patch);
      render();
      flash('已保存');
      if (rediagnose) await runDiagnosis();
    } catch (error) {
      flash('保存失败');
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
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = text;
    els.diagnostics.appendChild(p);
  }

  function renderReport(report) {
    els.diagnostics.textContent = '';

    const url = document.createElement('p');
    url.className = 'page-url';
    url.textContent = report.url;
    els.diagnostics.appendChild(url);

    if (report.fields.length === 0) {
      showDiagnosisMessage('白名单为空，页面上不会出现按钮。');
      return;
    }

    for (const field of report.fields) {
      const row = document.createElement('div');
      row.className = `diag-row ${STATUS_CLASS[field.status] || 'bad'}`;

      const head = document.createElement('div');
      head.className = 'diag-head';

      const title = document.createElement('span');
      title.className = 'diag-title';
      title.textContent = field.name === field.id ? field.id : `${field.name} · ${field.id}`;

      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = STATUS_TEXT[field.status] || field.status;

      head.append(title, badge);
      row.appendChild(head);

      if (field.reason) {
        const reason = document.createElement('p');
        reason.textContent = field.reason;
        row.appendChild(reason);
      }

      els.diagnostics.appendChild(row);
    }
  }

  async function runDiagnosis() {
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

    await runDiagnosis();
  })().catch((error) => {
    console.error('[呼入机器人助手] 配置页初始化失败：', error);
    showDiagnosisMessage(`配置读取失败：${error && error.message ? error.message : error}`);
  });
})();
