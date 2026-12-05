// 一次性集成验证：在真实浏览器 DOM 里跑 page-bridge.js。
// 页面是仿照目标页面结构手写的假页面（含仿造的 React fiber 链和受控文本域），
// 用来验证桥接的读、写、核对、超时与 superseded 逻辑。不需要登录。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = 'E:\\新 个人项目\\呼入机器人插件';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = await context.newPage();
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const HTML = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div class="ant-form-item" id="item-flow">
  <div class="ant-col ant-form-item-label"><label class="ant-form-item-required">处理流程</label></div>
  <div class="ant-col ant-form-item-control"><div class="ant-form-item-control-input"><div class="ant-form-item-control-input-content">
    <div class="relative w-full">
      <div class="rounded border border-solid border-gray-300 bg-white" id="flow-react">
        <div id="promptConfig_processFlow" class="m-custom-rich-editor ql-container ql-snow">
          <div class="ql-editor" contenteditable="true"></div>
        </div>
      </div>
      <div class="text-right text-xs text-gray-400" id="flow-counter"></div>
    </div>
  </div></div></div>
</div>
<div class="ant-form-item" id="item-knowledge">
  <div class="ant-col ant-form-item-label"><label>场景知识</label></div>
  <div class="ant-col ant-form-item-control"><div class="ant-form-item-control-input"><div class="ant-form-item-control-input-content">
    <span class="ant-input-affix-wrapper ant-input-textarea-affix-wrapper ant-input-textarea-show-count">
      <textarea id="promptConfig_knowledge" class="ant-input" maxlength="20000"></textarea>
      <span class="ant-input-data-count" id="knowledge-counter"></span>
    </span>
  </div></div></div>
</div>
<script>
(function () {
  var G = '\\uFEFF';
  var state = { flow: '初始内容 ' + G + '\\\${13778}' + G + ' 已有值\\n第二行', knowledge: '知识内容' };
  function renderFlow() {
    var editor = document.querySelector('#promptConfig_processFlow .ql-editor');
    editor.textContent = '';
    state.flow.split('\\n').forEach(function (line) {
      var p = document.createElement('p');
      line.split(new RegExp('(' + G + '\\\\$\\\\{-?\\\\d+\\\\}' + G + ')')).forEach(function (part) {
        var m = new RegExp('^' + G + '\\\\$\\\\{(-?\\\\d+)\\\\}' + G + '$').exec(part);
        if (m) {
          p.appendChild(document.createTextNode(G));
          var s = document.createElement('span');
          s.className = 'varItem';
          s.setAttribute('data-id', m[1]);
          s.setAttribute('contenteditable', 'false');
          s.setAttribute('title', '门店名称');
          s.appendChild(document.createTextNode(G));
          var inner = document.createElement('span');
          inner.setAttribute('contenteditable', 'false');
          inner.textContent = '{{门店名称}}';
          s.appendChild(inner);
          s.appendChild(document.createTextNode(G));
          p.appendChild(s);
          p.appendChild(document.createTextNode(G));
        } else if (part) {
          p.appendChild(document.createTextNode(part));
        }
      });
      if (!p.firstChild) p.appendChild(document.createElement('br'));
      editor.appendChild(p);
    });
    document.getElementById('flow-counter').textContent = state.flow.replace(/\\$\\{-?\\d+\\}/g, 'X').length + '/4000';
  }
  function renderKnowledge() {
    var ta = document.getElementById('promptConfig_knowledge');
    if (ta.value !== state.knowledge) ta.value = state.knowledge;
    document.getElementById('knowledge-counter').textContent = ta.value.length + '/20000';
  }
  var flowComponent = {
    memoizedProps: {
      maxLength: 4000, autoSize: { minRows: 3, maxRows: 10 }, placeholder: 'x', showCount: true,
      value: state.flow, id: 'promptConfig_processFlow',
      onChange: function (e) { state.flow = e.target.value; flowComponent.memoizedProps.value = state.flow; renderFlow(); },
    },
    return: null,
  };
  document.getElementById('flow-react').__reactFiber$abc123 = {
    memoizedProps: { className: 'rounded' },
    return: { memoizedProps: { className: 'relative w-full', children: null }, return: flowComponent },
  };
  var ta = document.getElementById('promptConfig_knowledge');
  ta.addEventListener('input', function () { state.knowledge = ta.value; renderKnowledge(); });
  renderFlow();
  renderKnowledge();
  window.__state = state;
})();
</script>
</body></html>`;

// 用路由拦截把假页面挂在目标路径上，这样桥接脚本里的路径守卫能原样通过。
await page.route('https://b.163.com/deepvox/agentbot*', (route) =>
  route.fulfill({ contentType: 'text/html', body: HTML }),
);
await page.goto('https://b.163.com/deepvox/agentbot?id=1', { waitUntil: 'domcontentloaded' });
for (const file of [
  'src/lib/value-codec.js',
  'src/lib/messages.js',
  'src/lib/fields.js',
  'src/lib/editor-dom.js',
  'src/content/page-bridge.js',
]) {
  await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, file), 'utf8') });
}

const results = await page.evaluate(async () => {
  const G = '﻿';
  const responses = new Map();
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (data && data.source === 'prompt-kit:main') responses.set(data.requestId, data);
  });
  let seq = 0;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function call(action, payload) {
    seq += 1;
    const requestId = 'test-' + seq;
    window.postMessage({ source: 'prompt-kit:isolated', requestId, action, ...payload }, '*');
    for (let i = 0; i < 80; i += 1) {
      if (responses.has(requestId)) return responses.get(requestId);
      await wait(50);
    }
    return { ok: false, error: 'no response' };
  }
  const out = {};
  out.readFlow = await call('read', { id: 'promptConfig_processFlow' });
  out.readKnowledge = await call('read', { id: 'promptConfig_knowledge' });
  out.readMissing = await call('read', { id: 'not_exists' });

  const newFlow = '### 步骤1\n或 ' + G + '${13778}' + G + '已有值\n' + G + '${13778}' + G + G + '${99}' + G + '连续\n\n末行';
  out.writeFlow = await call('write', { id: 'promptConfig_processFlow', value: newFlow });
  out.afterWriteFlow = await call('read', { id: 'promptConfig_processFlow' });

  // 结尾带空行：页面会自行规整，核对不应误报
  out.writeFlowTrailing = await call('write', { id: 'promptConfig_processFlow', value: newFlow + '\n\n' });

  out.writeKnowledge = await call('write', { id: 'promptConfig_knowledge', value: '新的知识内容\n第二行' });
  out.afterWriteKnowledge = await call('read', { id: 'promptConfig_knowledge' });

  // 连续两次写入：第一次应被标记为 superseded
  const first = call('write', { id: 'promptConfig_knowledge', value: '第一次' });
  const second = call('write', { id: 'promptConfig_knowledge', value: '第二次' });
  out.first = await first;
  out.second = await second;

  // 写入不存在的字段
  out.writeMissing = await call('write', { id: 'not_exists', value: 'x' });
  return out;
});

await page.close();
await browser.close();

const G = '﻿';
const strip = (s) => String(s).replace(new RegExp(G, 'g'), '');

console.log(JSON.stringify(results, null, 1));
if (logs.length) console.log('--- console ---\n' + logs.join('\n'));

// 断言
assert.equal(results.readFlow.ok, true);
assert.equal(results.readFlow.kind, 'rich');
assert.equal(results.readFlow.max, 4000);
assert.deepEqual(results.readFlow.vars, [{ id: '13778', name: '门店名称' }]);
assert.equal(results.readFlow.value, `初始内容 ${G}\${13778}${G} 已有值\n第二行`);
assert.equal(results.readFlow.counter, results.readFlow.value.replace(/\$\{-?\d+\}/g, 'X').length);

assert.equal(results.readKnowledge.ok, true);
assert.equal(results.readKnowledge.kind, 'textarea');
assert.equal(results.readKnowledge.max, 20000);
assert.equal(results.readKnowledge.value, '知识内容');
assert.equal(results.readKnowledge.counter, 4);

assert.equal(results.readMissing.ok, false);
assert.match(results.readMissing.error, /找不到/);

assert.equal(results.writeFlow.ok, true, JSON.stringify(results.writeFlow));
assert.equal(results.writeFlowTrailing.ok, true, JSON.stringify(results.writeFlowTrailing));
assert.equal(results.afterWriteFlow.value.replace(/\n+$/, ''), `### 步骤1\n或 ${G}\${13778}${G}已有值\n${G}\${13778}${G}${G}\${99}${G}连续\n\n末行`);
assert.equal(results.afterWriteFlow.counter, results.afterWriteFlow.value.replace(/\$\{-?\d+\}/g, 'X').length);

assert.equal(results.writeKnowledge.ok, true, JSON.stringify(results.writeKnowledge));
assert.equal(results.afterWriteKnowledge.value, '新的知识内容\n第二行');
assert.equal(results.afterWriteKnowledge.counter, 10);

assert.equal(results.first.superseded, true);
assert.equal(results.second.ok, true, JSON.stringify(results.second));

assert.equal(results.writeMissing.ok, false);

console.log('bridge harness: all assertions passed');
console.log(JSON.stringify({ readFlow: results.readFlow, writeFlow: results.writeFlow, writeKnowledge: results.writeKnowledge, first: results.first, second: results.second }, null, 1));
if (logs.length) console.log('--- console ---\n' + logs.join('\n'));
