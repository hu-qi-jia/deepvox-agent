// 测试用的手动时钟和 Promise 结算助手。

'use strict';

function createClock() {
  let now = 0;
  let handle = 0;
  const tasks = new Map();
  return {
    setTimer(fn, ms) {
      handle += 1;
      tasks.set(handle, { fn, at: now + ms });
      return handle;
    },
    clearTimer(id) {
      tasks.delete(id);
    },
    /** 推进时间，到期的任务立即执行。 */
    tick(ms) {
      now += ms;
      for (const [id, task] of [...tasks]) {
        if (task.at <= now) {
          tasks.delete(id);
          task.fn();
        }
      }
    },
    size: () => tasks.size,
  };
}

/** 让被测代码里的 Promise 链走完（连续让出几次微任务）。 */
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

module.exports = { createClock, settle };
