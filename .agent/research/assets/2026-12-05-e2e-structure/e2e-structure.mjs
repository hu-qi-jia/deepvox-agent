// 端到端：在自动化 Chrome 里验证「一键结构化」。
// 不截图，只读弹窗里的文字、页面计数和本机假接口收到的请求。
//
// 接口地址填本机起的假接口，不向任何外部服务发请求；密钥 sk-e2e-fake-000000 是编的。
// 假接口把收到的原文原样返回并在末尾追加一个块，模拟「模型整理后的文本」。
//
// 1. 真实扩展：模型没配置时点「一键结构化」→ 弹窗提示「模型未配置好」，页面不变。
// 2. 临时副本（manifest 里声明了 http://127.0.0.1/* 主机权限）：
//    点「一键结构化」→ 原文 / 新文对比 → 确认写入 → 页面出现追加的块 → 还原 → 关闭。
//    副本里把按钮类名、弹窗 id、展开事件名都加了 -e2e 后缀，避免和真实扩展的按钮、弹窗撞在一起。
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// playwright-core 装在自动化工具目录里（E:\codex\cua\node_modules），不在本项目里。
const { chromium } = createRequire('E:\\codex\\cua\\package.json')('playwright-core');

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
// 每次用不同的临时目录，避免配置目录里残留同路径扩展的旧 service worker 注册（会跑旧脚本）。
const TMP = `E:\\codex\\cua\\tmp-ext-structure-${process.pid}`;
const FAKE_KEY = 'sk-e2e-fake-000000';
const FLOW = 'promptConfig_processFlow';
const APPENDED = '### E2E 追加块\n动作：RESPOND';

const requests = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const reply = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.url !== '/v1/chat/completions') return reply(404, { error: { message: 'not found' } });
    const parsed = JSON.parse(body);
    const user = (parsed.messages || []).find((message) => message.role === 'user');
    requests.push({
      auth: req.headers.authorization,
      model: parsed.model,
      roles: (parsed.messages || []).map((message) => message.role),
      systemHead: parsed.messages && parsed.messages[0] ? parsed.messages[0].content.slice(0, 24) : '',
      userLength: user ? user.content.length : 0,
    });
    return reply(200, {
      choices: [{ message: { role: 'assistant', content: `${user ? user.content : ''}\n\n${APPENDED}` } }],
    });
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const mockBase = `http://127.0.0.1:${server.address().port}/v1`;

// ---- 临时副本 ----
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
manifest.name = '呼入机器人助手（e2e 临时副本）';
manifest.host_permissions = ['http://127.0.0.1/*'];
fs.writeFileSync(path.join(TMP, 'manifest.json'), JSON.stringify(manifest, null, 2));

// 事件名只在 expand-button.js 里定义（index.js 用它的常量），所以 index.js 不用改。
const PATCHES = [
  ['src/content/expand-button.js', 'prompt-kit-expand-host', 'prompt-kit-expand-host-e2e'],
  ['src/content/expand-button.js', 'prompt-kit:expand', 'prompt-kit:expand-e2e'],
  ['src/content/modal.js', 'prompt-kit-modal-host', 'prompt-kit-modal-host-e2e'],
];
for (const [file, from, to] of PATCHES) {
  const full = path.join(TMP, file);
  const source = fs.readFileSync(full, 'utf8');
  if (!source.includes(from)) throw new Error(`临时副本里找不到要替换的 ${from}（${file}）`);
  fs.writeFileSync(full, source.split(from).join(to));
}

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
  const temp = await cdp.send('Extensions.loadUnpacked', { path: TMP });
  report('扩展已加载', { real: real.id, temp: temp.id });

  const waitForWorker = async (extensionId, timeoutMs = 30000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const worker = context.serviceWorkers().find((w) => w.url().includes(extensionId));
      if (worker) {
        try {
          if (await worker.evaluate(() => typeof PromptModelClient === 'object')) return true;
        } catch (error) {
          // 线程正在重启，下一轮再看
        }
      }
      await sleep(500);
    }
    return false;
  };
  report('后台加载到新脚本', { real: await waitForWorker(real.id), temp: await waitForWorker(temp.id) });

  // 临时副本的配置页：写入模型三要素
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${temp.id}/src/popup/popup.html`);
  await popup.waitForSelector('#model-use');
  await popup.waitForTimeout(500);
  await popup.evaluate(() => {
    const use = document.getElementById('model-use');
    if (!use.checked) use.click();
  });
  await popup.waitForTimeout(300);
  await popup.evaluate(([baseUrl, apiKey, model]) => PromptConfig.getStore().save({ useModel: true, model: { baseUrl, apiKey, model } }), [mockBase, FAKE_KEY, 'deepseek-chat']);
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

  const pageState = () => page.evaluate((fieldId) => {
    const item = document.getElementById(fieldId).closest('.ant-form-item');
    const editor = document.querySelector(`#${fieldId} .ql-editor`);
    return {
      counter: (item.textContent.match(/\d+\s*\/\s*\d+/) || [])[0],
      hasAppended: editor.innerText.includes('E2E 追加块'),
      chips: editor.querySelectorAll('.varItem').length,
    };
  }, FLOW);

  const readModal = (hostId) => page.evaluate((id) => {
    const host = document.getElementById(id);
    if (!host) return null;
    const q = (selector) => host.shadowRoot.querySelector(selector);
    const editor = q('.pk-editor');
    return {
      title: q('.pk-title').textContent,
      count: q('.pk-count').textContent,
      status: q('.pk-status').textContent,
      editorLength: editor.value.length,
      editorReadOnly: editor.readOnly,
      cardHidden: q('.pk-card').hidden,
      compareHidden: q('.pk-compare').hidden,
      footerHidden: q('.pk-footer').hidden,
      structureText: q('.pk-structure').textContent,
      structureDisabled: q('.pk-structure').disabled,
      beforeLength: q('.pk-before').value.length,
      afterHasAppended: q('.pk-after').value.includes('E2E 追加块'),
      report: [...q('.pk-report').children].map((node) => node.textContent),
      applyDisabled: q('.pk-apply').disabled,
      notice: q('.pk-notice').hidden ? null : q('.pk-notice').textContent,
    };
  }, hostId);

  const openModal = (hostClass, hostId) => page.evaluate(([cls, fieldId, id]) => {
    const host = document.querySelector(`.${cls}[data-prompt-kit-field="${fieldId}"]`);
    if (!host) throw new Error(`没有找到展开按钮：${cls}`);
    host.shadowRoot.querySelector('button').click();
    return id;
  }, [hostClass, FLOW, hostId]);

  report('页面初始状态', await pageState());

  // ---- 1. 真实扩展：默认本地排版，不调用模型 ----
  await openModal('prompt-kit-expand-host', 'prompt-kit-modal-host');
  await page.waitForTimeout(1200);
  const localStarted = Date.now();
  await page.evaluate(() => document.getElementById('prompt-kit-modal-host').shadowRoot.querySelector('.pk-structure').click());
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host');
    return host && !host.shadowRoot.querySelector('.pk-compare').hidden;
  }, null, { timeout: 5000 });
  const local = await readModal('prompt-kit-modal-host');
  report('真实扩展：本地排版', {
    elapsedMs: Date.now() - localStarted,
    report: local.report,
    reportCount: local.report.length,
    beforeLength: local.beforeLength,
    afterHasAppended: local.afterHasAppended,
  });
  // 对比页上 Esc 先回到编辑，再按一次才关闭
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  report('真实扩展：Esc 之后', { modalHost: await page.evaluate(() => !!document.getElementById('prompt-kit-modal-host')) });

  // ---- 2. 临时副本：完整流程 ----
  await openModal('prompt-kit-expand-host-e2e', 'prompt-kit-modal-host-e2e');
  await page.waitForTimeout(1500);
  report('临时副本：打开弹窗', await readModal('prompt-kit-modal-host-e2e'));

  await page.evaluate(() => document.getElementById('prompt-kit-modal-host-e2e').shadowRoot.querySelector('.pk-structure').click());
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host-e2e');
    return host && !host.shadowRoot.querySelector('.pk-compare').hidden;
  }, null, { timeout: 15000 });
  const compare = await readModal('prompt-kit-modal-host-e2e');
  report('临时副本：对比页', {
    ...compare,
    report: compare.report.slice(0, 6),
    reportCount: compare.report.length,
  });
  report('临时副本：确认之前的页面', await pageState());

  await page.evaluate(() => document.getElementById('prompt-kit-modal-host-e2e').shadowRoot.querySelector('.pk-apply').click());
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host-e2e');
    return host && host.shadowRoot.querySelector('.pk-status').textContent === '已同步';
  }, null, { timeout: 15000 });
  report('临时副本：确认写入后', { modal: await readModal('prompt-kit-modal-host-e2e'), page: await pageState() });

  // 还原：把编辑区改回原文
  await page.evaluate(() => {
    const host = document.getElementById('prompt-kit-modal-host-e2e');
    const editor = host.shadowRoot.querySelector('.pk-editor');
    const before = host.shadowRoot.querySelector('.pk-before').value;
    editor.value = before;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await page.waitForFunction(() => {
    const host = document.getElementById('prompt-kit-modal-host-e2e');
    return host && host.shadowRoot.querySelector('.pk-status').textContent === '已同步';
  }, null, { timeout: 15000 });
  report('临时副本：还原后', { modal: await readModal('prompt-kit-modal-host-e2e'), page: await pageState() });

  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  report('临时副本：Esc 之后', {
    modalHost: await page.evaluate(() => !!document.getElementById('prompt-kit-modal-host-e2e')),
    page: await pageState(),
  });

  report('假接口收到的请求', requests);
  report('页面控制台', logs.join('\n') || '(无)');
} finally {
  await context.close();
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
