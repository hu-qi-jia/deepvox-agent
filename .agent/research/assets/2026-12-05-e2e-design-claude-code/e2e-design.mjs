// 端到端：设计改造（Claude Code Desktop 风格）和滚轮死区的修复。
// 不截图，用 getComputedStyle / getBoundingClientRect 核对几何与配色，用真实滚轮验证滚动。
import { createRequire } from 'node:module';
const { chromium } = createRequire('E:\\codex\\cua\\package.json')('playwright-core');

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
const FLOW = 'promptConfig_processFlow';

const context = await chromium.launchPersistentContext('E:\\codex\\cua\\profile', {
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = (label, value) => console.log(`--- ${label} ---\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);

try {
  const cdp = await context.browser().newBrowserCDPSession();
  const { id: extensionId } = await cdp.send('Extensions.loadUnpacked', { path: ROOT });
  report('扩展已加载', extensionId);

  // ---- 配置页 ----
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  await popup.waitForSelector('#model-save');
  const popupStyle = () => popup.evaluate(() => {
    const css = (selector, props) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const style = getComputedStyle(node);
      return Object.fromEntries(props.map((prop) => [prop, style[prop]]));
    };
    const rect = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return { width: Math.round(box.width), height: Math.round(box.height) };
    };
    return {
      body: css('body', ['backgroundColor', 'color', 'fontSize', 'fontFamily', 'width']),
      h1: css('h1', ['fontSize', 'fontWeight']),
      card: css('.card', ['backgroundColor', 'borderRadius', 'borderColor', 'borderWidth']),
      groupTitle: css('.group-title', ['fontSize', 'color', 'letterSpacing']),
      switchBox: rect('.switch'),
      switchChecked: css('.switch input:checked ~ .switch-track', ['backgroundColor']),
      primaryBtn: css('.text-btn', ['backgroundColor', 'borderRadius', 'height', 'color']),
      secondaryBtn: css('.text-btn.is-secondary', ['backgroundColor', 'borderColor']),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      tabCount: document.querySelectorAll('.row').length,
    };
  });
  report('配置页：浅色', await popupStyle());
  await popup.emulateMedia({ colorScheme: 'dark' });
  report('配置页：深色', await popupStyle());
  await popup.emulateMedia({ colorScheme: 'light' });
  await popup.close();

  // ---- 机器人配置页 ----
  const page = await context.newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  const logs = [];
  page.on('console', (message) => logs.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => logs.push(`[pageerror] ${error.message}`));

  await page.goto('https://b.163.com/deepvox/agentbot?id=10303');
  await page.waitForFunction(
    () => [...document.querySelectorAll('span')].some((node) => node.textContent.trim() === '门店信息查询'),
    null,
    { timeout: 30000 },
  );
  await page.evaluate(() => {
    const all = [...document.querySelectorAll('span')].filter((node) => node.textContent.trim() === '门店信息查询');
    const el = all.find((node) => node.getBoundingClientRect().x > 1400) || all[0];
    if (el) el.click();
  });
  await page.waitForFunction(() => document.getElementById('promptConfig_processFlow'), null, { timeout: 20000 });
  await page.waitForTimeout(1500);

  const buttonStyle = await page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    const button = host.shadowRoot.querySelector('button');
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    return {
      height: Math.round(box.height),
      width: Math.round(box.width),
      radius: style.borderRadius,
      border: `${style.borderWidth} ${style.borderColor}`,
      background: style.backgroundColor,
      color: style.color,
      text: button.textContent,
    };
  }, FLOW);
  report('展开按钮', buttonStyle);

  await page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    host.shadowRoot.querySelector('button').click();
  }, FLOW);
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-editor').readOnly;
  }, null, { timeout: 15000 });

  const modalStyle = async (scheme) => {
    if (scheme) await page.emulateMedia({ colorScheme: scheme });
    return page.evaluate(() => {
      const host = document.getElementById('prompt-kit-modal-host');
      const q = (selector) => host.shadowRoot.querySelector(selector);
      const styleOf = (selector, props) => {
        const node = q(selector);
        const style = getComputedStyle(node);
        return Object.fromEntries(props.map((prop) => [prop, style[prop]]));
      };
      const boxOf = (selector) => {
        const box = q(selector).getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height), x: Math.round(box.x), y: Math.round(box.y) };
      };
      return {
        sheet: { ...styleOf('.pk-sheet', ['backgroundColor', 'borderRadius']), ...boxOf('.pk-sheet') },
        header: { ...styleOf('.pk-header', ['backgroundColor', 'borderBottomColor']), ...boxOf('.pk-header') },
        title: styleOf('.pk-title', ['fontSize', 'fontWeight', 'color']),
        count: styleOf('.pk-count', ['fontFamily', 'fontSize', 'color']),
        status: styleOf('.pk-status', ['fontSize', 'backgroundColor', 'color']),
        editor: styleOf('.pk-editor', ['fontSize', 'lineHeight', 'color', 'backgroundColor']),
        card: styleOf('.pk-card', ['borderRadius', 'borderColor']),
        primary: styleOf('.pk-apply', ['backgroundColor', 'color', 'borderRadius', 'height']),
        secondary: styleOf('.pk-cancel', ['backgroundColor', 'borderColor']),
        footerBtn: styleOf('.pk-structure', ['height', 'borderRadius', 'backgroundColor']),
        backdrop: styleOf('.pk-backdrop', ['backgroundColor']),
      };
    });
  };
  report('弹窗：浅色', await modalStyle('light'));
  report('弹窗：深色', await modalStyle('dark'));
  await page.emulateMedia({ colorScheme: 'light' });

  // 滚轮：文本域 / 页脚 / 顶栏
  const scroll = async (selector) => page.evaluate((sel) => {
    const host = document.getElementById('prompt-kit-modal-host');
    const editor = host.shadowRoot.querySelector('.pk-editor');
    editor.scrollTop = 0;
    return { before: editor.scrollTop, box: (() => {
      const node = host.shadowRoot.querySelector(sel);
      const rect = node.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })() };
  }, selector);
  for (const selector of ['.pk-editor', '.pk-footer', '.pk-header']) {
    const start = await scroll(selector);
    await page.mouse.move(start.box.x, start.box.y);
    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => {
      const host = document.getElementById('prompt-kit-modal-host');
      return host.shadowRoot.querySelector('.pk-editor').scrollTop;
    });
    report(`滚轮在 ${selector} 上`, { before: start.before, after });
  }

  // 变量选择器：在行上滚动不被拦
  await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    host.shadowRoot.querySelector('.pk-variable').click();
  });
  await sleep(300);
  const pickerWheel = await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    const row = host.shadowRoot.querySelector('.pk-picker-item');
    const rect = row.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, prevented: null };
  });
  await page.mouse.move(pickerWheel.x, pickerWheel.y);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(200);
  report('变量选择器的行上滚轮', await page.evaluate(() => ({
    pickerOpen: !document.getElementById('prompt-kit-modal-host').shadowRoot.querySelector('.pk-picker').hidden,
  })));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  report('页面控制台', logs.join('\n') || '(无)');
} finally {
  await context.close();
}
