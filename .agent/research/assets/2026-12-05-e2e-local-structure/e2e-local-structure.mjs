// 端到端：本地排版结构化（不调用模型）、对比页不再有格式检查、模型开关、标题/字数对齐与间距。
// 不截图，只读 DOM 文字、几何和配置。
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

  // ---- 配置页：模型开关 ----
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  await popup.waitForSelector('#model-use');
  // 把上一轮留下的配置清干净，保证「默认」是可复现的
  await popup.evaluate(() => PromptConfig.getStore().save({ useModel: false, model: { baseUrl: '', apiKey: '', model: '', effort: 'low' } }));
  await popup.reload();
  await popup.waitForSelector('#model-use');
  await popup.waitForFunction(() => document.getElementById('field-select-value').textContent.length > 0);
  const popupState = () => popup.evaluate(() => ({
    useModel: document.getElementById('model-use').checked,
    fieldsHidden: document.getElementById('model-fields').hidden,
    stored: null,
  }));
  const stored = () => popup.evaluate(() => PromptConfig.getStore().load());
  report('配置页：默认', { ...(await popupState()), stored: (await stored()).useModel });

  await popup.evaluate(() => document.getElementById('model-use').click());
  await sleep(400);
  report('配置页：打开模型', { ...(await popupState()), stored: (await stored()).useModel });

  report('配置页：思考强度', await popup.evaluate(() => {
    document.getElementById('effort-select-button').click();
    const menu = document.getElementById('effort-select-menu');
    return {
      value: document.getElementById('effort-select-value').textContent,
      open: !menu.hidden,
      options: [...menu.querySelectorAll('.select-name')].map((node) => node.textContent),
    };
  }));
  await popup.evaluate(() => {
    const option = [...document.querySelectorAll('#effort-select-menu .select-option')]
      .find((node) => node.querySelector('.select-name').textContent.includes('关闭'));
    option.click();
  });
  await sleep(300);
  report('配置页：思考强度选关闭', {
    value: await popup.evaluate(() => document.getElementById('effort-select-value').textContent),
    menuHidden: await popup.evaluate(() => document.getElementById('effort-select-menu').hidden),
    stored: (await stored()).model.effort,
  });
  // 选回最低，保持配置干净
  await popup.evaluate(() => {
    document.getElementById('effort-select-button').click();
    const option = [...document.querySelectorAll('#effort-select-menu .select-option')]
      .find((node) => node.querySelector('.select-name').textContent.includes('最低'));
    option.click();
  });
  await sleep(400);
  report('配置页：思考强度选回最低', {
    value: await popup.evaluate(() => document.getElementById('effort-select-value').textContent),
    stored: (await stored()).model.effort,
  });


  await popup.evaluate(() => document.getElementById('model-use').click());
  await sleep(400);
  report('配置页：再关掉', { ...(await popupState()), stored: (await stored()).useModel });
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

  await page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    host.shadowRoot.querySelector('button').click();
  }, FLOW);
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-editor').readOnly;
  }, null, { timeout: 15000 });

  report('弹窗：标题 / 字数 / 间距', await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    const q = (selector) => host.shadowRoot.querySelector(selector);
    const rect = (node) => node.getBoundingClientRect();
    const title = rect(q('.pk-title'));
    const count = rect(q('.pk-count'));
    const header = rect(q('.pk-header'));
    const card = rect(q('.pk-card'));
    return {
      titleCenterY: Math.round((title.top + title.height / 2) * 10) / 10,
      countCenterY: Math.round((count.top + count.height / 2) * 10) / 10,
      centerDiff: Math.round((count.top + count.height / 2 - (title.top + title.height / 2)) * 10) / 10,
      headerBottom: Math.round(header.bottom),
      cardTop: Math.round(card.top),
      gap: Math.round(card.top - header.bottom),
    };
  }));

  // 一键结构化：本地排版，立刻出对比，没有格式检查结果
  const startedAt = Date.now();
  await page.evaluate(() => {
    document.getElementById('prompt-kit-modal-host').shadowRoot.querySelector('.pk-structure').click();
  });
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-compare').hidden;
  }, null, { timeout: 5000 });
  const elapsed = Date.now() - startedAt;

  report('一键结构化（本地）', await page.evaluate((ms) => {
    const host = document.getElementById('prompt-kit-modal-host');
    const q = (selector) => host.shadowRoot.querySelector(selector);
    const before = q('.pk-before').value;
    const after = q('.pk-after').value;
    const headingLines = after.split('\n').filter((line) => /^#{1,4}(?!#)\s*\S/.test(line));
    const blankBeforeHeadings = after.split('\n').reduce((count, line, index, lines) => {
      if (index === 0 || !/^#{1,4}(?!#)\s*\S/.test(line)) return count;
      return count + (lines[index - 1] === '' ? 1 : 0);
    }, 0);
    return {
      elapsedMs: ms,
      compareVisible: !q('.pk-compare').hidden,
      reportItems: q('.pk-report').children.length,
      beforeLength: before.length,
      afterLength: after.length,
      headings: headingLines.length,
      blankBeforeHeadings,
      applyDisabled: q('.pk-apply').disabled,
      variableButtonHidden: q('.pk-variable').hidden,
      sample: after.slice(0, 220),
    };
  }, elapsed));

  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);

  report('页面控制台', logs.join('\n') || '(无)');
} finally {
  await context.close();
}
