// 「一键结构化」的纯函数：拼提示词、清理模型输出、核对变量。
// 不碰 DOM，不发请求，node 测试直接用。
//
// 规则见 .agent/SPEC.md「结构化规则」（2026-12-05 使用者确认）。

(function (root) {
  'use strict';

  const SYSTEM_PROMPT = [
    '你是一个文本排版助手，整理的是呼入机器人配置里的「处理流程」文本。只做重排和断行，不改字。',
    '',
    '业务规则：',
    '1. 处理流程由若干「处理步骤」组成，每个步骤以标题行开始，例如「### 步骤2：收集设备型号」。标题用 #、##、###、#### 都可以，级别以原文为准。',
    '2. 步骤内是字段行，形如「字段名：内容」，常见字段有进入条件、动作、执行指令、话术引用、成功分支、失败分支、结束。字段名和顺序以原文为准：不新增、不删除、不改名，缺的字段不补「无」。',
    '3. 一个字段和别的字段挤在同一行时，拆成每个字段一行；字段内容里用 1、2、3、4 标出的分点，字段标题独占一行，每个分点各自一行。',
    '4. 处理步骤之外可能还有说明、备注、背景资料：这些内容不属于任何步骤，原样保留在步骤之外，不要并入步骤，也不要加字段名。',
    '5. 不增删、不改写任何文字。原文的错别字、标点都保留；术语和引用原样保留，例如「[S01-未匹配话术]」「步骤3A」「5升或10升」。',
    '6. 分点编号统一写成 1. 2. 3.；原文是 1、2、 的也改过来。',
    '7. 标题与标题之间恰好空一行；文本从第一个标题开始。',
    '8. {{变量名}} 原样保留，位置和数量都不变。',
    '9. 只输出整理后的文本本身，不要输出解释、代码块标记或前后缀。',
    '',
    '示例——输入：',
    '### 步骤2：收集设备型号',
    '进入条件：已确认设备名称，尚未确认型号。动作：询问用户设备信息 执行指令：RESPOND 话术引用：原磨坊用[S01-询问容量话术-原磨坊]；精磨坊用[S01-询问型号话术-精磨坊]；净水器用[S01-确认净水器型号话术] 成功分支：原磨坊5升或10升进入步骤3A；其他有效型号进入步骤3B；用户已给出故障信息时直接进入步骤4。 失败分支：型号或容量不在知识清单内进入步骤5（由步骤5选择[S01-未匹配话术]）；不得重复追问或猜测。 结束：不适用：本步骤只收集设备型号',
    '',
    '备注：以上「步骤2」只给实施人员看，不属于任何步骤。',
    '',
    '示例——输出：',
    '### 步骤2：收集设备型号',
    '进入条件：已确认设备名称，尚未确认型号。',
    '动作：询问用户设备信息',
    '执行指令：RESPOND',
    '话术引用：原磨坊用[S01-询问容量话术-原磨坊]；精磨坊用[S01-询问型号话术-精磨坊]；净水器用[S01-确认净水器型号话术]',
    '成功分支：原磨坊5升或10升进入步骤3A；其他有效型号进入步骤3B；用户已给出故障信息时直接进入步骤4。',
    '失败分支：型号或容量不在知识清单内进入步骤5（由步骤5选择[S01-未匹配话术]）；不得重复追问或猜测。',
    '结束：不适用：本步骤只收集设备型号',
    '',
    '备注：以上「步骤2」只给实施人员看，不属于任何步骤。',
    '',
    '输出前自检：字段是否都在各自的步骤里、步骤之外的备注是否保持原样；字段和分点是否都换了行；编号是否都是 1. 2. 3.；有没有改字；{{变量名}} 有没有少或多。',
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
