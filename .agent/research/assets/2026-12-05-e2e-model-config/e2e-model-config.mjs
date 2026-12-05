// 端到端：在自动化 Chrome 里加载真实扩展，验证「模型配置 → 后台请求」这条链路。
// 不截图，只读 DOM 文字和请求记录。接口地址一律填本机的假接口，不向任何外部服务发请求；
// 假接口用的密钥是编的，不是任何真实密钥。
//
// 1. 真实扩展（manifest 里没有主机权限）：配置页渲染、未配置 / 地址不合法 / 已保存但未授权 /
//    清除。授权气泡是 Chrome 的原生界面，自动化点不到，所以这里不点「保存并授权」，
//    而是直接写存储再刷新配置页，等价于「已保存但没授权」的状态。
// 2. 临时副本（manifest 里声明了 http://127.0.0.1/* 主机权限）：连本机假接口，验证后台真的
//    发出了 OpenAI 兼容请求、能读回结果、401 时不把密钥显示到界面上。
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// playwright-core 装在自动化工具目录里（E:\codex\cua\node_modules），不在本项目里。
const { chromium } = createRequire('E:\\codex\\cua\\package.json')('playwright-core');

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
// 每次用不同的临时目录，避免配置目录里残留同路径扩展的旧 service worker 注册（会跑旧脚本）。
const TMP = `E:\\codex\\cua\\tmp-ext-model-${process.pid}`;
const FAKE_KEY = 'sk-e2e-fake-000000';

let mode = 'ok';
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
    requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization,
      contentType: req.headers['content-type'],
      body: body ? JSON.parse(body) : null,
    });
    if (mode === 'ok') return reply(200, { choices: [{ message: { role: 'assistant', content: 'OK' } }] });
    return reply(401, { error: { message: `Invalid API key: ${FAKE_KEY}` } });
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const mockBase = `http://127.0.0.1:${port}/v1`;

fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
fs.cpSync(path.join(ROOT, 'src'), path.join(TMP, 'src'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
manifest.name = '呼入机器人助手（e2e 临时副本）';
manifest.host_permissions = ['http://127.0.0.1/*'];
fs.writeFileSync(path.join(TMP, 'manifest.json'), JSON.stringify(manifest, null, 2));

const context = await chromium.launchPersistentContext('E:\\codex\\cua\\profile', {
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: false,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--disable-background-networking'],
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = (label, value) => console.log(`--- ${label} ---\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);

async function openPopup(extensionId) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[console.error] ${message.text()}`);
  });
  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`);
  await page.waitForSelector('#model-use');
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const use = document.getElementById('model-use');
    if (!use.checked) use.click();
  });
  await page.waitForTimeout(300);
  return { page, errors };
}

function makeHelpers(page) {
  return {
    status: () => page.evaluate(() => {
      const node = document.getElementById('model-status');
      return { hidden: node.hidden, text: node.textContent, cls: node.className };
    }),
    fill: (baseUrl, apiKey, model) => page.evaluate(([b, k, m]) => {
      const set = (id, value) => {
        const input = document.getElementById(id);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set('model-base-url', b);
      set('model-api-key', k);
      set('model-name', m);
    }, [baseUrl, apiKey, model]),
    click: (id) => page.evaluate((buttonId) => document.getElementById(buttonId).click(), id),
    stored: () => page.evaluate(() => PromptConfig.getStore().load()),
    hasOrigin: (origin) => page.evaluate((o) => chrome.permissions.contains({ origins: [o] }), origin),
    waitStatus: (text) => page.waitForFunction(
      (expected) => {
        const node = document.getElementById('model-status');
        return !node.hidden && node.textContent !== '正在连接…' && (!expected || node.textContent.includes(expected));
      },
      text,
      { timeout: 15000 },
    ),
  };
}

try {
  const cdp = await context.browser().newBrowserCDPSession();
  const real = await cdp.send('Extensions.loadUnpacked', { path: ROOT });
  const temp = await cdp.send('Extensions.loadUnpacked', { path: TMP });
  report('扩展已加载', [real.id, temp.id]);

  await sleep(2000);
  const { targetInfos } = await cdp.send('Target.getTargets');
  report('后台服务线程', targetInfos.filter((t) => t.type === 'service_worker').map((t) => t.url));

  // 配置目录里留着旧的 service worker 注册时，Chrome 启动后会先用旧脚本跑几秒再换新。
  // 等后台真正加载到新脚本再继续，否则会误报「后台没有响应」。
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

  // ---- 1. 真实扩展 ----
  {
    const { page, errors } = await openPopup(real.id);
    const ui = makeHelpers(page);

    report('配置页：模型区元素', await page.evaluate(() => ({
      inputs: ['model-base-url', 'model-api-key', 'model-name'].map((id) => document.getElementById(id).type),
      buttons: ['model-save', 'model-test', 'model-clear'].map((id) => document.getElementById(id).textContent),
      apiKeyValue: document.getElementById('model-api-key').value,
      statusHidden: document.getElementById('model-status').hidden,
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    })));

    await ui.click('model-test');
    report('未配置时点「测试连接」', await ui.status());

    await ui.fill('not a url', FAKE_KEY, 'deepseek-chat');
    await ui.click('model-save');
    report('接口地址不合法时点「保存并授权」', { status: await ui.status(), stored: (await ui.stored()).model });

    // 不点「保存并授权」：授权气泡是 Chrome 的原生界面，自动化点不到，脚本会一直等。
    // 这里直接写存储再刷新配置页，等价于「已保存但没授权」的状态。
    await page.evaluate(([baseUrl, apiKey, model]) => PromptConfig.getStore().save({ model: { baseUrl, apiKey, model } }), [mockBase, FAKE_KEY, 'deepseek-chat']);
    await page.reload();
    await page.waitForSelector('#model-use');
  await page.evaluate(() => {
    const use = document.getElementById('model-use');
    if (!use.checked) use.click();
  });
  await page.waitForTimeout(300);
    report('刷新后表单回填', await page.evaluate(() => ({
      baseUrl: document.getElementById('model-base-url').value,
      apiKey: document.getElementById('model-api-key').value,
      model: document.getElementById('model-name').value,
    })));

    // 自动化环境里 Chrome 可能已经放行过这个域名的授权请求（授权会留在配置目录里），
    // 先撤掉，保证这里走的是「未授权」分支。
    await page.evaluate(() => chrome.permissions.remove({ origins: ['http://127.0.0.1/*'] }).catch(() => false));
    await ui.click('model-test');
    await ui.waitStatus();
    report('已保存但未授权时点「测试连接」', {
      status: await ui.status(),
      granted: await ui.hasOrigin('http://127.0.0.1/*'),
    });

    await ui.click('model-clear');
    await sleep(500);
    report('点「清除」', {
      status: await ui.status(),
      stored: (await ui.stored()).model,
      formCleared: await page.evaluate(() => document.getElementById('model-api-key').value),
    });

    report('配置页错误', errors.join('\n') || '(无)');
    await page.close();
  }

  // ---- 2. 临时副本 + 本机假接口 ----
  mode = 'ok';
  {
    const { page, errors } = await openPopup(temp.id);
    const ui = makeHelpers(page);

    await page.evaluate(([baseUrl, apiKey, model]) => PromptConfig.getStore().save({ model: { baseUrl, apiKey, model } }), [mockBase, FAKE_KEY, 'deepseek-chat']);
    await page.reload();
    await page.waitForSelector('#model-use');
  await page.evaluate(() => {
    const use = document.getElementById('model-use');
    if (!use.checked) use.click();
  });
  await page.waitForTimeout(300);

    await ui.click('model-test');
    await ui.waitStatus();
    report('临时副本：假接口正常时点「测试连接」', await ui.status());
    mode = '401';
    await ui.click('model-test');
    await ui.waitStatus('401');
    const unauthorized = await ui.status();
    report('临时副本：假接口 401 时点「测试连接」', unauthorized);
    report('临时副本：401 的提示里有没有密钥', unauthorized.text.includes(FAKE_KEY) ? '有（不应该）' : '没有');

    report('假接口收到的请求', requests);
    report('临时副本配置页错误', errors.join('\n') || '(无)');

    await page.evaluate(() => PromptConfig.getStore().save({ model: { baseUrl: '', apiKey: '', model: '' } }));
    await page.close();
  }
} finally {
  await context.close();
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
