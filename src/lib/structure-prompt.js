// 「一键结构化」的纯函数：拼提示词、清理模型输出、核对变量。
// 不碰 DOM，不发请求，node 测试直接用。
//
// 规则见 .agent/SPEC.md「结构化规则」（2026-12-05 使用者确认）。

(function (root) {
  'use strict';

  const SYSTEM_PROMPT = [
    '你是一个文本排版助手。把用户给的文本整理成固定格式，只做重排和断行，不改字。',
    '',
    '规则：',
    '1. 以 #、##、###、#### 开头的行是标题，每个标题开始一个新块；标题与标题之间恰好空一行；文本从第一个标题开始。',
    '2. 块内形如「标题：内容」的行是字段。字段名和顺序以原文为准：不新增、不删除、不改名，缺的字段不补「无」。',
    '3. 字段后面有分点的（1、2、3、4）：字段标题独占一行，每个分点各自占一行。',
    '4. 分点编号统一写成 1. 2. 3.；原文是 1、2、 的也改过来。',
    '5. 字段后面没有分点的，保持「标题：内容」在同一行。',
    '6. 不增删、不改写任何文字，只调整换行和第 4 条的编号写法。原文的错别字、标点都保留。',
    '7. 文本里的 {{变量名}} 必须原样保留，位置和数量都不能变。',
    '8. 只输出整理后的文本本身，不要输出解释、代码块标记或前后缀。',
    '',
    '输出前自检：标题之间是否恰好空一行；有分点的字段是否标题独占一行、分点各自换行；编号是否都是 1. 2. 3.；有没有改字；{{变量名}} 有没有少或多。',
  ].join('\n');

  const VARIABLE = /\{\{([^{}]+)\}\}/g;

  /** 拼发给模型的消息：规则在 system，原文在 user。 */
  function buildMessages(text) {
    return [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: String(text === null || text === undefined ? '' : text) },
    ];
  }

  /** 模型有时会把整段输出包在 ``` 里，或者前后带空行：去掉这些外壳。 */
  function cleanModelOutput(text) {
    let out = String(text === null || text === undefined ? '' : text).replace(/\r\n?/g, '\n');
    const fenced = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(out.trim());
    if (fenced) out = fenced[1];
    return out.replace(/^\s*\n+/, '').replace(/\n\s*$/, '');
  }

  function countVariables(text) {
    const counts = new Map();
    const source = String(text === null || text === undefined ? '' : text);
    for (const match of source.matchAll(VARIABLE)) {
      const name = match[1];
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return counts;
  }

  /**
   * 核对两段文本里的 {{变量名}}：名称和次数都要一样。
   * @returns {{ same: boolean, missing: string[], added: string[] }}
   *   missing：新文里少了的（按原文里的次数补足）；added：新文里多出来的
   */
  function compareVariables(original, result) {
    const before = countVariables(original);
    const after = countVariables(result);
    const missing = [];
    const added = [];

    for (const [name, count] of before) {
      const left = after.get(name) || 0;
      for (let i = left; i < count; i += 1) missing.push(name);
    }
    for (const [name, count] of after) {
      const left = before.get(name) || 0;
      for (let i = left; i < count; i += 1) added.push(name);
    }

    return { same: missing.length === 0 && added.length === 0, missing, added };
  }

  const api = { SYSTEM_PROMPT, buildMessages, cleanModelOutput, compareVariables };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptStructure = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
