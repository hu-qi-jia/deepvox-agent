// 端到端：紧凑工具风格（中性黑白灰、面板纯白）、简化后的配置页、滚轮。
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
  await popup.waitForSelector('#field-select');

  const popupStyle = () => popup.evaluate(() => {
    const styleOf = (selector, props) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const style = getComputedStyle(node);
      return Object.fromEntries(props.map((prop) => [prop, style[prop]]));
    };
    return {
      body: styleOf('body', ['backgroundColor', 'color', 'fontSize', 'width']),
      h1: styleOf('h1', ['fontSize', 'fontWeight']),
      groupTitle: styleOf('.group-title', ['fontSize', 'color']),
      card: styleOf('.card', ['backgroundColor', 'borderWidth', 'borderStyle']),
      selectButton: styleOf('.select-button', ['height', 'borderRadius', 'backgroundColor', 'borderColor', 'fontSize']),
      switchBox: (() => {
        const box = document.querySelector('.switch').getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height) };
      })(),
      primaryBtn: styleOf('.text-btn', ['backgroundColor', 'color', 'borderRadius', 'height']),
      secondaryBtn: styleOf('.text-btn.is-secondary', ['backgroundColor', 'borderColor']),
      hasDiagnostics: !!document.querySelector('#diagnostics, #recheck'),
      hasFootnote: !!document.querySelector('.footnote'),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      selectValue: document.querySelector('#field-select-value').textContent,
    };
  });
  report('配置页：浅色', await popupStyle());
  await popup.emulateMedia({ colorScheme: 'dark' });
  report('配置页：深色', await popupStyle());
  await popup.emulateMedia({ colorScheme: 'light' });

  // 下拉：打开、取消勾选「场景知识」、核对存储、再勾回来
  const menuState = () => popup.evaluate(() => {
    const menu = document.getElementById('field-select-menu');
    return {
      hidden: menu.hidden,
      options: [...menu.querySelectorAll('.select-option')].map((node) => ({
        name: node.querySelector('.select-name').textContent,
        selected: node.getAttribute('aria-selected'),
      })),
    };
  });
  await popup.evaluate(() => document.getElementById('field-select-button').click());
  report('下拉打开', await menuState());
  await popup.evaluate(() => {
    const option = [...document.querySelectorAll('.select-option')]
      .find((node) => node.querySelector('.select-name').textContent === '场景知识');
    option.click();
  });
  await sleep(300);
  report('取消勾选「场景知识」后', {
    menu: await menuState(),
    value: await popup.evaluate(() => document.getElementById('field-select-value').textContent),
    stored: await popup.evaluate(() => PromptConfig.getStore().load()),
  });
  await popup.evaluate(() => {
    const option = [...document.querySelectorAll('.select-option')]
      .find((node) => node.querySelector('.select-name').textContent === '场景知识');
    option.click();
  });
  await sleep(300);
  report('再勾回来', {
    value: await popup.evaluate(() => document.getElementById('field-select-value').textContent),
    stored: await popup.evaluate(() => PromptConfig.getStore().load()),
  });
  await popup.evaluate(() => document.getElementById('field-select-button').click());
  report('下拉关闭', await menuState());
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

  report('展开按钮', await page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    const button = host.shadowRoot.querySelector('button');
    const svg = button.querySelector('svg');
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    const item = document.getElementById(fieldId).closest('.ant-form-item');
    const label = item.querySelector('.ant-form-item-label label');
    const labelBox = label.getBoundingClientRect();
    const hostBox = host.getBoundingClientRect();
    const contentBox = item.querySelector('.ant-form-item-control-input-content').getBoundingClientRect();
    const center = (rect) => rect.top + rect.height / 2;
    return {
      height: Math.round(box.height),
      radius: style.borderRadius,
      border: `${style.borderWidth} ${style.borderColor}`,
      background: style.backgroundColor,
      color: style.color,
      iconViewBox: svg.getAttribute('viewBox'),
      iconSize: Math.round(svg.getBoundingClientRect().width),
      iconPathStart: (svg.querySelector('path').getAttribute('d') || '').slice(0, 24),
      labelCenterY: Math.round(center(labelBox) * 10) / 10,
      hostCenterY: Math.round(center(hostBox) * 10) / 10,
      centerDiff: Math.round((center(hostBox) - center(labelBox)) * 10) / 10,
      hostRight: Math.round(hostBox.right),
      contentRight: Math.round(contentBox.right),
      rightDiff: Math.round((hostBox.right - contentBox.right) * 10) / 10,
    };
  }, FLOW));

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
        const style = getComputedStyle(q(selector));
        return Object.fromEntries(props.map((prop) => [prop, style[prop]]));
      };
      const boxOf = (selector) => {
        const box = q(selector).getBoundingClientRect();
        return { width: Math.round(box.width), height: Math.round(box.height) };
      };
      return {
        sheet: { ...styleOf('.pk-sheet', ['backgroundColor', 'borderRadius']), ...boxOf('.pk-sheet') },
        header: styleOf('.pk-header', ['backgroundColor', 'borderBottomWidth']),
        footer: styleOf('.pk-footer', ['borderTopWidth']),
        title: styleOf('.pk-title', ['fontSize', 'fontWeight', 'color']),
        count: styleOf('.pk-count', ['fontFamily', 'fontSize', 'color', 'backgroundColor']),
        editorCard: styleOf('.pk-card', ['backgroundColor', 'borderColor', 'borderRadius']),
        editor: styleOf('.pk-editor', ['fontSize', 'color']),
        primary: styleOf('.pk-apply', ['backgroundColor', 'color', 'borderRadius']),
        footerBtn: styleOf('.pk-structure', ['backgroundColor', 'borderColor', 'height']),
        status: styleOf('.pk-status', ['backgroundColor', 'color']),
        close: (() => {
          const node = q('.pk-close');
          const box = node.getBoundingClientRect();
          return { text: node.textContent, hasSvg: !!node.querySelector('svg'), width: Math.round(box.width), height: Math.round(box.height) };
        })(),
        buttonFonts: {
          variable: styleOf('.pk-variable', ['fontSize', 'height']),
          structure: styleOf('.pk-structure', ['fontSize', 'height']),
          apply: styleOf('.pk-apply', ['fontSize', 'height']),
          cancel: styleOf('.pk-cancel', ['fontSize', 'height']),
        },
        backdrop: styleOf('.pk-backdrop', ['backgroundColor']),
      };
    });
  };
  report('弹窗：浅色', await modalStyle('light'));
  report('弹窗：深色', await modalStyle('dark'));
  await page.emulateMedia({ colorScheme: 'light' });

  // 滚轮：文本域 / 页脚 / 顶栏
  for (const selector of ['.pk-editor', '.pk-footer', '.pk-header']) {
    const start = await page.evaluate((sel) => {
      const host = document.getElementById('prompt-kit-modal-host');
      const editor = host.shadowRoot.querySelector('.pk-editor');
      editor.scrollTop = 0;
      const rect = host.shadowRoot.querySelector(sel).getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, selector);
    await page.mouse.move(start.x, start.y);
    await page.mouse.wheel(0, 180);
    await page.waitForTimeout(300);
    report(`滚轮在 ${selector} 上`, await page.evaluate(() => {
      const host = document.getElementById('prompt-kit-modal-host');
      return host.shadowRoot.querySelector('.pk-editor').scrollTop;
    }));
  }

  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  // 场景知识：展开「高级配置」→「场景基线」，看「插入变量」是不是隐藏
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('h3, div, span')].find(
      (node) => node.textContent.trim() === '高级配置' && node.getBoundingClientRect().width > 0,
    );
    if (el) el.click();
  });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === '场景基线');
    if (el) el.click();
  });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const host = document.querySelector('.prompt-kit-expand-host[data-prompt-kit-field="promptConfig_knowledge"]');
    if (!host) throw new Error('没有找到场景知识的展开按钮');
    host.shadowRoot.querySelector('button').click();
  });
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-editor').readOnly;
  }, null, { timeout: 15000 });
  report('场景知识：弹窗', await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    const q = (selector) => host.shadowRoot.querySelector(selector);
    return {
      title: q('.pk-title').textContent,
      count: q('.pk-count').textContent,
      variableHidden: q('.pk-variable').hidden,
      variableDisplay: getComputedStyle(q('.pk-variable')).display,
      structureVisible: !q('.pk-structure').hidden,
    };
  }));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  report('页面控制台', logs.join('\n') || '(无)');
} finally {
  await context.close();
}
