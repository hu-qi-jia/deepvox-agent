// 评测：评测集校验、运行状态、报告和指纹脚本的行为，以及 eval 技能的硬规则。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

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
