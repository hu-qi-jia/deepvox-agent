// 端到端：在自动化 Chrome 里加载真实的扩展，打开机器人配置页，走一遍
// 「展开 → 读取 → 编辑 → 同步 → 还原 → 关闭」，再对「场景知识」重复一遍。
// 只在内存里改内容并还原，不点页面的「保存」。
import { chromium } from 'playwright-core';

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
const context = await chromium.launchPersistentContext('E:\\codex\\cua\\profile', {
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
});
const browser = context.browser();
const cdp = await browser.newBrowserCDPSession();
const { id: extensionId } = await cdp.send('Extensions.loadUnpacked', { path: ROOT });
console.log('extension loaded:', extensionId);

const page = await context.newPage();
await page.setViewportSize({ width: 1920, height: 1080 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto('https://b.163.com/deepvox/agentbot?id=10303');
await page.waitForFunction(
  () => [...document.querySelectorAll('span')].some((node) => node.textContent.trim() === '门店信息查询'),
  null,
  { timeout: 30000 },
);

const step = async (label, fn) => {
  try {
    const value = await fn();
    console.log(`--- ${label} ---\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);
    return value;
  } catch (error) {
    console.log(`--- ${label} FAILED ---\n${error.message}`);
    return null;
  }
};

const selectScene = () =>
  page.evaluate(() => {
    const all = [...document.querySelectorAll('span')].filter((node) => node.textContent.trim() === '门店信息查询');
    const el = all.find((node) => node.getBoundingClientRect().x > 1400) || all[0];
    if (!el) return 'scene not found';
    el.click();
    return 'clicked at x=' + Math.round(el.getBoundingClientRect().x);
  });

const pageState = (id) =>
  page.evaluate((fieldId) => {
    const item = document.getElementById(fieldId).closest('.ant-form-item');
    const editor = document.querySelector(`#${fieldId} .ql-editor`);
    return {
      counter: (item.textContent.match(/\d+\s*\/\s*\d+/) || [])[0],
      hasMarker: editor ? editor.innerText.includes('E2E_MARKER') : document.getElementById(fieldId).value.includes('E2E_MARKER'),
      chips: editor ? editor.querySelectorAll('.varItem').length : null,
      buttons: document.querySelectorAll('.prompt-kit-expand-host').length,
    };
  }, id);

const readModal = () =>
  page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    if (!host) return null;
    const q = (sel) => host.shadowRoot.querySelector(sel);
    const editor = q('.pk-editor');
    return {
      title: q('.pk-title').textContent,
      count: q('.pk-count').textContent,
      status: q('.pk-status').textContent,
      editorLength: editor.value.length,
      editorHead: editor.value.slice(0, 40),
      error: q('.pk-error').hidden ? null : q('.pk-error-text').textContent,
      confirmHidden: q('.pk-confirm').hidden,
    };
  });

const openModal = (id) =>
  page.evaluate((fieldId) => {
    const host = document.querySelector(`.prompt-kit-expand-host[data-prompt-kit-field="${fieldId}"]`);
    if (!host) throw new Error('没有找到展开按钮：' + fieldId);
    host.shadowRoot.querySelector('button').click();
  }, id);

const editModal = (transform) =>
  page.evaluate((code) => {
    const host = document.getElementById('prompt-kit-modal-host');
    const editor = host.shadowRoot.querySelector('.pk-editor');
    const fn = new Function('value', code);
    editor.value = fn(editor.value);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  }, transform);

await step('选中场景', selectScene);
await page.waitForFunction(() => document.getElementById('promptConfig_processFlow'), null, { timeout: 20000 });
await page.waitForTimeout(1500);

await step('处理流程：页面状态', () => pageState('promptConfig_processFlow'));
await step('处理流程：点「展开」', async () => {
  await openModal('promptConfig_processFlow');
  await page.waitForTimeout(1500);
  return readModal();
});
await step('处理流程：追加一行', async () => {
  await editModal("return value + '\\nE2E_MARKER';");
  await page.waitForTimeout(1500);
  return { modal: await readModal(), page: await pageState('promptConfig_processFlow') };
});
await step('处理流程：还原', async () => {
  await editModal("return value.replace(/\\nE2E_MARKER$/, '');");
  await page.waitForTimeout(1500);
  return { modal: await readModal(), page: await pageState('promptConfig_processFlow') };
});
await step('处理流程：按 Esc 关闭', async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  return page.evaluate(() => ({ modalHost: !!document.getElementById('prompt-kit-modal-host') }));
});

// 场景知识：展开「高级配置」，切到「场景基线」页签
await step('展开高级配置', async () => {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('h3, div, span')].find(
      (node) => node.textContent.trim() === '高级配置' && node.getBoundingClientRect().width > 0,
    );
    if (!el) throw new Error('没有找到「高级配置」');
    el.click();
  });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === '场景基线');
    if (!el) throw new Error('没有找到「场景基线」页签');
    el.click();
  });
  await page.waitForTimeout(1500);
  return pageState('promptConfig_knowledge');
});
await step('场景知识：点「展开」', async () => {
  await openModal('promptConfig_knowledge');
  await page.waitForTimeout(1500);
  return readModal();
});
await step('场景知识：追加一行', async () => {
  await editModal("return value + '\\nE2E_MARKER';");
  await page.waitForTimeout(1500);
  return { modal: await readModal(), page: await pageState('promptConfig_knowledge') };
});
await step('场景知识：还原', async () => {
  await editModal("return value.replace(/\\nE2E_MARKER$/, '');");
  await page.waitForTimeout(1500);
  return { modal: await readModal(), page: await pageState('promptConfig_knowledge') };
});
await step('场景知识：按 Esc 关闭', async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  return page.evaluate(() => ({ modalHost: !!document.getElementById('prompt-kit-modal-host') }));
});

console.log('--- console / errors ---');
console.log(logs.join('\n') || '(无)');

await context.close();
