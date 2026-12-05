// 本地结构化：按规则把文本重排成固定格式，不调用模型，瞬间完成。
// 规则见 .agent/SPEC.md「结构化规则」（2026-12-05 使用者确认）。
//
// 只动换行和分点编号，不改任何文字：
// - #、##、###、#### 开头的行是标题，每个标题开始一个块；标题与标题之间恰好空一行
// - 字段（「标题：内容」）后面有分点的，标题独占一行，每个分点各自换行
// - 分点编号统一写成 1. 2. 3.
// - 其他行原样保留
//
// 纯函数，不碰 DOM，node 测试直接用。

(function (root) {
  'use strict';

  const HEADING = /^(#{1,4})(?!#)\s*(.*)$/;
  // 「标题：内容」：标题 1 ~ 12 个字，不含空白、#、冒号和常见标点。
  const FIELD = /^([^\s#：:，。；、,.;:()（）]{1,12})([：:])(.*)$/;
  // 行首的分点编号：1. 1、 1．；后面紧跟数字的不算（1.5万）。
  const POINT_LINE = /^(\s*)(\d+)\s*[.、．](?!\d)/;
  // 处理步骤里的常见字段。只用来识别「几个字段挤在同一行」的情况；字段名本身以原文为准。
  const STEP_FIELDS = ['进入条件', '动作', '执行指令', '话术引用', '成功分支', '失败分支', '结束'];
  const JOINED_FIELD = new RegExp(`(^|[\\s。；;！？])(${STEP_FIELDS.join('|')})[：:]`, 'g');

  /**
   * 「进入条件：…。动作：… 执行指令：…」这种几个字段挤在一行的，拆成每个字段一行。
   * 只认常见字段名，并且字段名前面必须是开头、空白或句读——正文里的「下一步动作：」不拆。
   */
  function splitJoinedFields(line) {
    const starts = [];
    const re = new RegExp(JOINED_FIELD.source, 'g');
    let match;
    while ((match = re.exec(line))) starts.push(match.index + match[1].length);
    if (starts.length < 2) return null;

    const out = [];
    const head = line.slice(0, starts[0]).replace(/\s+$/, '');
    if (head) out.push(head);
    for (let i = 0; i < starts.length; i += 1) {
      const end = i + 1 < starts.length ? starts[i + 1] : line.length;
      out.push(line.slice(starts[i], end).replace(/\s+$/, ''));
    }
    return out;
  }

  /**
   * 找出内容里每个分点的起始位置（数字 + . / 、 / ．，后面不是数字）。
   * 分点必须出现在开头、空白或句读之后——「S01、S02」里的 01 不算分点。
   */
  function findPoints(content) {
    const points = [];
    const re = /(^|[\s。；;，,、])(\d+)\s*[.、．](?!\d)/g;
    let match;
    while ((match = re.exec(content))) {
      const lead = match[1].length;
      points.push({
        index: match.index + lead,
        end: match.index + match[0].length,
        number: match[2],
      });
    }
    return points;
  }

  /**
   * 把「标题：1.xxx 2.xxx」拆成多行；没有分点或拆不了时返回 null。
   * 分点前面还有话时，那句话留在标题行，避免丢字。
   */
  function splitFieldLine(line) {
    const field = FIELD.exec(line);
    if (!field) return null;
    const content = field[3];
    const points = findPoints(content);
    if (points.length === 0) return null;

    const prefix = content.slice(0, points[0].index).replace(/\s+$/, '');
    const out = [`${field[1]}${field[2]}${prefix}`];
    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      const next = points[i + 1] ? points[i + 1].index : content.length;
      const text = content.slice(point.end, next).replace(/\s+$/, '');
      out.push(`${point.number}.${text}`);
    }
    return out;
  }

  /**
   * @param text 原文
   * @returns {string} 按规则排好版的文本（只动换行和分点编号）
   */
  function formatStructure(text) {
    const src = String(text === null || text === undefined ? '' : text)
      .replace(/^﻿/, '')
      .replace(/\r\n?/g, '\n');
    const lines = src.split('\n');
    const out = [];

    const trimTrailingBlanks = () => {
      while (out.length && out[out.length - 1] === '') out.pop();
    };
    const hasContent = () => out.some((line) => line !== '');

    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      if (line === '') {
        out.push('');
        continue;
      }
      if (HEADING.test(line)) {
        // 标题之间恰好空一行；第一个标题前面不留空行。
        if (hasContent()) {
          trimTrailingBlanks();
          out.push('');
        } else {
          trimTrailingBlanks();
        }
        out.push(line);
        continue;
      }
      const point = POINT_LINE.exec(line);
      if (point) {
        out.push(`${point[1]}${point[2]}.${line.slice(point[0].length)}`);
        continue;
      }
      const joined = splitJoinedFields(line);
      if (joined) {
        for (const segment of joined) {
          const split = splitFieldLine(segment);
          if (split) out.push(...split);
          else out.push(segment);
        }
        continue;
      }
      const split = splitFieldLine(line);
      if (split) {
        out.push(...split);
        continue;
      }
      out.push(line);
    }

    trimTrailingBlanks();
    return out.join('\n');
  }

  const api = { formatStructure, splitFieldLine, splitJoinedFields };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptStructureFormat = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
