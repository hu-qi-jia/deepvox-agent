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
    pageUrl: $('page-url'),
    recheck: $('recheck'),
    status: $('save-status'),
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

    await runDiagnosis();
  })().catch((error) => {
    console.error('[呼入机器人助手] 配置页初始化失败：', error);
    showDiagnosisMessage(`配置读取失败：${error && error.message ? error.message : error}`);
  });
})();
