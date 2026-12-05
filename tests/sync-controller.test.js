// 同步控制器的单元测试。计时器用手动时钟，页面写入用可控的假实现。
//
// 注意：控制器发起写入要经过一个微任务，所以「防抖到期后」断言写入之前要先 await settle()。

const test = require('node:test');
const assert = require('node:assert/strict');
const codec = require('../src/lib/value-codec.js');
const { createSyncController, DEFAULT_DELAY_MS } = require('../src/lib/sync-controller.js');

const G = '﻿';
const VARS = [{ id: '13778', name: '门店名称' }];
const ID = 'promptConfig_processFlow';
const BASE_TEXT = '第一行\n或 {{门店名称}}已有值';

const { createClock, settle } = require('./helpers/clock.js');

/** 可控的页面写入：记录调用，等测试决定何时、以什么结果兑现。 */
function createWriter() {
  const calls = [];
  const resolvers = [];
  return {
    calls,
    write(id, value) {
      calls.push({ id, value });
      return new Promise((resolve) => resolvers.push(resolve));
    },
    settle(index, result) {
      resolvers[index](result);
    },
  };
}

function setup({ max = null, text = BASE_TEXT, count, write, originalValue } = {}) {
  const clock = createClock();
  const writer = write ? null : createWriter();
  const states = [];
  const controller = createSyncController({
    id: ID,
    vars: VARS,
    max,
    originalValue,
    write: write || writer.write,
    codec,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onState: (state) => states.push(state),
  });
  controller.start(text, count);
  /** 推进时钟并让到期后的写入发出去。 */
  const tick = async (ms) => {
    clock.tick(ms);
    await settle();
  };
  return { clock, writer, states, controller, tick };
}

test('start：状态 idle、不脏，计数用读到的值', () => {
  const { controller } = setup({ max: 4000, count: 12 });
  const state = controller.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.dirty, false);
  assert.equal(state.count, 12);
  assert.equal(state.max, 4000);
  assert.deepEqual(state.unknown, []);
  assert.equal(state.error, null);
});

test('输入后进入 pending，防抖到期后写入转换后的字段值，成功后回到 idle', async () => {
  const { writer, controller, tick } = setup();
  controller.input('新内容 {{门店名称}}');

  assert.equal(controller.getState().status, 'pending');
  assert.equal(controller.getState().dirty, true);
  assert.equal(writer.calls.length, 0);

  await tick(DEFAULT_DELAY_MS - 1);
  assert.equal(writer.calls.length, 0, '防抖到期前不写');

  await tick(1);
  assert.deepEqual(writer.calls, [{ id: ID, value: `新内容 ${G}\${13778}${G}` }]);

  writer.settle(0, { ok: true, counter: 12 });
  await settle();
  const state = controller.getState();
  assert.equal(state.status, 'idle');
  assert.equal(state.dirty, false);
  assert.equal(state.count, 12, '同步成功后显示页面的计数');
});

test('连续输入只在防抖到期后写一次，写的是最后一次的值', async () => {
  const { writer, controller, tick } = setup();
  controller.input('a');
  await tick(100);
  controller.input('ab');
  await tick(100);
  controller.input('abc');
  assert.equal(writer.calls.length, 0);

  await tick(DEFAULT_DELAY_MS);
  assert.equal(writer.calls.length, 1);
  assert.equal(writer.calls[0].value, 'abc');
});

test('组字期间的输入被忽略，组字结束后才处理', async () => {
  const { writer, controller, tick } = setup();
  controller.compositionStart();
  controller.input('zhong');
  controller.input('中');
  assert.equal(controller.getState().status, 'idle');
  assert.equal(writer.calls.length, 0);

  controller.compositionEnd('中文');
  assert.equal(controller.getState().status, 'pending');
  await tick(DEFAULT_DELAY_MS);
  assert.deepEqual(writer.calls, [{ id: ID, value: '中文' }]);
});

test('超限：状态 over，不安排同步；删减到上限内后自动恢复', async () => {
  const { clock, writer, controller, tick } = setup({ max: 5, text: 'abcde', count: 5 });
  controller.input('abcdef');

  assert.equal(controller.getState().status, 'over');
  assert.equal(controller.getState().count, 6);
  assert.equal(clock.size(), 0);
  await tick(1000);
  assert.equal(writer.calls.length, 0);

  controller.input('abcd');
  assert.equal(controller.getState().status, 'pending');
  await tick(DEFAULT_DELAY_MS);
  assert.deepEqual(writer.calls, [{ id: ID, value: 'abcd' }]);
});

test('上限未知时不会超限', () => {
  const { controller } = setup({ max: null });
  controller.input('很长很长很长的内容');
  assert.equal(controller.getState().status, 'pending');
});

test('计数按页面公式：每个变量算 1 个字，两侧保护字符各算 1 个字', () => {
  const { controller } = setup();
  controller.input('{{门店名称}}{{门店名称}}');
  assert.equal(controller.getState().count, 6);
});

test('写入失败：状态 error 带原因，仍是未同步', async () => {
  const { writer, controller, tick } = setup();
  controller.input('x');
  await tick(DEFAULT_DELAY_MS);
  writer.settle(0, { ok: false, error: '写入后页面内容与预期不一致' });
  await settle();

  const state = controller.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.error, '写入后页面内容与预期不一致');
  assert.equal(state.dirty, true);
});

test('写入抛异常也按失败处理', async () => {
  const { controller, tick } = setup({
    write: () => Promise.reject(new Error('桥接断了')),
  });
  controller.input('x');
  await tick(DEFAULT_DELAY_MS);

  assert.equal(controller.getState().status, 'error');
  assert.equal(controller.getState().error, '桥接断了');
});

test('出错后再输入会重试，成功后回到 idle', async () => {
  const { writer, controller, tick } = setup();
  controller.input('x');
  await tick(DEFAULT_DELAY_MS);
  writer.settle(0, { ok: false, error: '超时' });
  await settle();
  assert.equal(controller.getState().status, 'error');

  controller.input('xy');
  assert.equal(controller.getState().status, 'pending');
  assert.equal(controller.getState().error, null);
  await tick(DEFAULT_DELAY_MS);
  writer.settle(1, { ok: true, counter: 2 });
  await settle();
  assert.equal(controller.getState().status, 'idle');
});

test('写入期间文本又变了：旧结果作废，状态保持 pending，等下一次', async () => {
  const { writer, controller, tick } = setup();
  controller.input('a');
  await tick(DEFAULT_DELAY_MS);
  assert.equal(writer.calls.length, 1);

  controller.input('ab');
  writer.settle(0, { ok: true, counter: 1 });
  await settle();
  assert.equal(controller.getState().status, 'pending');
  assert.equal(controller.getState().dirty, true);

  await tick(DEFAULT_DELAY_MS);
  assert.equal(writer.calls.length, 2);
  assert.equal(writer.calls[1].value, 'ab');
  writer.settle(1, { ok: true, counter: 2 });
  await settle();
  assert.equal(controller.getState().status, 'idle');
});

test('superseded 的结果不作数，状态保持 pending', async () => {
  const { writer, controller, tick } = setup();
  controller.input('a');
  await tick(DEFAULT_DELAY_MS);
  writer.settle(0, { ok: true, superseded: true });
  await settle();
  assert.equal(controller.getState().status, 'pending');
  assert.equal(controller.getState().dirty, true);
});

test('flush：立即写入，不等防抖', async () => {
  const { writer, controller } = setup();
  controller.input('x');
  const promise = controller.flush();
  await settle();
  assert.equal(writer.calls.length, 1);
  writer.settle(0, { ok: true, counter: 1 });
  assert.equal(await promise, true);
  assert.equal(controller.getState().status, 'idle');
});

test('flush：已同步时不再写', async () => {
  const { writer, controller } = setup();
  assert.equal(await controller.flush(), true);
  assert.equal(writer.calls.length, 0);
});

test('flush：超限时返回 false，不写入', async () => {
  const { writer, controller } = setup({ max: 2, text: 'ab', count: 2 });
  controller.input('abc');
  assert.equal(await controller.flush(), false);
  assert.equal(writer.calls.length, 0);
  assert.equal(controller.getState().status, 'over');
});

test('flush：写入失败返回 false', async () => {
  const { writer, controller } = setup();
  controller.input('x');
  const promise = controller.flush();
  await settle();
  writer.settle(0, { ok: false, error: '失败' });
  assert.equal(await promise, false);
  assert.equal(controller.getState().status, 'error');
});

test('把文本改回与页面一致：回到 idle，不写入', async () => {
  const { writer, controller, tick } = setup();
  controller.input('改一下');
  controller.input(BASE_TEXT);
  assert.equal(controller.getState().status, 'idle');
  assert.equal(controller.getState().dirty, false);
  await tick(1000);
  assert.equal(writer.calls.length, 0);
});

test('未识别的变量出现在状态里，不阻止同步', async () => {
  const { writer, controller, tick } = setup();
  controller.input('{{甲}} 和 {{门店名称}}');
  assert.deepEqual(controller.getState().unknown, ['甲']);
  await tick(DEFAULT_DELAY_MS);
  assert.deepEqual(writer.calls, [{ id: ID, value: `{{甲}} 和 ${G}\${13778}${G}` }]);
});

test('destroy 之后不再响应，迟到的结果不回调', async () => {
  const { writer, states, controller, tick } = setup();
  controller.input('x');
  await tick(DEFAULT_DELAY_MS);
  const before = states.length;

  controller.destroy();
  writer.settle(0, { ok: true, counter: 1 });
  await settle();
  assert.equal(states.length, before);

  controller.input('y');
  await tick(1000);
  assert.equal(writer.calls.length, 1);
  assert.equal(await controller.flush(), false);
});

test('每次状态变化都会回调 onState', () => {
  const { states, controller } = setup();
  const before = states.length;
  controller.input('x');
  assert.ok(states.length > before);
  assert.equal(states[states.length - 1].status, 'pending');
});

test('写回的值沿用原值里变量标记的保护字符', async () => {
  const original = `或 ${G}\${13778}${G}已有值；写入\${13778}`;
  const display = codec.toDisplay(original, VARS);
  const { writer, controller, tick } = setup({ text: display, originalValue: original });

  controller.input(`${display}！`);
  await tick(DEFAULT_DELAY_MS);

  assert.equal(writer.calls[0].value, `${original}！`);
});
