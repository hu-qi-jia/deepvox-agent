// 结构化格式规则（纯函数）：检查一段文本是否符合「结构化规则」。
// 不碰 DOM，node 测试、命令行脚本和弹窗都用它。
//
// 规则（2026-12-05 使用者确认，见 .agent/SPEC.md「结构化规则」）：
// 1. ### 和 #### 各自开始一个块，块之间恰好空一行，文本从第一个块标题开始
// 2. 块内「标题：内容」是字段，字段名和顺序以原文为准
// 3. 字段后面有分点的，标题独占一行，每个分点各自换行
// 4. 分点编号统一写成 1. 2. 3.
// 5. 没有分点的字段保持同一行
//
// 只报「能机械判定」的违规；字段名、顺序、内容是否被改写不在这里判断。

(function (root) {
  'use strict';

  const RULES = Object.freeze({
    HEADING_LEVEL: '块标题只用 ### 或 ####',
    HEADING_TEXT: '块标题后面要有文字',
    BLOCK_GAP: '块之间恰好空一行',
    FIRST_BLOCK: '文本从第一个块标题开始',
    FIELD_POINTS: '有分点的字段：标题独占一行，分点各自换行',
    POINT_NUMBER: '分点编号统一写成 1. 2. 3.',
  });

  /** ### 或 #### 开头（后面不能再跟 #）。 */
  const HEADING = /^(#{3,4})(?!#)\s*(.*)$/;
  /** 以 # 开头但不是 ### / #### 的行。 */
  const WRONG_HEADING = /^(?:#{1,2}(?:\s|$)|#{5,}\s?)/;
  /** 「标题：内容」：标题 1 ~ 12 个字，不含空白、#、冒号和常见标点。 */
  const FIELD = /^([^\s#：:，。；、,.;:()（）]{1,12})[：:](.*)$/;
  /** 行首的分点编号：1. 1、 1．；后面紧跟数字的不算（1.5万）。 */
  const POINT_START = /^\s*(\d+)\s*([.、．])(?!\d)/;
  /** 挤在一行里的分点：前面是行首、空白或句读，后面是编号加内容。 */
  const INLINE_POINT = /(^|[\s。；;，,、])\d+[.、．](?!\d)\s*\S/;

  /**
   * @param text 待检查的文本
   * @returns {Array<{line: number, rule: string, message: string}>} 违规列表；空数组表示符合规则。
   *   line 从 1 开始，按换行符切分（\r\n 和 \r 都算一行）。
   */
  function checkFormat(text) {
    const source = String(text === null || text === undefined ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    if (!source.trim()) return [];

    const lines = source.split('\n');
    const problems = [];
    const add = (index, rule, message) => problems.push({ line: index + 1, rule, message });

    let firstHeading = -1;
    let leadReported = false;

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];

      if (WRONG_HEADING.test(line)) {
        add(index, 'HEADING_LEVEL', '这一行以 # 开头，但不是 ### 或 ####');
        if (firstHeading < 0) firstHeading = index;
        continue;
      }

      const heading = HEADING.exec(line);
      if (heading) {
        // 第一个块标题前面有没有空行由 FIRST_BLOCK 报，不重复报 BLOCK_GAP。
        const isFirst = firstHeading < 0;
        if (isFirst) firstHeading = index;
        if (!heading[2].trim()) add(index, 'HEADING_TEXT', '块标题后面没有文字');
        if (!isFirst) {
          if (lines[index - 1].trim() !== '') {
            add(index, 'BLOCK_GAP', '块标题前面要空一行');
          } else if (index >= 2 && lines[index - 2].trim() === '') {
            add(index, 'BLOCK_GAP', '块之间只空一行，这里空了两行以上');
          }
        }
        continue;
      }

      if (firstHeading < 0) {
        if (!leadReported) {
          leadReported = true;
          add(index, 'FIRST_BLOCK', line.trim() ? '第一个块标题之前不能有内容' : '开头不要留空行');
        }
        continue;
      }

      const point = POINT_START.exec(line);
      if (point) {
        if (point[2] !== '.') {
          add(index, 'POINT_NUMBER', `分点编号写成了「${point[1]}${point[2]}」，应写成「${point[1]}.」`);
        }
        continue;
      }

      const field = FIELD.exec(line);
      if (field && INLINE_POINT.test(field[2])) {
        add(index, 'FIELD_POINTS', '字段后面有分点：字段标题独占一行，每个分点各自换行');
      }
    }

    return problems;
  }

  const api = { RULES, checkFormat };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptFormatRules = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
