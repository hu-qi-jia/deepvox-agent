// 内容脚本的启动时机：页内路由进入 /deepvox/agentbot 才初始化。

const test = require('node:test');
const assert = require('node:assert/strict');
const { AGENTBOT_PATH, CHECK_INTERVAL_MS, isAgentbotPath, whenAgentbot } = require('../src/lib/route-wait.js');

function fakeEnv(pathname) {
  const listeners = {};
  let intervalFn = null;
  let cleared = 0;
  const win = {
    addEventListener(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
    },
    removeEventListener(name, fn) {
      listeners[name] = (listeners[name] || []).filter((item) => item !== fn);
    },
    fire(name) {
      for (const fn of (listeners[name] || []).slice()) fn();
    },
  };
  return {
    window: win,
    location: { pathname },
    setInterval(fn, ms) {
      intervalFn = fn;
      return { ms };
    },
    clearInterval() {
      cleared += 1;
      intervalFn = null;
    },
    tick() {
      if (intervalFn) intervalFn();
    },
    listeners,
    cleared: () => cleared,
  };
}

test('isAgentbotPath：只认 /deepvox/agentbot 及其子路径', () => {
  assert.equal(isAgentbotPath('/deepvox/agentbot'), true);
  assert.equal(isAgentbotPath('/deepvox/agentbot/'), true);
  assert.equal(isAgentbotPath('/deepvox/agentbot/preview'), true);
  assert.equal(isAgentbotPath('/deepvox/agentbot2'), false);
  assert.equal(isAgentbotPath('/deepvox/robotsList'), false);
  assert.equal(isAgentbotPath('/deepvox/'), false);
  assert.equal(isAgentbotPath(''), false);
  assert.equal(isAgentbotPath(undefined), false);
  assert.match(AGENTBOT_PATH.source, /deepvox/);
  assert.ok(CHECK_INTERVAL_MS > 0);
});

test('whenAgentbot：已经在配置页就立刻回调，不注册监听和定时器', () => {
  const env = fakeEnv('/deepvox/agentbot');
  let calls = 0;
  const cancel = whenAgentbot(() => {
    calls += 1;
  }, env);
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(env.listeners), []);
  cancel();
  assert.equal(calls, 1);
});

test('whenAgentbot：页内路由切到 agentbot 时（pushState 不发事件）由轮询触发，只回调一次并停止监听', () => {
  const env = fakeEnv('/deepvox/robotsList');
  let calls = 0;
  whenAgentbot(() => {
    calls += 1;
  }, env);
  assert.equal(calls, 0);
  assert.equal(env.listeners.popstate.length, 1);
  assert.equal(env.listeners.hashchange.length, 1);

  env.tick();
  assert.equal(calls, 0, '还在列表页，不启动');

  env.location.pathname = '/deepvox/agentbot';
  env.tick();
  assert.equal(calls, 1);
  assert.equal(env.cleared(), 1, '触发后清掉定时器');
  assert.deepEqual(env.listeners.popstate, []);
  assert.deepEqual(env.listeners.hashchange, []);
  env.window.fire('popstate');
  env.tick();
  assert.equal(calls, 1, '只触发一次');
});

test('whenAgentbot：popstate 事件立刻检查；取消函数能停止等待', () => {
  const env = fakeEnv('/deepvox/robotsList');
  let calls = 0;
  whenAgentbot(() => {
    calls += 1;
  }, env);

  env.location.pathname = '/deepvox/agentbot';
  env.window.fire('popstate');
  assert.equal(calls, 1);

  const second = fakeEnv('/deepvox/robotsList');
  let secondCalls = 0;
  const cancel = whenAgentbot(() => {
    secondCalls += 1;
  }, second);
  cancel();
  second.location.pathname = '/deepvox/agentbot';
  second.tick();
  second.window.fire('popstate');
  assert.equal(secondCalls, 0);
  assert.equal(second.cleared(), 1);
});
