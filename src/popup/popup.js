// 配置页逻辑：功能开关、要展开的字段、模型配置。
//
// 约定：
// - 开关和字段改动即时保存到 chrome.storage.local，没有「未保存」状态
// - 模型配置要点「保存并授权」才落盘：申请接口域名的主机权限必须在点击的同一个手势里发起
// - 页面上的内容一律用 textContent 写入，不拼 HTML
// - 模型请求一律交给后台（src/background.js），配置页不直接发请求

(() => {
  'use strict';

  const { getStore } = PromptConfig;
  const { MODEL_CHAT, MCP_STATUS } = PromptMessages;
  const { KNOWN_FIELDS, fieldLabel } = PromptFields;
  const client = PromptModelClient;

  const EFFORT_OPTIONS = [
    ['off', '关闭（最快）'],
    ['low', '最低（默认）'],
    ['medium', '中'],
    ['high', '高'],
  ];

  const $ = (id) => document.getElementById(id);
  const els = {
    enabled: $('enabled'),
    select: $('field-select'),
    selectButton: $('field-select-button'),
    selectValue: $('field-select-value'),
    selectMenu: $('field-select-menu'),
    modelUse: $('model-use'),
    modelFields: $('model-fields'),
    modelBaseUrl: $('model-base-url'),
    modelApiKey: $('model-api-key'),
    modelName: $('model-name'),
    effortSelect: $('effort-select'),
    effortButton: $('effort-select-button'),
    effortValue: $('effort-select-value'),
    effortMenu: $('effort-select-menu'),
    modelSave: $('model-save'),
    modelTest: $('model-test'),
    modelClear: $('model-clear'),
    modelStatus: $('model-status'),
    mcpState: $('mcp-state'),
    status: $('save-status'),
  };

  let config = null;
  let statusTimer = null;
  // 思考强度的当前值：选完立即保存，但不重渲染模型表单（避免覆盖还没保存的接口地址 / Key）。
  let effortValue = 'low';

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

  // ---- 通用下拉（字段白名单、思考强度共用） ----

  /**
   * 把一组「按钮 + 菜单」绑成下拉：点按钮开合，点外面或按 Esc 关闭。
   * @returns {{open: Function, close: Function, toggle: Function}}
   */
  function createMenu({ root, button, menu }) {
    let open = false;

    // 菜单移到 body 下当浮层：不会被后面的模块盖住，也不会被卡片的边界裁掉。
    document.body.appendChild(menu);

    /** 按按钮的位置摆放菜单：下方放不下就向上开，高度不超过可用空间。 */
    function place() {
      if (!open) return;
      const rect = button.getBoundingClientRect();
      const width = Math.round(rect.width);
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const useBelow = below >= above;
      const space = Math.max(24, useBelow ? below : above);
      const maxHeight = Math.min(260, space);

      menu.style.width = `${width}px`;
      menu.style.maxHeight = `${maxHeight}px`;
      const height = Math.min(menu.offsetHeight, maxHeight);
      const rawTop = useBelow ? rect.bottom + 4 : rect.top - height - 4;
      const top = Math.max(8, Math.min(rawTop, window.innerHeight - height - 8));
      const rawLeft = rect.left;
      const left = Math.max(8, Math.min(rawLeft, window.innerWidth - width - 8));

      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
    }

    function close() {
      if (!open) return;
      open = false;
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', onDocumentMouseDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    }

    function openMenu() {
      if (open) return;
      open = true;
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      place();
      document.addEventListener('mousedown', onDocumentMouseDown);
      document.addEventListener('keydown', onDocumentKeyDown);
      window.addEventListener('scroll', place, true);
      window.addEventListener('resize', place);
    }

    function onDocumentMouseDown(event) {
      if (root.contains(event.target)) return;
      close();
    }

    function onDocumentKeyDown(event) {
      if (event.key !== 'Escape') return;
      close();
      button.focus();
    }

    function toggle() {
      if (open) close();
      else openMenu();
    }

    button.addEventListener('click', toggle);
    return { open: openMenu, close, toggle };
  }

  // ---- 要展开的字段 ----

  /** 下拉里列出的字段：已知字段在前，配置里有但不认识的跟在后面（按 id 显示，方便去掉）。 */
  function fieldEntries() {
    const entries = Object.keys(KNOWN_FIELDS).map((id) => ({ id, name: fieldLabel(id) }));
    for (const id of config.fields) {
      if (!entries.some((entry) => entry.id === id)) entries.push({ id, name: id });
    }
    return entries;
  }

  function renderFields() {
    const names = config.fields.map((id) => fieldLabel(id));
    els.selectValue.textContent = names.length ? names.join('、') : '未选择字段';
    els.selectValue.classList.toggle('is-empty', names.length === 0);

    els.selectMenu.textContent = '';
    for (const entry of fieldEntries()) {
      const selected = config.fields.includes(entry.id);
      const option = el('button', 'select-option');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', selected ? 'true' : 'false');
      option.appendChild(el('span', 'select-check', '✓'));
      option.appendChild(el('span', 'select-name', entry.name));
      option.addEventListener('click', () => toggleField(entry.id));
      els.selectMenu.appendChild(option);
    }
  }

  async function toggleField(id) {
    const fields = config.fields.includes(id)
      ? config.fields.filter((field) => field !== id)
      : [...config.fields, id];
    await update({ fields });
  }

  // ---- 模型配置 ----

  function effortLabel(value) {
    const found = EFFORT_OPTIONS.find(([key]) => key === value);
    return found ? found[1] : value;
  }

  function renderEffortMenu() {
    els.effortValue.textContent = effortLabel(effortValue);
    els.effortMenu.textContent = '';
    for (const [value, label] of EFFORT_OPTIONS) {
      const option = el('button', 'select-option');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', value === effortValue ? 'true' : 'false');
      option.appendChild(el('span', 'select-check', '✓'));
      option.appendChild(el('span', 'select-name', label));
      option.addEventListener('click', () => chooseEffort(value));
      els.effortMenu.appendChild(option);
    }
  }

  async function chooseEffort(value) {
    effortMenu.close();
    const previous = config.model.effort;
    effortValue = value;
    renderEffortMenu();

    // 思考强度单独即时保存；不调 render()，免得把表单里还没保存的接口地址 / Key 覆盖掉。
    try {
      config = await getStore().save({ model: { effort: value } });
      flash('已保存');
    } catch (error) {
      effortValue = previous;
      renderEffortMenu();
      flash('保存失败', true);
      console.error('[呼入机器人助手] 保存思考强度失败：', error);
    }
  }

  function renderModel() {
    els.modelUse.checked = config.useModel;
    els.modelFields.hidden = !config.useModel;
    if (!config.useModel) els.modelStatus.hidden = true;
    els.modelBaseUrl.value = config.model.baseUrl;
    els.modelApiKey.value = config.model.apiKey;
    els.modelName.value = config.model.model;
    effortValue = config.model.effort;
    renderEffortMenu();
  }

  function readModelForm() {
    return {
      baseUrl: els.modelBaseUrl.value.trim(),
      apiKey: els.modelApiKey.value.trim(),
      model: els.modelName.value.trim(),
      effort: effortValue,
    };
  }

  function sameModel(a, b) {
    const clean = (url) => url.trim().replace(/\/+$/, '');
    return clean(a.baseUrl) === clean(b.baseUrl)
      && a.apiKey.trim() === b.apiKey.trim()
      && a.model.trim() === b.model.trim()
      && a.effort === b.effort;
  }

  /** kind: 'ok' | 'bad' | 'warn'，不传就是中性的说明。 */
  function showModelStatus(text, kind) {
    els.modelStatus.hidden = false;
    els.modelStatus.textContent = text;
    els.modelStatus.className = `model-status${kind ? ` is-${kind}` : ''}`;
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
    renderModel();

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
    renderModel();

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

  // ---- Claude Code 连接状态 ----

  function renderMcp(state) {
    const connected = !!state && state.connected === true;
    els.mcpState.textContent = connected ? '已连接' : '未连接';
    els.mcpState.className = `bridge-status ${connected ? 'is-ok' : 'is-bad'}`;
    els.mcpState.title = connected
      ? state.pageUrl
        ? `页面：${state.pageUrl}`
        : '本地 MCP 服务器已连接'
      : (state && state.error) || '在 Claude Code 里打开本项目，本地服务会自动启动；打开配置页后扩展会自动重连';
  }

  async function refreshMcp() {
    let state = null;
    try {
      state = await chrome.runtime.sendMessage({ type: MCP_STATUS });
    } catch (error) {
      state = null;
    }
    renderMcp(state);
  }

  // ---- 公共 ----

  function render() {
    els.enabled.checked = config.enabled;
    renderFields();
    renderModel();
  }

  async function update(patch) {
    try {
      config = await getStore().save(patch);
      render();
      flash('已保存');
    } catch (error) {
      flash('保存失败', true);
      console.error('[呼入机器人助手] 保存配置失败：', error);
    }
  }

  const fieldMenu = createMenu({ root: els.select, button: els.selectButton, menu: els.selectMenu });
  const effortMenu = createMenu({ root: els.effortSelect, button: els.effortButton, menu: els.effortMenu });

  (async () => {
    config = await getStore().load();
    render();
    refreshMcp();
    setInterval(refreshMcp, 2000);

    // createMenu 已经绑了按钮的开合，这里不用再绑。
    void fieldMenu;
    els.enabled.addEventListener('change', () => update({ enabled: els.enabled.checked }));
    els.modelUse.addEventListener('change', () => update({ useModel: els.modelUse.checked }));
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
  })().catch((error) => {
    console.error('[呼入机器人助手] 配置页初始化失败：', error);
    flash('配置读取失败', true);
  });
})();
