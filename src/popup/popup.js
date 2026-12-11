// 配置页逻辑：要展开的字段、模型配置。
//
// 约定：
// - 字段改动即时保存到 chrome.storage.local，没有「未保存」状态
// - 模型配置要点「保存并授权」才落盘：申请接口域名的主机权限必须在点击的同一个手势里发起
// - 页面上的内容一律用 textContent 写入，不拼 HTML
// - 模型请求一律交给后台（src/background.js），配置页不直接发请求

(() => {
  'use strict';

  const { getStore } = PromptConfig;
  const { MODEL_CHAT, MCP_STATUS } = PromptMessages;
  const { KNOWN_FIELDS, fieldLabel } = PromptFields;
  const client = PromptModelClient;

  const $ = (id) => document.getElementById(id);
  const els = {
    select: $('field-select'),
    selectButton: $('field-select-button'),
    selectValue: $('field-select-value'),
    selectMenu: $('field-select-menu'),
    modelBaseUrl: $('model-base-url'),
    modelApiKey: $('model-api-key'),
    modelName: $('model-name'),
    modelSave: $('model-save'),
    modelTest: $('model-test'),
    modelClear: $('model-clear'),
    modelStatus: $('model-status'),
    mcpState: $('mcp-state'),
    mcpPage: $('mcp-page'),
    status: $('save-status'),
  };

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

  // ---- 字段白名单下拉（多选） ----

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
      // 菜单挂到了 body 下，不在 root 里面；两处都要判，否则点选项会先被当成「点外面」关掉。
      if (root.contains(event.target) || menu.contains(event.target)) return;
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
    // 两段链路分开显示：后台和本地 MCP 服务器；后台和配置页。
    const connected = !!state && state.connected === true;
    els.mcpState.textContent = connected ? '已连接' : '未连接';
    els.mcpState.className = `bridge-status ${connected ? 'is-ok' : 'is-bad'}`;
    els.mcpState.title = connected
      ? '扩展后台已连上本地 MCP 服务器'
      : (state && state.error) || '在 Claude Code 里打开本项目，本地服务会自动启动；打开配置页后扩展会自动重连';

    const page = state && state.page ? state.page : null;
    const onConfig = !!page && !!page.robotId;
    els.mcpPage.textContent = onConfig
      ? `机器人 ${page.robotId}${page.scene ? ` · ${page.scene}` : ''}`
      : page
        ? '已连接，但不是配置页'
        : '未连接';
    els.mcpPage.className = `bridge-status ${onConfig ? 'is-ok' : 'is-bad'}`;
    els.mcpPage.title = page
      ? `页面：${page.url}`
      : '没有配置页连着扩展。在 Chrome 里打开 b.163.com/deepvox/agentbot 页面。';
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

  // createMenu 自己绑按钮的开合。
  createMenu({ root: els.select, button: els.selectButton, menu: els.selectMenu });

  (async () => {
    config = await getStore().load();
    render();
    refreshMcp();
    setInterval(refreshMcp, 2000);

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
