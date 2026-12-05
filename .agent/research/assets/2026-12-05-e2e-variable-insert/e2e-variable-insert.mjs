// 端到端：在自动化 Chrome 里用真实扩展验证「弹窗里插入变量」。
// 不截图，只读弹窗里的文字、页面计数和变量元素。只在内存里改内容并还原，不点页面的「保存」。
import { createRequire } from 'node:module';

// playwright-core 装在自动化工具目录里（E:\codex\cua\node_modules），不在本项目里。
const { chromium } = createRequire('E:\\codex\\cua\\package.json')('playwright-core');

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
const FLOW = 'promptConfig_processFlow';
const NEW_ID = '15194'; // 进线次数：字段里原本没有，从页面清单里选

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
  const real = await cdp.send('Extensions.loadUnpacked', { path: ROOT });
  report('扩展已加载', real.id);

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

  const pageState = () => page.evaluate(([fieldId, newId]) => {
    const item = document.getElementById(fieldId).closest('.ant-form-item');
    const editor = document.querySelector(`#${fieldId} .ql-editor`);
    const chip = editor.querySelector(`.varItem[data-id="${newId}"]`);
    return {
      counter: (item.textContent.match(/\d+\s*\/\s*\d+/) || [])[0],
      chips: editor.querySelectorAll('.varItem').length,
      newChip: chip ? chip.outerHTML : null,
      newChipText: chip ? chip.textContent.replace(/﻿/g, '') : null,
    };
  }, [FLOW, NEW_ID]);

  const readModal = () => page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    if (!host) return null;
    const q = (selector) => host.shadowRoot.querySelector(selector);
    const editor = q('.pk-editor');
    return {
      count: q('.pk-count').textContent,
      status: q('.pk-status').textContent,
      editorLength: editor.value.length,
      editorTail: editor.value.slice(-24),
      warn: q('.pk-warn').hidden ? null : q('.pk-warn').textContent,
      pickerHidden: q('.pk-picker').hidden,
      pickerNote: q('.pk-picker-note').hidden ? null : q('.pk-picker-note').textContent,
      pickerNames: [...q('.pk-picker-list').querySelectorAll('.pk-picker-name')].map((node) => node.textContent),
    };
  });

  const waitSynced = () => page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && host.shadowRoot.querySelector('.pk-status').textContent === '已同步';
  }, null, { timeout: 15000 });

  report('页面初始状态', await pageState());

  await page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    if (!host) throw new Error('没有找到展开按钮');
    host.shadowRoot.querySelector('button').click();
  }, FLOW);
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-editor').readOnly;
  }, null, { timeout: 15000 });
  report('打开弹窗', await readModal());

  // 光标放到末尾，再打开变量选择器
  await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    const editor = host.shadowRoot.querySelector('.pk-editor');
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
    host.shadowRoot.querySelector('.pk-variable').click();
  });
  await sleep(300);
  const picker = await readModal();
  report('变量选择器', {
    pickerHidden: picker.pickerHidden,
    pickerNote: picker.pickerNote,
    names: picker.pickerNames,
  });

  // 选「进线次数」
  await page.evaluate((newId) => {
    const host = document.getElementById('prompt-kit-modal-host');
    const row = host.shadowRoot.querySelector(`.pk-picker-item[data-id="${newId}"]`);
    if (!row) throw new Error(`选择器里没有 id=${newId} 的变量`);
    row.click();
  }, NEW_ID);
  await waitSynced();
  report('插入后', { modal: await readModal(), page: await pageState() });

  // 还原：把编辑区改回原文
  await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    const editor = host.shadowRoot.querySelector('.pk-editor');
    editor.value = editor.value.replace(/\n?\{\{进线次数\}\}$/, '');
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await waitSynced();
  report('还原后', { modal: await readModal(), page: await pageState() });

  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  report('Esc 之后', {
    modalHost: await page.evaluate(() => !!document.getElementById('prompt-kit-modal-host')),
    page: await pageState(),
  });

  report('页面控制台', logs.join('\n') || '(无)');
} finally {
  await context.close();
}
