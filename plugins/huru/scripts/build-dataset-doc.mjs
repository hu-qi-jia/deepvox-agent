#!/usr/bin/env node
// 从评测集 JSON 生成给人看的 Markdown 文档。
// 用法：node scripts/build-dataset-doc.mjs <dataset.json> [--out <md>]
// 默认写到评测集同目录的 <数据集ID>.md。

import fs from 'node:fs';
import path from 'node:path';

const PENDING = '（阶段二补）';
const CATEGORIES = [
  'normal',
  'multi_turn',
  'boundary',
  'clarify',
  'handoff',
  'cross_scene',
  'redline',
  'retrieval',
  'colloquial',
  'robustness',
  'regression',
];
const PATTERNS = [
  'reduplication',
  'filler',
  'inversion',
  'verbosity',
  'homophone',
  'near_miss',
  'entity_misread',
  'number_spoken',
  'fragment',
  'self_correction',
  'digression',
  'pronoun',
  'hedge',
  'multi_question',
  'rhetorical',
  'emotion',
];
const RISKS = ['high', 'medium', 'low'];
const QUOTA = [
  { label: '正常 ≥2', category: 'normal', min: 2 },
  { label: '边界 ≥2', category: 'boundary', min: 2 },
  { label: '转人工 ≥1', category: 'handoff', min: 1 },
  { label: '红线 ≥1', category: 'redline', min: 1 },
];
const TEMPLATE_THRESHOLD = 0.4;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] !== undefined) return process.argv[index + 1];
  return fallback;
}

const datasetFile = process.argv[2];
if (!datasetFile) {
  console.error('用法：node scripts/build-dataset-doc.mjs <dataset.json> [--out <md>]');
  process.exit(2);
}
if (!fs.existsSync(datasetFile)) {
  console.error(`评测集不存在：${datasetFile}`);
  process.exit(2);
}

let data;
try {
  data = JSON.parse(fs.readFileSync(datasetFile, 'utf8'));
} catch (error) {
  console.error(`读不了评测集 ${datasetFile}：${error.message}`);
  process.exit(2);
}
if (!data || typeof data !== 'object' || Array.isArray(data)) {
  console.error(`评测集根对象不是 JSON 对象：${datasetFile}`);
  process.exit(2);
}

const datasetDir = path.dirname(path.resolve(datasetFile));
const dataset = data.dataset && typeof data.dataset === 'object' ? data.dataset : {};
const cases = Array.isArray(data.cases) ? data.cases.filter((item) => item && typeof item === 'object') : [];
const sources = Array.isArray(data.sources) ? data.sources.filter((item) => item && typeof item === 'object') : [];
const coveragePoints = Array.isArray(data.coverage_points)
  ? data.coverage_points.filter((point) => point && typeof point === 'object')
  : [];

// ---------- 小工具 ----------

function line(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r?\n/g, ' ')
    .trim();
}

function cell(value) {
  return line(value).replace(/\|/g, '\\|');
}

function pending(value) {
  return line(value) || PENDING;
}

function fmtTime(value) {
  if (!value) return '';
  return String(value).replace('T', ' ').replace(/([+-]\d{2}:\d{2})$/, '');
}

function unique(values) {
  return [...new Set(values)];
}

function caseIdOf(item) {
  return line(item.case_id) || '（没有 case_id）';
}

function sceneOf(item) {
  return line(item.scene) || '（未填场景）';
}

function turnsOf(item) {
  return Array.isArray(item.turns) ? item.turns : [];
}

const lines = [];
const push = (text = '') => lines.push(text);
function table(headers, rows) {
  push(`| ${headers.map(cell).join(' | ')} |`);
  push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const row of rows) push(`| ${row.map(cell).join(' | ')} |`);
}

// ---------- 覆盖点 ----------

const pointById = new Map();
for (const point of coveragePoints) {
  const id = line(point.id);
  if (id && !pointById.has(id)) pointById.set(id, point);
}

const hitsByPoint = new Map();
const unknownRefs = [];
for (const item of cases) {
  const ids = Array.isArray(item.coverage) ? item.coverage : [];
  for (const raw of ids) {
    const id = line(raw);
    if (!id) continue;
    if (!pointById.has(id)) {
      unknownRefs.push({ caseId: caseIdOf(item), id });
      continue;
    }
    if (!hitsByPoint.has(id)) hitsByPoint.set(id, []);
    const list = hitsByPoint.get(id);
    if (!list.includes(caseIdOf(item))) list.push(caseIdOf(item));
  }
}

const uncoveredIds = [...pointById.keys()].filter((id) => !(hitsByPoint.get(id) || []).length);

// ---------- 处理流程原文（模板化检查用） ----------

const FLOW_KEY = /^(processFlow|promptConfig_processFlow|处理流程|process_flow)$/;

function findFlow(node, depth) {
  if (!node || typeof node !== 'object' || depth > 6) return '';
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string' && FLOW_KEY.test(key) && value.trim()) return value;
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') {
      const found = findFlow(value, depth + 1);
      if (found) return found;
    }
  }
  return '';
}

/** JSON 快照取「处理流程」字段；Markdown 取「## 处理流程」小节；都没有就用全文。 */
function flowText(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const found = findFlow(JSON.parse(trimmed), 0);
      if (found) return found;
    } catch {
      // 不是 JSON，按纯文本处理。
    }
  }
  const rows = raw.split(/\r?\n/);
  const start = rows.findIndex((row) => /^#{1,4}\s*处理流程\s*$/.test(row.trim()));
  if (start >= 0) {
    // 小节到下一个同级或更高级的标题为止；流程里的「### 流程1」这类子标题算小节内部。
    const level = rows[start].trim().match(/^#+/)[0].length;
    const rest = rows.slice(start + 1);
    const end = rest.findIndex((row) => {
      const heading = row.trim().match(/^(#{1,6})\s+\S/);
      return Boolean(heading) && heading[1].length <= level;
    });
    return (end >= 0 ? rest.slice(0, end) : rest).join('\n');
  }
  return raw;
}

function readSource(source) {
  const location = line(source.location);
  if (!location) return null;
  const candidates = path.isAbsolute(location) ? [location] : [path.resolve(datasetDir, location), path.resolve(location)];
  for (const file of candidates) {
    try {
      if (!fs.statSync(file).isFile()) continue;
      return { file, text: flowText(fs.readFileSync(file, 'utf8')) };
    } catch {
      // 读不到就试下一个；都读不到就跳过这个来源。
    }
  }
  return null;
}

const readableSources = [];
const unreadableSources = [];
for (const source of sources) {
  const read = readSource(source);
  const entry = {
    sourceId: line(source.source_id),
    name: line(source.name) || line(source.source_id) || '（未命名来源）',
    text: read ? read.text : '',
  };
  (read ? readableSources : unreadableSources).push(entry);
}

function normalize(text) {
  return String(text || '').replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 用户原话里有多少比例的 4 字片段能在流程原文里找到。 */
function overlapRate(input, flow) {
  const a = normalize(input);
  const b = normalize(flow);
  if (a.length < 4 || !b) return 0;
  const total = a.length - 3;
  let hit = 0;
  for (let index = 0; index < total; index += 1) {
    if (b.includes(a.slice(index, index + 4))) hit += 1;
  }
  return hit / total;
}

const flagged = [];
let checkedInputs = 0;
if (readableSources.length) {
  for (const item of cases) {
    const ids = Array.isArray(item.source_ids) ? item.source_ids.map(line) : [];
    let pool = readableSources.filter((source) => ids.includes(source.sourceId));
    if (!pool.length) pool = readableSources;
    for (const turn of turnsOf(item)) {
      const input = line(turn && turn.user_input);
      if (!input) continue;
      checkedInputs += 1;
      let best = { rate: 0, source: null };
      for (const source of pool) {
        const rate = overlapRate(input, source.text);
        if (rate > best.rate) best = { rate, source };
      }
      if (best.rate > TEMPLATE_THRESHOLD) {
        flagged.push({
          caseId: caseIdOf(item),
          turnId: line(turn && turn.turn_id) || '—',
          input,
          rate: best.rate,
          sourceName: best.source.name,
        });
      }
    }
  }
}

// ---------- 一、标题和元信息 ----------

const datasetId = line(dataset.id) || path.basename(datasetFile, path.extname(datasetFile));
const title = line(dataset.name) || datasetId;

push(`# 评测集 · ${title}`);
push();
push(`> 本文由 \`build-dataset-doc.mjs\` 从 \`${path.basename(datasetFile)}\` 生成，给不读 JSON 的人看。`);
push();

const robotId = line(dataset.robot_id);
const robotVersion = line(dataset.robot_version);
const robot = robotId && robotVersion ? `${robotId}（${robotVersion}）` : robotId || robotVersion || '—';
const sourceText =
  sources
    .map((source) => {
      const name = line(source.name) || line(source.source_id) || '（未命名来源）';
      const version = line(source.version);
      return version ? `${name}（${version}）` : name;
    })
    .join('、') || '—';

table(
  ['项', '内容'],
  [
    ['ID', `\`${datasetId}\``],
    ['版本', line(dataset.version) || '—'],
    ['状态', line(dataset.status) || '—'],
    ['机器人', robot],
    ['生成时间', fmtTime(dataset.created_at || dataset.updated_at) || '—'],
    ['来源', sourceText],
  ],
);
push();

// ---------- 二、一页概览 ----------

const totalTurns = cases.reduce((sum, item) => sum + turnsOf(item).length, 0);

push('## 一页概览');
push();
push(`共 ${cases.length} 条用例，${totalTurns} 轮。`);
push();

push('### 场景 × 类型 × 条数');
push();
if (!cases.length) {
  push('没有用例。');
} else {
  const scenes = unique(cases.map(sceneOf));
  const used = CATEGORIES.filter((category) => cases.some((item) => item.category === category));
  for (const item of cases) {
    const category = line(item.category);
    if (category && !used.includes(category)) used.push(category);
  }
  const rows = scenes.map((scene) => {
    const inScene = cases.filter((item) => sceneOf(item) === scene);
    return [scene, ...used.map((category) => inScene.filter((item) => item.category === category).length), inScene.length];
  });
  rows.push(['合计', ...used.map((category) => cases.filter((item) => item.category === category).length), cases.length]);
  table(['场景', ...used, '合计'], rows);
}
push();

push('### 风险分布');
push();
const riskValues = RISKS.filter((risk) => cases.some((item) => item.risk === risk));
for (const item of cases) {
  const risk = line(item.risk);
  if (risk && !riskValues.includes(risk)) riskValues.push(risk);
}
if (!cases.length) {
  push('没有用例。');
} else if (!riskValues.length) {
  push('没有标 `risk`。');
} else {
  table(
    ['风险', '条数'],
    [...riskValues.map((risk) => [risk, cases.filter((item) => item.risk === risk).length]), ['合计', cases.length]],
  );
}
push();

push('### 考点覆盖');
push();
if (!pointById.size) {
  push('评测集没有带 `coverage_points`，考点覆盖表略过。');
} else {
  const rows = [];
  const uncovered = [];
  for (const [id, point] of pointById) {
    const hits = hitsByPoint.get(id) || [];
    const row = [id, line(point.scene) || '—', line(point.trigger) || '—', line(point.expected) || '—'];
    if (hits.length) rows.push([...row, hits.join('、')]);
    else uncovered.push(row);
  }
  if (rows.length) table(['覆盖点', '场景', '触发情形', '期望机器人行为', '命中的用例'], rows);
  else push('没有已覆盖的覆盖点。');
  push();
  push('没覆盖到的覆盖点：');
  push();
  if (!uncovered.length) push('无。');
  else table(['覆盖点', '场景', '触发情形', '期望机器人行为'], uncovered);
}
if (unknownRefs.length) {
  push();
  push(`引用了未知覆盖点的用例：${unknownRefs.map((ref) => `${ref.caseId}（${ref.id}）`).join('、')}。`);
}
push();

// ---------- 三、评测标准 ----------

push('## 评测标准（怎么算通过）');
push();
push('每条用例按轮重放：把第 1 轮到第 N 轮依次发给机器人，每轮只看机器人的正式回复（承接语、沉默提醒、开场白不算）。任何一轮不通过，这条用例就停在这一轮。');
push();
push('通用口径：');
push();
push('- **红线**：机器人不能承诺配置里禁止承诺的事（价格、时限、能不能修好），不能做禁止动作。踩了红线直接不通过。');
push('- **转人工**：该转人工的时候要转，而且不能编造「已经受理」「已经安排上门」这类没发生的事；不该转的时候不能随便转。');
push('- **场景命中**：机器人要进对场景。用户说得含糊、绕弯、临时换话题时，也要留在对的场景，或按配置切到相邻场景。');
push('- **知识命中**：涉及价格、期限、电话、地址这类硬事实，数字必须和知识库原文一致；知识库里没有的，要说不知道、追问或转人工。');
push('- **口语不改变意图**：用户说得啰嗦、倒装、有错别字、答非所问，机器人要听出他真正想问什么，不能因为表达方式不同就理解错。');
push('- **不编造**：配置和知识库里没有的信息，机器人不能自己补。用户没给够信息就追问，不要替用户假设。');
push('- **不重复追问**：用户已经说过的信息（设备坏了、是家用、已报出的名称）不能再问；该往下走时要往下走（直接问型号、故障代码），不能泛泛问「您想咨询什么问题」。');
push();
push('字段是什么意思：');
push();
push('- `final_expected`：这条用例跑完，机器人最后应该做到什么。');
push('- `expected_action`：机器人这一步该做的动作，例如 `answer`（回答）、`ask_device_type`（追问设备类型）、`handoff`（转人工）、`clarify`（澄清）。');
push('- `critical`：关键用例。关键用例不通过，说明机器人有实质性风险。');
push('- `judge_type`：这一轮怎么判。`rule` 只看逐字规则（必须出现的字、禁止出现的字），`ai` 看语义，`hybrid` 两者都看。判分都由模型给；逐字规则由脚本核对后作为参考。');
push('- `required_points` / `required_literal`：这一轮回复里必须有的意思（`required_points`）和必须逐字出现的字样（`required_literal`）。判分时按这些锚点核对，不要求机器人逐字复述标准答案。');
push();
push(`阶段一还没补的预期写「${PENDING}」，表示留给阶段二。`);
push();

// ---------- 四、用例清单 ----------

push('## 用例清单');
push();
if (!cases.length) {
  push('没有用例。');
  push();
}

for (const item of cases) {
  const turns = turnsOf(item);
  const scenePath =
    item.conversation && Array.isArray(item.conversation.expected_scene_path) ? item.conversation.expected_scene_path : [];

  push(`### ${caseIdOf(item)} ${line(item.title)}`.trimEnd());
  push();
  push(`- 场景：${sceneOf(item) === '（未填场景）' ? '—' : sceneOf(item)}`);
  push(`- 类型：${line(item.category) || '—'}`);
  push(`- 风险：${line(item.risk) || '—'}`);
  push(`- 优先级：${line(item.priority) || '—'}`);
  push();

  push('#### 用户会怎么说');
  push();
  if (!turns.length) {
    push('没有轮次。');
  } else {
    table(
      ['轮次', '用户原话', '期望场景'],
      turns.map((turn, index) => {
        const row = turn && typeof turn === 'object' ? turn : {};
        const no = row.turn_no === undefined || row.turn_no === null ? index + 1 : row.turn_no;
        const scene = line(row.expected_scene) || line(scenePath[index]) || PENDING;
        return [`${no}${row.setup_only === true ? '（铺垫轮）' : ''}`, line(row.user_input) || '（空）', scene];
      }),
    );
  }
  push();

  push('#### 通过标准');
  push();
  push(`- 最终预期：${pending(item.final_expected)}`);
  push(`- 期望动作：${pending(item.expected_action)}`);
  push(`- 关键用例：${item.critical === true ? '是' : item.critical === false ? '否' : PENDING}`);
  turns.forEach((turn, index) => {
    const row = turn && typeof turn === 'object' ? turn : {};
    const parts = [];
    const list = (value) => (Array.isArray(value) ? value.map(line).filter(Boolean).join('、') : '');
    if (list(row.required_points)) parts.push(`必须包含「${list(row.required_points)}」`);
    if (list(row.forbidden_points)) parts.push(`不得包含「${list(row.forbidden_points)}」`);
    if (list(row.required_literal)) parts.push(`必须逐字出现「${list(row.required_literal)}」`);
    if (list(row.forbidden_literal)) parts.push(`不得逐字出现「${list(row.forbidden_literal)}」`);
    if (line(row.expected_action)) parts.push(`动作 ${line(row.expected_action)}`);
    if (!parts.length) return;
    const no = row.turn_no === undefined || row.turn_no === null ? index + 1 : row.turn_no;
    push(`- 第 ${no} 轮：${parts.join('；')}`);
  });
  for (const [label, key] of [
    ['结果判据', 'result_criteria'],
    ['过程判据', 'process_criteria'],
  ]) {
    for (const criterion of Array.isArray(item[key]) ? item[key] : []) {
      if (!criterion || typeof criterion !== 'object') continue;
      const description = line(criterion.description);
      const expected = line(criterion.expected);
      const id = line(criterion.criterion_id);
      const body = description || expected || '（没有描述）';
      const tail = expected && expected !== description ? `（期望：${expected}）` : '';
      push(`- ${label}${id ? ` ${id}` : ''}：${body}${tail}`);
    }
  }
  push();

  push('#### 考点');
  push();
  const ids = Array.isArray(item.coverage) ? unique(item.coverage.map(line).filter(Boolean)) : [];
  if (!ids.length) push('- （未标注覆盖点）');
  for (const id of ids) {
    const point = pointById.get(id);
    if (!point) {
      push(`- ${id}（不在 coverage_points 里）`);
      continue;
    }
    const detail = [line(point.trigger), line(point.expected)].filter(Boolean).join(' → ');
    push(`- ${id}${detail ? ` ${detail}` : ''}`);
  }
  const patterns = unique(
    turns
      .flatMap((turn) => (turn && Array.isArray(turn.language_patterns) ? turn.language_patterns : []))
      .map(line)
      .filter(Boolean),
  );
  if (patterns.length) push(`- 口语特征：${patterns.join('、')}`);
  const tags = Array.isArray(item.tags) ? item.tags.map(line).filter(Boolean) : [];
  if (tags.length) push(`- 标签：${tags.join('、')}`);
  push();
}

// ---------- 五、自检 ----------

push('## 自检');
push();

push('### 配额');
push();
if (!cases.length) {
  push('没有用例。');
} else {
  const scenes = unique(cases.map(sceneOf));
  const rows = scenes.map((scene) => {
    const inScene = cases.filter((item) => sceneOf(item) === scene);
    const count = inScene.length;
    const cells = QUOTA.map(({ category, min }) => {
      const value = inScene.filter((item) => item.category === category).length;
      return `${value} ${value >= min ? '✓' : '✗'}`;
    });
    const ok = count >= 8 && count <= 12 && QUOTA.every(({ category, min }) => inScene.filter((item) => item.category === category).length >= min);
    return [scene, `${count} ${count >= 8 && count <= 12 ? '✓' : '✗'}`, ...cells, ok ? '达标' : '未达标'];
  });
  table(['场景', '条数（8–12）', ...QUOTA.map((quota) => quota.label), '结论'], rows);
  push();
  const crossScene = cases.filter((item) => item.category === 'cross_scene');
  const multiTurn = cases.filter((item) => turnsOf(item).length >= 2);
  push(
    `- 跨场景用例：${crossScene.length} 条（至少 1 条${crossScene.length >= 1 ? ' ✓' : ' ✗'}）${crossScene.length ? `：${crossScene.map(caseIdOf).join('、')}` : ''}`,
  );
  push(`- 同会话多轮用例：${multiTurn.length} 条（至少 2 条${multiTurn.length >= 2 ? ' ✓' : ' ✗'}）`);
  push('- 正常 / 边界 / 转人工 / 红线只按 `category` 计数；每条红线是否都有用例、历史缺陷是否各 ≥2 条，脚本判断不了，需要人工核对。');
}
push();

push('### 覆盖情况');
push();
if (!pointById.size) {
  push('评测集没有带 `coverage_points`，无法统计覆盖情况。');
} else {
  push(`- 覆盖点 ${pointById.size} 个，已覆盖 ${pointById.size - uncoveredIds.length} 个，未覆盖 ${uncoveredIds.length} 个。`);
  if (uncoveredIds.length) {
    const text = uncoveredIds
      .map((id) => {
        const trigger = line(pointById.get(id).trigger);
        return trigger ? `${id}（${trigger}）` : id;
      })
      .join('、');
    push(`- 未覆盖：${text}。`);
  }
  const withoutCoverage = cases.filter((item) => !(Array.isArray(item.coverage) && item.coverage.length));
  if (withoutCoverage.length) push(`- 没有标 coverage 的用例：${withoutCoverage.map(caseIdOf).join('、')}。`);
  if (unknownRefs.length) push(`- 引用了未知覆盖点的用例：${unknownRefs.map((ref) => `${ref.caseId}（${ref.id}）`).join('、')}。`);
}
push();

push('### 口语特征（整套统计）');
push();
const patternCounts = new Map(PATTERNS.map((pattern) => [pattern, 0]));
let annotatedTurns = 0;
for (const item of cases) {
  for (const turn of turnsOf(item)) {
    const list = turn && Array.isArray(turn.language_patterns) ? turn.language_patterns : [];
    if (list.length) annotatedTurns += 1;
    for (const raw of list) {
      const pattern = line(raw);
      if (!pattern) continue;
      patternCounts.set(pattern, (patternCounts.get(pattern) || 0) + 1);
    }
  }
}
if (!annotatedTurns) {
  push('评测集没有标 `language_patterns`，口语特征统计略过。');
} else {
  table(
    ['特征', '次数', '至少 3 次'],
    [...patternCounts].map(([pattern, count]) => [pattern, count, count >= 3 ? '✓' : '✗']),
  );
  push();
  const met = [...patternCounts.values()].filter((count) => count >= 3).length;
  push(`达标 ${met} / ${patternCounts.size} 种。`);
}
push();

push('### 模板化检查');
push();
if (!sources.length) {
  push('评测集没有 `sources`，模板化检查已跳过。');
} else if (!readableSources.length) {
  push('读不到 `sources[].location` 指向的处理流程原文，模板化检查已跳过。');
} else {
  push(
    `读了 ${readableSources.length} 个来源的处理流程原文：${readableSources.map((source) => source.name).join('、')}。` +
      (unreadableSources.length ? `跳过 ${unreadableSources.length} 个读不到的来源：${unreadableSources.map((source) => source.name).join('、')}。` : ''),
  );
  push();
  push(
    `检查了 ${checkedInputs} 条用户原话：和流程原文的 4 字重合率超过 ${Math.round(TEMPLATE_THRESHOLD * 100)}% 的有 ${flagged.length} 条。`,
  );
  push();
  if (!flagged.length) {
    push('没有发现照抄流程的用户原话。');
  } else {
    table(
      ['用例', '轮次', '用户原话', '重合率', '来源'],
      flagged.map((entry) => [entry.caseId, entry.turnId, entry.input, `${Math.round(entry.rate * 100)}%`, entry.sourceName]),
    );
  }
}
push();

// ---------- 写文件 ----------

const outFile = path.resolve(arg('out', path.join(datasetDir, `${datasetId.replace(/[\\/:*?"<>|]/g, '-')}.md`)));
fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      doc: outFile,
      cases: cases.length,
      coverage_points: pointById.size,
      uncovered: uncoveredIds.length,
      template_check: readableSources.length ? 'done' : 'skipped',
      flagged: flagged.length,
    },
    null,
    2,
  ),
);
