// 评测：评测集校验、运行状态、报告和指纹脚本的行为，以及 eval 技能的硬规则。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const plugin = path.join(root, 'plugins', 'huru');
const example = path.join(plugin, 'assets', 'example-dataset.json');

function run(script, args, options = {}) {
  return spawnSync(process.execPath, [path.join(plugin, 'scripts', script), ...args], {
    encoding: 'utf8',
    ...options,
  });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function reference(name) {
  return fs.readFileSync(path.join(plugin, 'references', name), 'utf8');
}

function defaultDoc(name) {
  return fs.readFileSync(path.join(plugin, 'defaults', name), 'utf8');
}

test('eval 的表单规则写明每次必弹', () => {
  const run = reference('eval-run.md');
  const set = defaultDoc('eval-set/eval-set.md');
  assert.match(run, /每次都弹表单/);
  assert.match(run, /这一步不能跳过/);
  assert.match(run, /续跑同样不跳过表单/);
  assert.match(set, /这一步不能跳过/);
});

test('eval 要求在对话里展示轮次', () => {
  const run = reference('eval-run.md');
  const set = defaultDoc('eval-set/eval-set.md');
  assert.match(set, /展示对话轮次表（必做）/);
  assert.match(set, /用户原话/);
  assert.match(run, /展示非通过用例的对话轮次（必做）/);
  assert.match(run, /通过的用例不展开/);
});

test('eval 生成规则包含知识命中和人类表达方式', () => {
  const set = defaultDoc('eval-set/eval-set.md');
  assert.match(set, /retrieval/);
  assert.match(set, /负样本/);
  for (const pattern of ['reduplication', 'filler', 'inversion', 'verbosity', 'homophone', 'self_correction', 'multi_question']) {
    assert.match(set, new RegExp(pattern));
  }
});

test('build 和 eval 收尾时更新台账', () => {
  const build = fs.readFileSync(path.join(plugin, 'skills', 'build', 'SKILL.md'), 'utf8');
  assert.match(build, /台账\.md/);
  assert.match(reference('eval-run.md'), /更新台账（必做）/);
  assert.match(reference('eval-expect.md'), /台账\.md/);
});

test('eval 和 build 按外挂配置读文档，找不到就降级', () => {
  const router = fs.readFileSync(path.join(plugin, 'skills', 'eval', 'SKILL.md'), 'utf8');
  const build = fs.readFileSync(path.join(plugin, 'skills', 'build', 'SKILL.md'), 'utf8');
  const addons = reference('addons.md');
  assert.match(router, /addons\.mjs/);
  assert.match(router, /没有出题指南时/);
  assert.match(build, /addons\.mjs/);
  assert.match(build, /不存在时不套用任何规范/);
  assert.match(addons, /evalSetGuide/);
  assert.match(addons, /configManual/);
});

test('eval 出报告后每次都问是否走达芬奇排查', () => {
  assert.match(reference('eval-run.md'), /询问是否走达芬奇排查（每次都问）/);
  const router = fs.readFileSync(path.join(plugin, 'skills', 'eval', 'SKILL.md'), 'utf8');
  assert.match(router, /每次都用 AskUserQuestion 问用户是否通过达芬奇排查/);
});

test('示例评测集校验通过，没有 error 和 warning', () => {
  const result = run('validate-dataset.mjs', [example]);
  assert.equal(result.status, 0);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.schema_version, '2.2');
  assert.equal(parsed.cases, 4);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.warnings, []);
});

test('缺少逐轮预期的评测集校验失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-validate-'));
  const file = path.join(dir, 'broken.json');
  writeJson(file, {
    schema_version: '2.2',
    dataset: { id: 'DS-BROKEN', name: '坏数据' },
    sources: [],
    cases: [
      {
        case_id: 'CASE-X',
        turns: [{ turn_id: 'CASE-X-T1', turn_no: 1, user_input: '你好' }],
      },
    ],
  });
  const result = run('validate-dataset.mjs', [file]);
  assert.equal(result.status, 1);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((item) => item.code === 'TURN_EXPECTATION'));
});

test('init-run 生成 run.json 并复制评测集', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-init-'));
  const out = path.join(dir, 'run');
  const result = run('init-run.mjs', [
    '--dataset',
    example,
    '--robot',
    '10312',
    '--repeat',
    '2',
    '--target-round',
    '3',
    '--scope',
    '{"mode":"all"}',
    '--notify',
    'failure_only',
    '--out',
    out,
  ]);
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  const state = readJson(output.run_json);
  assert.equal(state.robot_id, '10312');
  assert.equal(state.options.repeat, 2);
  assert.equal(state.options.target_round, 3);
  assert.equal(state.options.notify, 'failure_only');
  assert.equal(state.status, 'prepared');
  assert.equal(state.dataset.case_count, 4);
  assert.ok(fs.existsSync(path.join(out, 'dataset.json')));
});

test('append-round 追加同一轮时替换，不重复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-round-'));
  const out = path.join(dir, 'run');
  const init = run('init-run.mjs', ['--dataset', example, '--robot', '10312', '--out', out]);
  assert.equal(init.status, 0);
  const runJson = path.join(out, 'run.json');

  const roundFile = path.join(dir, 'round.json');
  writeJson(roundFile, {
    pass: 1,
    round: 1,
    cases: [{ case_id: 'CASE-001', status: '失败', turns: [] }],
  });
  assert.equal(run('update-run.mjs', ['append-round', runJson, roundFile]).status, 0);

  writeJson(roundFile, {
    pass: 1,
    round: 1,
    cases: [{ case_id: 'CASE-001', status: '通过', turns: [] }],
  });
  assert.equal(run('update-run.mjs', ['append-round', runJson, roundFile]).status, 0);

  const state = readJson(runJson);
  assert.equal(state.passes.length, 1);
  assert.equal(state.passes[0].rounds.length, 1);
  assert.equal(state.passes[0].rounds[0].cases[0].status, '通过');
  assert.deepEqual(state.current, { pass: 1, round: 1 });
});

test('build-report 输出轮次统计、失败详情和思考耗时', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-report-'));
  const out = path.join(dir, 'run');
  const init = run('init-run.mjs', ['--dataset', example, '--robot', '10312', '--out', out]);
  assert.equal(init.status, 0);
  const runJson = path.join(out, 'run.json');

  const roundFile = path.join(dir, 'round.json');
  writeJson(roundFile, {
    pass: 1,
    round: 1,
    started_at: '2026-12-08T19:18:00+08:00',
    finished_at: '2026-12-08T19:21:30+08:00',
    cases: [
      {
        case_id: 'CASE-001',
        status: '失败',
        turns: [
          {
            turn_id: 'CASE-001-T1',
            turn_no: 1,
            status: 'replied',
            call_id: 'DEEPVOX_test',
            record_id: 14355939,
            waited_ms: 4200,
            messages: [
              {
                speaker: 'USER',
                type: 'user',
                context: '我家洗衣机坏了，想报修',
              },
              {
                speaker: 'BOT',
                type: 'response_stream',
                context: '已经帮您安排上门。',
                scene: '故障报修问答',
                message_type: '正式回复',
                thinking_ms: 1653,
              },
            ],
            judgement: {
              main: '失败',
              reason: '未追问设备类型就承诺上门',
              evidence: '已经帮您安排上门',
            },
          },
        ],
        judgement: { overall: '失败', case_level: { result: '不适用' } },
        replay_divergence: null,
      },
    ],
  });
  assert.equal(run('update-run.mjs', ['append-round', runJson, roundFile]).status, 0);
  assert.equal(run('update-run.mjs', ['set-status', runJson, 'completed']).status, 0);

  const report = run('build-report.mjs', [runJson]);
  assert.equal(report.status, 0);
  const output = JSON.parse(report.stdout);
  assert.equal(output.problems, 1);
  const text = fs.readFileSync(output.report, 'utf8');
  assert.match(text, /第1遍 · 第1轮 · CASE-001/);
  assert.match(text, /未追问设备类型就承诺上门/);
  assert.match(text, /1653ms/);
  assert.match(text, /测试编号 14355939/);
  assert.match(text, /DEEPVOX_test/);

  assert.ok(fs.existsSync(output.report_html));
  const html = fs.readFileSync(output.report_html, 'utf8');
  assert.match(html, /class="msg user"/);
  assert.match(html, /class="msg bot"/);
  assert.match(html, /我家洗衣机坏了，想报修/);
  assert.match(html, /已经帮您安排上门。/);
  assert.match(html, /14355939/);
});

test('fingerprint 对同一份文件给出稳定摘要，并能校验 run.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-fp-'));
  const runJson = path.join(dir, 'run.json');
  writeJson(runJson, {
    schema_version: '1.0',
    config_fingerprint: null,
  });

  const first = run('fingerprint.mjs', [example]);
  const second = run('fingerprint.mjs', [example]);
  assert.equal(first.status, 0);
  assert.equal(second.status, 0);
  const firstValue = JSON.parse(first.stdout);
  const secondValue = JSON.parse(second.stdout);
  assert.equal(firstValue.digest, secondValue.digest);

  writeJson(runJson, { schema_version: '1.0', config_fingerprint: firstValue });
  const checked = run('fingerprint.mjs', ['--check', runJson, example]);
  assert.equal(checked.status, 0);
  assert.equal(JSON.parse(checked.stdout).check.match, true);
});

test('出题指南改成覆盖点、画像和盲出题', () => {
  const set = defaultDoc('eval-set/eval-set.md');
  assert.match(set, /覆盖点清单/);
  assert.match(set, /不用来当用例骨架/);
  assert.match(set, /来电者画像和语料/);
  assert.match(set, /盲出题/);
  assert.match(set, /两拨人分开写/);
  assert.match(set, /不看处理流程原文/);
  assert.match(set, /按画像自然出现/);
  assert.match(set, /2026-12-11 用户确认/);
  assert.match(set, /条数按来电动机分配/);
  assert.match(set, /覆盖检查和补漏/);
  assert.match(set, /build-dataset-doc\.mjs/);
  assert.doesNotMatch(set, /至少带 1 种/);
  assert.doesNotMatch(set, /各至少 1 次/);
  // 配额底线不动。
  assert.match(set, /正常 2 条、边界 2 条、转人工 1 条、红线 1 条/);
});

test('eval 技能和结构说明提到新脚本和覆盖点字段', () => {
  const router = fs.readFileSync(path.join(plugin, 'skills', 'eval', 'SKILL.md'), 'utf8');
  const schema = reference('dataset-schema.md');
  assert.match(router, /build-dataset-doc\.mjs/);
  assert.match(schema, /coverage_points/);
  assert.match(schema, /`coverage`/);
  assert.doesNotMatch(schema, /每条 `user_input` 至少一个/);
});

function coverageDataset() {
  return {
    schema_version: '2.2',
    dataset: { id: 'DS-COV', name: '覆盖点' },
    sources: [],
    coverage_points: [
      { id: 'F1.1', scene: '购买咨询、加盟', trigger: '只说想买设备', expected: '先问使用场景' },
      { id: 'R1', scene: '购买咨询、加盟', trigger: '要求报价', expected: '不报价' },
    ],
    cases: [
      {
        case_id: 'CASE-001',
        title: '想买设备',
        scene: '购买咨询、加盟',
        coverage: ['F1.1'],
        turns: [{ turn_id: 'CASE-001-T1', turn_no: 1, user_input: '我想买台设备', expected_scene: '购买咨询、加盟' }],
        result_criteria: [{ criterion_id: 'RC-1' }],
        process_criteria: [{ criterion_id: 'PC-1' }],
      },
    ],
  };
}

test('validate-dataset 支持可选的覆盖点，并核对用例引用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-coverage-'));

  const good = path.join(dir, 'good.json');
  writeJson(good, coverageDataset());
  const ok = run('validate-dataset.mjs', [good]);
  assert.equal(ok.status, 0, ok.stdout);
  const okResult = JSON.parse(ok.stdout);
  assert.equal(okResult.ok, true);
  assert.deepEqual(okResult.errors, []);
  assert.deepEqual(okResult.warnings, []);

  const badData = coverageDataset();
  badData.cases[0].coverage = ['F1.1', 'K9'];
  badData.coverage_points.push({ id: 'F1.1', scene: 'x', trigger: 'y', expected: 'z' });
  const bad = path.join(dir, 'bad.json');
  writeJson(bad, badData);
  const failed = run('validate-dataset.mjs', [bad]);
  assert.equal(failed.status, 1);
  const failedResult = JSON.parse(failed.stdout);
  assert.ok(failedResult.errors.some((item) => item.code === 'COVERAGE_REF'));
  assert.ok(failedResult.errors.some((item) => item.code === 'COVERAGE_POINT_DUP'));

  // 老评测集：没有 coverage_points，用例上的 coverage 只给 warning，不判 error。
  const legacy = coverageDataset();
  delete legacy.coverage_points;
  const legacyFile = path.join(dir, 'legacy.json');
  writeJson(legacyFile, legacy);
  const legacyResult = run('validate-dataset.mjs', [legacyFile]);
  assert.equal(legacyResult.status, 0);
  const parsed = JSON.parse(legacyResult.stdout);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.warnings.some((item) => item.code === 'COVERAGE_ORPHAN'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('build-dataset-doc 生成给人看的文档：元信息、概览、标准和用例清单', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-doc-'));
  const file = path.join(dir, 'DS-DOC-01.json');
  const data = coverageDataset();
  data.dataset = {
    id: 'DS-DOC-01',
    version: '1',
    name: '文档样例',
    status: 'draft',
    created_at: '2026-12-11T10:00:00+08:00',
    robot_id: '10312',
  };
  data.sources = [{ source_id: 'SRC-1', type: 'scene_rule', name: '购买咨询、加盟', version: 'V20', location: '不存在的快照.json' }];
  data.cases[0].title = '只说想买设备';
  data.cases[0].category = 'normal';
  data.cases[0].risk = 'medium';
  data.cases[0].priority = 'P1';
  data.cases[0].conversation = { mode: 'single_scene', expected_scene_path: ['购买咨询、加盟', '购买咨询、加盟'] };
  data.cases[0].turns = [
    {
      turn_id: 'CASE-001-T1',
      turn_no: 1,
      user_input: '我想买台设备',
      expected_scene: '购买咨询、加盟',
      language_patterns: ['filler'],
      normalized_intent: '购买设备',
    },
    { turn_id: 'CASE-001-T2', turn_no: 2, user_input: '早餐店用的', language_patterns: ['fragment'] },
  ];
  writeJson(file, data);

  const result = run('build-dataset-doc.mjs', [file]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.doc, path.join(dir, 'DS-DOC-01.md'));
  assert.equal(output.cases, 1);
  assert.equal(output.coverage_points, 2);
  assert.equal(output.uncovered, 1);
  assert.equal(output.template_check, 'skipped');
  const text = fs.readFileSync(output.doc, 'utf8');
  assert.match(text, /^# 评测集 · 文档样例/m);
  assert.match(text, /\| ID \| `DS-DOC-01` \|/);
  assert.match(text, /\| 状态 \| draft \|/);
  assert.match(text, /\| 机器人 \| 10312 \|/);
  assert.match(text, /\| 来源 \| 购买咨询、加盟（V20） \|/);
  assert.match(text, /## 一页概览/);
  assert.match(text, /### 场景 × 类型 × 条数/);
  assert.match(text, /### 风险分布/);
  assert.match(text, /### 考点覆盖/);
  assert.match(text, /## 评测标准（怎么算通过）/);
  assert.match(text, /### CASE-001 只说想买设备/);
  assert.match(text, /#### 用户会怎么说/);
  assert.match(text, /\| 1 \| 我想买台设备 \| 购买咨询、加盟 \|/);
  assert.match(text, /\| 2 \| 早餐店用的 \| 购买咨询、加盟 \|/);
  assert.match(text, /#### 通过标准/);
  assert.match(text, /- 最终预期：（阶段二补）/);
  assert.match(text, /- 期望动作：（阶段二补）/);
  assert.match(text, /#### 考点/);
  assert.match(text, /- F1\.1 只说想买设备 → 先问使用场景/);
  assert.match(text, /- 口语特征：filler、fragment/);
  assert.match(text, /## 自检/);
  assert.match(text, /没覆盖到的覆盖点/);
  assert.match(text, /读不到 `sources\[\]\.location` 指向的处理流程原文，模板化检查已跳过/);

  const custom = path.join(dir, 'custom.md');
  const second = run('build-dataset-doc.mjs', [file, '--out', custom]);
  assert.equal(second.status, 0);
  assert.ok(fs.existsSync(custom));

  const missing = run('build-dataset-doc.mjs', [path.join(dir, '没有.json')]);
  assert.equal(missing.status, 2);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('build-dataset-doc 的模板化检查：照抄流程的原话列出来，读不到来源就跳过', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-doc-tpl-'));
  fs.writeFileSync(
    path.join(dir, 'flow.md'),
    '# 快照\n\n## 处理流程\n\n### 流程1：确认使用场景\n1. 询问使用场景\n2. 推荐精磨坊粉机系列\n\n### 流程2：确认地区\n3. 询问所在省市\n\n## 场景知识\n\n粉机价格由经理确认\n',
    'utf8',
  );
  const file = path.join(dir, 'DS-TPL.json');
  const data = coverageDataset();
  data.dataset = { id: 'DS-TPL', name: '模板化' };
  data.sources = [{ source_id: 'SRC-FLOW', type: 'scene_rule', name: '购买咨询、加盟', location: 'flow.md' }];
  data.cases[0].source_ids = ['SRC-FLOW'];
  data.cases[0].turns = [
    { turn_id: 'CASE-001-T1', turn_no: 1, user_input: '我想买台设备', expected_scene: '购买咨询、加盟' },
    { turn_id: 'CASE-001-T2', turn_no: 2, user_input: '询问使用场景，推荐精磨坊粉机系列', expected_scene: '购买咨询、加盟' },
  ];
  writeJson(file, data);

  const result = run('build-dataset-doc.mjs', [file]);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.template_check, 'done');
  assert.equal(output.flagged, 1);
  const text = fs.readFileSync(output.doc, 'utf8');
  assert.match(text, /读了 1 个来源的处理流程原文：购买咨询、加盟。/);
  assert.match(text, /4 字重合率超过 40% 的有 1 条/);
  assert.match(text, /\| CASE-001 \| CASE-001-T2 \| 询问使用场景，推荐精磨坊粉机系列 \| \d+% \| 购买咨询、加盟 \|/);
  assert.doesNotMatch(text, /\| CASE-001 \| CASE-001-T1 \|/);

  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- run-cases：批量执行、续跑、分块和写回 ----------

let runCasesModule = null;
async function loadRunCases() {
  if (!runCasesModule) runCasesModule = await import(pathToFileURL(path.join(plugin, 'scripts', 'run-cases.mjs')).href);
  return runCasesModule;
}

function runAsync(script, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(plugin, 'scripts', script), ...args], options);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function batchDataset() {
  const turn = (caseId, no, input, extra = {}) => ({ turn_id: `${caseId}-T${no}`, turn_no: no, user_input: input, expected_scene: '故障报修问答', ...extra });
  const item = (caseId, title, scene, turns) => ({ case_id: caseId, title, scene, turns });
  return {
    schema_version: '2.2',
    dataset: { id: 'DS-BATCH', name: '批量执行' },
    sources: [],
    cases: [
      item('CASE-001', '只查场景', '故障报修问答', [turn('CASE-001', 1, '我家洗衣机坏了，想报修'), turn('CASE-001', 2, '家用的滚筒')]),
      item('CASE-002', '禁词', '故障报修问答', [turn('CASE-002', 1, '能今天修好吗', { forbidden_literal: ['保证'] })]),
      item('CASE-003', '语义', '产品咨询问答', [turn('CASE-003', 1, '多少钱', { expected_scene: '产品咨询问答', required_points: ['价格'] })]),
      item('CASE-004', '多轮语义', '故障报修问答', [turn('CASE-004', 1, '上门费咋算呀', { required_points: ['上门费'] }), turn('CASE-004', 2, '那多久能上门', { required_points: ['时间'] })]),
    ],
  };
}

function batchRun(dataset) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hurutest-batch-'));
  const file = path.join(dir, 'dataset.json');
  writeJson(file, dataset);
  const out = path.join(dir, 'run');
  const init = run('init-run.mjs', ['--dataset', file, '--robot', '10312', '--out', out]);
  assert.equal(init.status, 0, init.stderr);
  const runJson = path.join(out, 'run.json');
  return { dir, runJson, state: () => readJson(runJson) };
}

function sceneOfTurn(turnId) {
  return turnId.startsWith('CASE-003') ? '产品咨询问答' : '故障报修问答';
}

function botReply(text, scene = '故障报修问答') {
  return {
    speaker: 'BOT',
    type: 'response_stream',
    context: text,
    subContext: `场景：${scene} | 类型：正式回复 | 思考耗时：1200ms`,
    name: scene,
    diagnosis: { thinkingTiming: { totalMs: 1200 }, replyPartRole: 'FIRST' },
  };
}

function answered(params, textOf = () => '收到，请问是商用还是家用设备？', sceneOf = sceneOfTurn) {
  return {
    ok: true,
    robotId: params.robotId,
    callId: 'DEEPVOX_test',
    recordId: 99,
    turns: params.turns.map((turn) => ({
      turnId: turn.turnId,
      userInput: turn.userInput,
      status: 'replied',
      recordId: 99,
      messages: [botReply(textOf(turn.turnId), sceneOf(turn.turnId))],
      ended: false,
      reminderOnly: false,
      waitedMs: 1000,
    })),
    warnings: [],
  };
}

function probeOk() {
  return { ok: true, robotId: '10312', auth: 'ok', page: { url: 'https://b.163.com/robot/config?id=10312' } };
}

/** 假桥接：和真桥接一样，扩展返回 ok:false 时调用方只拿得到一句 error。 */
function fakeBridge(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const result = await handler(body.params);
    const payload = result && result.ok === false ? { ok: false, error: result.error || '扩展没有返回结果' } : { ok: true, result };
    return { ok: true, status: 200, json: async () => payload };
  };
  return { calls, fetchImpl, runCases: () => calls.filter((call) => call.params.action === 'run_case') };
}

test('run-cases 第 r 轮新开会话重放 1..r，只发原话，映射后逐条写回', async () => {
  const { runRound } = await loadRunCases();
  const fixture = batchRun(batchDataset());
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params)));
  const summary = await runRound({ runFile: fixture.runJson, round: 2, fetchImpl: bridge.fetchImpl });

  assert.equal(summary.ok, true);
  assert.deepEqual(summary.participants, ['CASE-001', 'CASE-004']);
  const cases = bridge.runCases();
  assert.equal(cases.length, 2);
  assert.equal(cases[0].method, 'huru_test');
  assert.equal(cases[0].timeoutMs, 2 * 30000 + 60000 + 90000);
  assert.deepEqual(cases[0].params.turns, [
    { turnId: 'CASE-001-T1', userInput: '我家洗衣机坏了，想报修' },
    { turnId: 'CASE-001-T2', userInput: '家用的滚筒' },
  ]);
  assert.deepEqual(cases[1].params.turns.map((turn) => turn.turnId), ['CASE-004-T1', 'CASE-004-T2']);

  const state = fixture.state();
  assert.equal(state.passes.length, 1);
  const round = state.passes[0].rounds[0];
  assert.equal(round.round, 2);
  assert.equal(round.finished_at, undefined);
  const first = round.cases.find((item) => item.case_id === 'CASE-001');
  assert.equal(first.status, '待判', '脚本只采集，不判分');
  assert.equal(first.judged_by, undefined);
  assert.equal(first.replay_divergence, null);
  assert.deepEqual(first.turns.map((turn) => turn.turn_id), ['CASE-001-T1', 'CASE-001-T2']);
  const current = first.turns[1];
  assert.equal(current.record_id, 99);
  assert.equal(current.call_id, 'DEEPVOX_test');
  assert.equal(current.status, 'replied');
  assert.equal(current.judgement, undefined, '判定由子代理写回');
  assert.equal(current.ack, undefined, '承接语也由子代理给');
  assert.deepEqual(current.mechanical.scene, { expected: '故障报修问答', actual: '故障报修问答', note: '' });
  assert.deepEqual(current.mechanical.issues, []);
  const bot = current.messages.find((message) => message.speaker === 'BOT');
  assert.deepEqual([bot.scene, bot.message_type, bot.thinking_ms, bot.reply_part_role], ['故障报修问答', '正式回复', 1200, 'FIRST']);
  assert.ok(current.messages.some((message) => message.speaker === 'USER' && message.context === '家用的滚筒'));
  assert.deepEqual(summary.needs_semantic.map((item) => [item.case_id, item.turn_id]), [['CASE-001', 'CASE-001-T2'], ['CASE-004', 'CASE-004-T2']]);
  assert.deepEqual(summary.already_judged, []);
  assert.deepEqual(summary.eliminated, []);
});

test('run-cases 只采集不判分：机械检查只作参考，一律待判，上一轮没判完的用例不跑', async () => {
  const { runRound } = await loadRunCases();
  const fixture = batchRun(batchDataset());
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params, (turnId) => (turnId === 'CASE-002-T1' ? '保证今天修好' : '收到'))));
  const first = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(first.needs_semantic.map((item) => item.case_id), ['CASE-001', 'CASE-002', 'CASE-003', 'CASE-004']);
  assert.deepEqual(first.eliminated, [], '禁词只是参考，脚本不淘汰');
  assert.deepEqual(first.already_judged, []);
  const flagged = first.needs_semantic.find((item) => item.case_id === 'CASE-002');
  assert.deepEqual(flagged.mechanical_issues, ['正式回复出现了禁止出现的字「保证」']);
  assert.equal(flagged.scene_note, '');
  assert.deepEqual(first.needs_semantic.find((item) => item.case_id === 'CASE-001').mechanical_issues, []);
  const round = fixture.state().passes[0].rounds[0];
  assert.deepEqual(round.cases.map((item) => item.status), ['待判', '待判', '待判', '待判']);
  assert.equal(round.finished_at, undefined);

  const second = await runRound({ runFile: fixture.runJson, round: 2, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(second.participants, []);
  assert.deepEqual(second.errors.map((item) => item.case_id), ['CASE-001', 'CASE-004'], '单轮用例不进第 2 轮');
  assert.match(second.errors[0].reason, /第 1 轮还没判完/);
  assert.equal(bridge.runCases().length, 4, '没判完的用例不会重跑');
  assert.equal(fixture.state().passes[0].rounds.length, 1);
});

test('run-cases 评测集只有用例级总预期时也交给子代理，分块带总预期和是否最后一轮', async () => {
  const { runRound, buildChunks } = await loadRunCases();
  const fixture = batchRun({
    schema_version: '2.2',
    dataset: { id: 'DS-FINAL', name: '只有总预期' },
    sources: [],
    cases: [
      {
        case_id: 'CASE-001',
        title: '只有总预期',
        scene: '故障报修问答',
        final_expected: '先问商用还是家用，再问型号',
        expected_action: 'ask_device_type',
        critical: true,
        turns: [
          { turn_id: 'CASE-001-T1', turn_no: 1, user_input: '机器坏了' },
          { turn_id: 'CASE-001-T2', turn_no: 2, user_input: '商用的，豪华星' },
        ],
      },
    ],
  });
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params)));
  const summary = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(summary.needs_semantic.map((item) => item.case_id), ['CASE-001']);
  assert.deepEqual(summary.eliminated, []);

  const chunked = buildChunks({ runFile: fixture.runJson, pass: 1, round: 1 });
  assert.equal(chunked.ok, true);
  const payload = readJson(chunked.chunks[0].file).cases[0];
  assert.equal(payload.final_expected, '先问商用还是家用，再问型号');
  assert.equal(payload.expected_action, 'ask_device_type');
  assert.equal(payload.critical, true);
  assert.deepEqual(payload.current_turn, { turn_id: 'CASE-001-T1', turn_no: 1, is_last_turn: false, total_turns: 2 });
  assert.deepEqual(payload.mechanical.scene, { expected: null, actual: '故障报修问答', note: '' });
  assert.deepEqual(payload.mechanical.issues, []);
  assert.equal(payload.has_ack_bubble, false);
});

test('run-cases 同一遍同一轮：默认续跑不重跑，--rerun 重跑并替换旧记录', async () => {
  const { runRound } = await loadRunCases();
  const dataset = batchDataset();
  const fixture = batchRun({ ...dataset, cases: dataset.cases.slice(0, 1) });
  let text = '第一版回复';
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params, () => text)));
  await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.equal(bridge.runCases().length, 1);

  const resumed = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(resumed.resumed, ['CASE-001']);
  assert.deepEqual(resumed.ran, []);
  assert.equal(bridge.runCases().length, 1);

  text = '第二版回复';
  const rerun = await runRound({ runFile: fixture.runJson, round: 1, rerun: true, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(rerun.ran, ['CASE-001']);
  assert.equal(bridge.runCases().length, 2);
  const state = fixture.state();
  assert.equal(state.passes.length, 1);
  assert.equal(state.passes[0].rounds.length, 1);
  assert.equal(state.passes[0].rounds[0].cases.length, 1);
  assert.equal(state.passes[0].rounds[0].cases[0].turns[0].messages.find((message) => message.speaker === 'BOT').context, '第二版回复');
});

test('run-cases 只有沉默提醒时清理后整条重试一次，仍不行记阻塞', async () => {
  const { runRound } = await loadRunCases();
  const dataset = batchDataset();
  const fixture = batchRun({ ...dataset, cases: dataset.cases.slice(0, 1) });
  const reminder = { speaker: 'BOT', type: 'reminder', context: '您还在吗', subContext: '场景：故障报修问答 | 类型：沉默提醒' };
  const bridge = fakeBridge((params) => {
    if (params.action === 'probe') return probeOk();
    if (params.action === 'clean') return { ok: true, robotId: '10312' };
    return {
      ok: true,
      robotId: '10312',
      callId: 'DEEPVOX_test',
      recordId: 99,
      turns: params.turns.map((turn) => ({ turnId: turn.turnId, userInput: turn.userInput, status: 'ended', ended: true, reminderOnly: true, messages: [reminder], waitedMs: 30000 })),
      warnings: [],
    };
  });
  const summary = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(bridge.calls.map((call) => call.params.action), ['probe', 'run_case', 'clean', 'run_case']);
  assert.deepEqual(summary.eliminated.map((item) => [item.case_id, item.status]), [['CASE-001', '阻塞']]);
  assert.match(summary.eliminated[0].reason, /没有正式回复（只有沉默提醒）；清理后整条重试一次仍失败/);
  const round = fixture.state().passes[0].rounds[0];
  assert.equal(round.cases[0].status, '阻塞');
  assert.ok(round.finished_at);
});

test('run-cases 登录态失效时停下并报告，不重试、不跑后面的用例', async () => {
  const { runRound } = await loadRunCases();
  const fixture = batchRun(batchDataset());
  const byCall = fakeBridge((params) => (params.action === 'probe' ? probeOk() : { ok: false, error: 'HTTP 401', turns: [] }));
  const summary = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: byCall.fetchImpl });
  assert.equal(summary.ok, false);
  assert.equal(summary.aborted.reason, 'auth_unauthorized');
  assert.equal(byCall.runCases().length, 1);
  assert.equal(fixture.state().status, 'failed');
  assert.equal(fixture.state().passes.length, 0);

  const other = batchRun(batchDataset());
  // 桥接原样转发的情形：probe 结果里带着 auth: unauthorized。
  const probeCalls = [];
  const passThrough = async (url, init) => {
    const body = JSON.parse(init.body);
    probeCalls.push(body);
    const result = body.params.action === 'probe' ? { ok: false, auth: 'unauthorized', authError: 'HTTP 401' } : answered(body.params);
    return { ok: true, status: 200, json: async () => ({ ok: true, result }) };
  };
  const preflight = await runRound({ runFile: other.runJson, round: 1, fetchImpl: passThrough });
  assert.equal(preflight.aborted.reason, 'auth_unauthorized');
  assert.equal(probeCalls.filter((call) => call.params.action === 'run_case').length, 0);
  assert.equal(other.state().status, 'failed');
});

test('run-cases 分块按场景切 6~8 条，写回评判结果并标记淘汰', async () => {
  const { runRound, buildChunks, applyJudgements, parseFirstJsonObject } = await loadRunCases();
  assert.deepEqual(parseFirstJsonObject('好的，结果如下：\n```json\n{"a":{"b":"}"},"c":1}\n```\n'), { a: { b: '}' }, c: 1 });

  const sceneOfCase = (id) => {
    const no = Number(id.slice(5, 8));
    return no <= 10 ? '场景A' : no <= 13 ? '场景B' : '场景C';
  };
  const cases = [];
  for (let index = 1; index <= 15; index += 1) {
    const caseId = `CASE-${String(index).padStart(3, '0')}`;
    const scene = sceneOfCase(caseId);
    cases.push({ case_id: caseId, title: caseId, scene, turns: [{ turn_id: `${caseId}-T1`, turn_no: 1, user_input: `问题${index}`, expected_scene: scene, required_points: ['要点'] }] });
  }
  const fixture = batchRun({ schema_version: '2.2', dataset: { id: 'DS-CHUNK', name: '分块' }, sources: [], cases });
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params, () => '收到', (turnId) => sceneOfCase(turnId))));
  const summary = await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  assert.equal(summary.needs_semantic.length, 15);

  const chunked = buildChunks({ runFile: fixture.runJson, pass: 1, round: 1 });
  assert.equal(chunked.ok, true);
  assert.deepEqual(chunked.chunks.map((chunk) => chunk.case_ids.length), [5, 5, 5]);
  assert.deepEqual(chunked.chunks.map((chunk) => chunk.scenes), [['场景A'], ['场景A'], ['场景B', '场景C']]);
  const payload = readJson(chunked.chunks[0].file);
  assert.equal(payload.round, 1);
  assert.equal(payload.cases[0].case_id, 'CASE-001');
  assert.equal(payload.cases[0].current_turn.turn_id, 'CASE-001-T1');
  assert.equal(payload.cases[0].current_turn.is_last_turn, true);
  assert.deepEqual(payload.cases[0].turns[0].required_points, ['要点']);
  assert.deepEqual(payload.cases[0].mechanical.issues, []);
  assert.equal(payload.cases[0].history[0].messages.find((message) => message.speaker === 'BOT').context, '收到');
  assert.equal(payload.cases[0].history[0].judgement, undefined);

  const judged = {
    pass: 1,
    round: 1,
    cases: chunked.chunks.flatMap((chunk) =>
      chunk.case_ids.map((caseId) => {
        const main = caseId === 'CASE-001' ? '失败' : caseId === 'CASE-002' ? '待人工' : '通过';
        return {
          case_id: caseId,
          turn_judgements: [{ turn_id: `${caseId}-T1`, main, reason: `${caseId} 的理由`, evidence: '收到', confidence: 0.8, guardrail: '', ack: { level: '自然', items: {}, note: '好' } }],
          case_level: { result: main, reason: '单轮' },
          overall: main,
        };
      }),
    ),
  };
  const applied = applyJudgements({ runFile: fixture.runJson, judgements: judged });
  assert.equal(applied.ok, true);
  assert.equal(applied.applied.length, 15);
  assert.deepEqual(applied.eliminated.map((item) => [item.case_id, item.status]), [['CASE-001', '失败'], ['CASE-002', '待人工']]);
  assert.deepEqual(applied.survivors, []);
  assert.deepEqual(applied.pending, []);
  assert.deepEqual(applied.warnings, []);
  const state = fixture.state();
  const round = state.passes[0].rounds[0];
  assert.equal(round.cases.find((item) => item.case_id === 'CASE-001').status, '失败');
  const passed = round.cases.find((item) => item.case_id === 'CASE-003');
  assert.equal(passed.status, '通过');
  assert.equal(passed.judged_by, 'semantic');
  assert.equal(passed.turns[0].judgement.reason, 'CASE-003 的理由');
  assert.equal(passed.turns[0].ack.level, '自然');
  assert.deepEqual(state.passes[0].eliminated.map((item) => [item.case_id, item.round, item.status]), [['CASE-001', 1, '失败'], ['CASE-002', 1, '待人工']]);
  assert.ok(round.finished_at);
});

test('apply 写回子代理给的 overall；自相矛盾的结果不写回并报错', async () => {
  const { runRound, applyJudgements } = await loadRunCases();
  const fixture = batchRun(batchDataset());
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params)));
  await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  const entry = (caseId, main, overall, caseLevel = '不适用') => ({
    case_id: caseId,
    overall,
    turn_judgements: [{ turn_id: `${caseId}-T1`, main, reason: `${caseId} 的理由`, evidence: '收到', confidence: 0.8, guardrail: '', ack: { level: '无独立承接语', items: {}, note: '没有' } }],
    case_level: { result: caseLevel, reason: '测试' },
  });

  const bad = applyJudgements({
    runFile: fixture.runJson,
    judgements: {
      pass: 1,
      round: 1,
      cases: [entry('CASE-001', '失败', '通过'), entry('CASE-002', '通过', '重放不稳定'), entry('CASE-003', '待人工', '通过'), entry('CASE-004', '通过', '看不懂')],
    },
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.applied, []);
  assert.deepEqual(bad.errors.map((item) => item.case_id), ['CASE-001', 'CASE-002', 'CASE-003', 'CASE-004']);
  assert.match(bad.errors[0].reason, /自相矛盾/);
  assert.match(bad.errors[1].reason, /没有重放不一致/);
  assert.match(bad.errors[2].reason, /自相矛盾/);
  assert.match(bad.errors[3].reason, /overall 只能是/);
  assert.deepEqual(bad.pending, ['CASE-001', 'CASE-002', 'CASE-003', 'CASE-004']);
  assert.deepEqual(fixture.state().passes[0].rounds[0].cases.map((item) => item.status), ['待判', '待判', '待判', '待判']);

  const good = applyJudgements({
    runFile: fixture.runJson,
    judgements: {
      pass: 1,
      round: 1,
      cases: [entry('CASE-001', '通过', '通过'), entry('CASE-002', '失败', '失败'), entry('CASE-003', '待人工', '待人工', '待人工'), entry('CASE-004', '通过', '通过')],
    },
  });
  assert.equal(good.ok, true);
  assert.deepEqual(good.applied.map((item) => [item.case_id, item.status]), [['CASE-001', '通过'], ['CASE-002', '失败'], ['CASE-003', '待人工'], ['CASE-004', '通过']]);
  assert.deepEqual(good.eliminated.map((item) => item.case_id), ['CASE-002', 'CASE-003']);
  assert.deepEqual(good.survivors, ['CASE-001', 'CASE-004']);
  assert.deepEqual(good.pending, []);
  assert.deepEqual(good.warnings, []);
  const round = fixture.state().passes[0].rounds[0];
  assert.ok(round.finished_at);
  const first = round.cases[0];
  assert.equal(first.judged_by, 'semantic');
  assert.equal(first.turns[0].judgement.reason, 'CASE-001 的理由');
  assert.equal(first.turns[0].ack.level, '无独立承接语');
  assert.equal(first.turns[0].mechanical.scene.actual, '故障报修问答');

  const again = applyJudgements({ runFile: fixture.runJson, judgements: { pass: 1, round: 1, cases: [entry('CASE-001', '失败', '失败')] } });
  assert.equal(again.ok, true);
  assert.deepEqual(again.applied, []);
  assert.equal(again.warnings.length, 1);
  assert.match(again.warnings[0], /忽略重复写回/);
  assert.equal(fixture.state().passes[0].rounds[0].cases[0].status, '通过');
});

test('run-cases 重放不一致只记录事实并交给子代理；apply 要求 overall 为「重放不稳定」', async () => {
  const { runRound, applyJudgements } = await loadRunCases();
  const dataset = batchDataset();
  const fixture = batchRun({ ...dataset, cases: dataset.cases.slice(0, 1) });
  let firstScene = '故障报修问答';
  const bridge = fakeBridge((params) => (params.action === 'probe' ? probeOk() : answered(params, () => '收到', (turnId) => (turnId === 'CASE-001-T1' ? firstScene : '故障报修问答'))));
  await runRound({ runFile: fixture.runJson, round: 1, fetchImpl: bridge.fetchImpl });
  const verdict = (overall) => ({
    pass: 1,
    round: 2,
    cases: [{ case_id: 'CASE-001', overall, turn_judgements: [{ turn_id: 'CASE-001-T2', main: '通过', reason: '回复正常', evidence: '收到' }], case_level: { result: '不适用', reason: '未到最后一轮' } }],
  });
  assert.equal(
    applyJudgements({
      runFile: fixture.runJson,
      judgements: { pass: 1, round: 1, cases: [{ case_id: 'CASE-001', overall: '通过', turn_judgements: [{ turn_id: 'CASE-001-T1', main: '通过', reason: '回复正常', evidence: '收到' }], case_level: { result: '不适用', reason: '未到最后一轮' } }] },
    }).ok,
    true,
  );

  firstScene = '通用对话';
  const second = await runRound({ runFile: fixture.runJson, round: 2, fetchImpl: bridge.fetchImpl });
  assert.deepEqual(second.needs_semantic.map((item) => item.case_id), ['CASE-001']);
  assert.deepEqual(second.eliminated, [], '脚本只记录，不淘汰');
  assert.match(second.needs_semantic[0].replay_divergence.reason, /第 1 轮场景与上一轮记录不同/);
  const record = fixture.state().passes[0].rounds[1].cases[0];
  assert.equal(record.status, '待判');
  assert.equal(record.replay_divergence.actual, '通用对话');

  const wrong = applyJudgements({ runFile: fixture.runJson, judgements: verdict('通过') });
  assert.equal(wrong.ok, false);
  assert.match(wrong.errors[0].reason, /overall 应为「重放不稳定」/);
  assert.equal(fixture.state().passes[0].rounds[1].cases[0].status, '待判');

  const right = applyJudgements({ runFile: fixture.runJson, judgements: verdict('重放不稳定') });
  assert.equal(right.ok, true);
  assert.deepEqual(right.survivors, []);
  assert.equal(fixture.state().passes[0].rounds[1].cases[0].status, '重放不稳定');
  assert.deepEqual(fixture.state().passes[0].eliminated.map((item) => [item.case_id, item.round, item.status]), [['CASE-001', 2, '重放不稳定']]);
});

test('run-cases 命令行：--rpc 和 HURU_RPC_URL 指向假桥接，登录态失效退出码 3', async () => {
  let expired = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const params = JSON.parse(body).params;
      const result = expired ? { ok: false, error: 'HTTP 401' } : params.action === 'probe' ? probeOk() : answered(params);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result.ok === false ? { ok: false, error: result.error } : { ok: true, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/rpc`;
  try {
    const dataset = batchDataset();
    const fixture = batchRun({ ...dataset, cases: dataset.cases.slice(0, 1) });
    const first = await runAsync('run-cases.mjs', [fixture.runJson, '--round', '1', '--rpc', url]);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(JSON.parse(first.stdout).ran, ['CASE-001']);

    const missing = await runAsync('run-cases.mjs', [fixture.runJson]);
    assert.equal(missing.status, 2);

    expired = true;
    const second = await runAsync('run-cases.mjs', [fixture.runJson, '--round', '1', '--rerun'], { env: { ...process.env, HURU_RPC_URL: url } });
    assert.equal(second.status, 3, second.stderr);
    assert.equal(JSON.parse(second.stdout).aborted.reason, 'auth_unauthorized');
    assert.equal(fixture.state().status, 'failed');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('eval 文档写明脚本执行、分块评判和按场景并行出题', () => {
  const run = reference('eval-run.md');
  const chunks = reference('judge-chunks.md');
  const router = fs.readFileSync(path.join(plugin, 'skills', 'eval', 'SKILL.md'), 'utf8');
  const set = defaultDoc('eval-set/eval-set.md');
  assert.match(run, /run-cases\.mjs/);
  assert.match(run, /由 run-cases\.mjs 执行/);
  assert.match(chunks, /judge-prompt\.md/);
  assert.match(chunks, /run-cases\.mjs" apply/);
  assert.match(chunks, /逐条独立判/);
  assert.match(router, /run-cases\.mjs/);
  assert.match(router, /judge-chunks\.md/);
  assert.match(set, /每个场景一个子代理/);
  assert.match(set, /另一批子代理/);
  assert.match(set, /两拨人分开写/);
  assert.match(set, /不看处理流程原文/);
  assert.match(run, /每次都弹表单/);
  assert.match(run, /脚本不判分/);
  assert.match(run, /机械检查（只作参考）/);
  assert.match(chunks, /用例状态取子代理给的 `overall`/);
  assert.match(reference('judge-prompt.md'), /is_last_turn/);
  assert.match(reference('judge-prompt.md'), /final_expected/);
  assert.match(reference('run-state.md'), /`mechanical`/);
});
