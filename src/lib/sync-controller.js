// 弹窗编辑的同步控制：把「文本域里的显示文本」变成「写回页面的字段值」，
// 并管理防抖、输入法组字、超限和未同步状态。
//
// 状态：
// - idle：    文本与页面一致（刚打开，或刚同步成功）
// - pending： 有改动等待同步（防抖计时中，或写入进行中）
// - over：    超出字数上限，停止同步
// - error：   写入失败或写后核对不一致，停止同步
//
// 规则：
// - 输入后防抖 150ms 再同步；组字期间（composition）的输入不处理，组字结束才处理
// - 超过上限不写页面；删减到上限内后自动恢复
// - flush() 立即同步（关闭、失焦、切换标签页前调用），返回是否已同步
// - 写入是异步的：写入期间文本又变了，旧结果作废，交给下一次
//
// 这个文件不碰 DOM，计时器可以注入，node 测试直接用。

(function (root) {
  'use strict';

  const DEFAULT_DELAY_MS = 150;

  /**
   * @param options {
   *   id: 字段 id,
   *   vars: 变量清单 [{ id, name }],
   *   max: 字数上限（null / undefined 表示未知）,
   *   originalValue: 打开时读到的字段值（写回时沿用其中变量标记的保护字符）,
   *   write: (id, value) => Promise<{ ok, error?, superseded?, counter? }>,
   *   codec: { fromDisplay(text, vars, originalValue) => { value, unknown }, countText(value) => number },
   *   delayMs?, setTimer?, clearTimer?,
   *   onState?: (state) => void
   * }
   */
  function createSyncController(options) {
    const { id, vars, write, codec } = options;
    const originalValue = options.originalValue; // 打开时读到的字段值，写回时沿用它的变量保护字符
    const max = typeof options.max === 'number' ? options.max : null;
    const delayMs = options.delayMs === undefined ? DEFAULT_DELAY_MS : options.delayMs;
    const setTimer = options.setTimer || setTimeout;
    const clearTimer = options.clearTimer || clearTimeout;
    const onState = typeof options.onState === 'function' ? options.onState : () => {};

    let latest = null; // 当前文本的快照 { text, value, unknown, count }
    let syncedText = null; // 已知已在页面上的文本
    let pageCount = null; // 最近一次写入后页面显示的计数
    let status = 'idle';
    let error = null;
    let composing = false;
    let timer = null;
    let destroyed = false;

    function snapshotOf(text) {
      const { value, unknown } = codec.fromDisplay(text, vars, originalValue);
      return { text, value, unknown, count: codec.countText(value) };
    }

    function isOver(snapshot) {
      return max !== null && snapshot.count > max;
    }

    function isDirty() {
      return latest !== null && latest.text !== syncedText;
    }

    function getState() {
      return {
        status,
        text: latest ? latest.text : '',
        count: pageCount !== null ? pageCount : latest ? latest.count : 0,
        max,
        unknown: latest ? latest.unknown.slice() : [],
        error,
        dirty: isDirty(),
      };
    }

    function notify() {
      if (!destroyed) onState(getState());
    }

    function clearPendingTimer() {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
    }

    /** 立即同步当前文本。返回的 Promise 在同步结束后兑现：true 表示已在页面上。 */
    function run() {
      clearPendingTimer();
      const snapshot = latest;
      if (!snapshot || snapshot.text === syncedText) {
        status = 'idle';
        error = null;
        notify();
        return Promise.resolve(true);
      }
      if (isOver(snapshot)) {
        status = 'over';
        notify();
        return Promise.resolve(false);
      }

      status = 'pending';
      error = null;
      notify();

      return Promise.resolve()
        .then(() => write(id, snapshot.value))
        .catch((reason) => ({ ok: false, error: reason && reason.message ? reason.message : String(reason) }))
        .then((result) => {
          if (destroyed) return false;
          // 桥接那边有更新的写入在路上：结果不作数，等那一次。
          if (result && result.superseded) return false;
          // 写入期间文本又变了：页面上是旧文本，交给下一次同步。
          if (latest.text !== snapshot.text) return false;
          if (result && result.ok) {
            syncedText = snapshot.text;
            pageCount = typeof result.counter === 'number' ? result.counter : snapshot.count;
            status = 'idle';
            error = null;
            notify();
            return true;
          }
          status = 'error';
          error = (result && result.error) || '写入失败';
          notify();
          return false;
        });
    }

    /** 打开时调用：把读到的内容当作已在页面上的基线。count 省略时自己算。 */
    function start(text, count) {
      latest = snapshotOf(text);
      if (typeof count === 'number') latest.count = count;
      syncedText = text;
      pageCount = null;
      status = 'idle';
      error = null;
      composing = false;
      clearPendingTimer();
      notify();
    }

    function setText(text) {
      if (destroyed) return;
      latest = snapshotOf(text);
      pageCount = null;
      clearPendingTimer();

      if (latest.text === syncedText) {
        status = 'idle';
        error = null;
        notify();
        return;
      }
      if (isOver(latest)) {
        status = 'over';
        notify();
        return;
      }
      status = 'pending';
      error = null;
      notify();
      timer = setTimer(() => {
        timer = null;
        run();
      }, delayMs);
    }

    /** 文本域的 input 事件：组字期间忽略。 */
    function input(text) {
      if (composing) return;
      setText(text);
    }

    function compositionStart() {
      composing = true;
    }

    function compositionEnd(text) {
      composing = false;
      setText(text);
    }

    /** 关闭、失焦、切换标签页前调用。 */
    function flush() {
      if (destroyed) return Promise.resolve(false);
      if (!isDirty()) return Promise.resolve(true);
      return run();
    }

    function destroy() {
      destroyed = true;
      clearPendingTimer();
    }

    return {
      start,
      input,
      compositionStart,
      compositionEnd,
      flush,
      getState,
      isDirty,
      destroy,
    };
  }

  const api = { createSyncController, DEFAULT_DELAY_MS };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptSyncController = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
