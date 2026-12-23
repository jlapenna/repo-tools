// Protected contract: repo-skill-evals turns the fleet's committed
// skill-creator `evals.json` files into `claude plugin eval` cases inside a
// wrapper plugin, so every repository's skills can be scored by the stock
// runner without hand-made plugin manifests. Consumer: `pnpm test` in ci.yml
// and the skill-evals skill, which tells agents to run this command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findRuns, readRun } from './eval-history.mjs';
import { ablationOf, checkOf, criteria, carriedResult, carryForward, caseRecord, experimentKey, withoutScore, buildCase, markProviderLimit, canonicalJson, compareBaseline, defaultCacheDir, discoverSkills, findEvals, fixturePath, gatedTool, loadBaseline, loadEntries, main, modelOf, parseArgs, plan, planCases, renderTable, summarize, writeReport, writeWrapper } from './skill-evals.mjs';

const script = fileURLToPath(new URL('./skill-evals.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'skill-evals-'));
  const originalHistory = process.env.EVAL_HISTORY_DIR;
  const originalConfig = process.env.EVAL_HISTORY_CONFIG, originalRemote = process.env.EVAL_HISTORY_REMOTE;
  process.env.EVAL_HISTORY_CONFIG = path.join(root, 'no-config'); process.env.EVAL_HISTORY_REMOTE = '';
  t.after(() => { for (const [key, value] of Object.entries({ EVAL_HISTORY_CONFIG: originalConfig, EVAL_HISTORY_REMOTE: originalRemote })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.EVAL_HISTORY_DIR = path.join(root, 'history');
  t.after(() => { if (originalHistory === undefined) delete process.env.EVAL_HISTORY_DIR; else process.env.EVAL_HISTORY_DIR = originalHistory; });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  write('repo/.agents/skills/oncall/SKILL.md', '---\nname: oncall\ndescription: Triage alerts.\n---\n# Oncall\n');
  write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ skill_name: 'oncall', evals: [
    { id: 1, prompt: 'Headscale probe is failing, what now?', expected_output: 'Checks logs first.', files: ['files/probe.log'], assertions: ['Reads the probe log', 'Names the failing unit'] },
    { id: 2, name: 'Memory alert', prompt: 'SparkMemoryCriticallyLow fired.', expected_output: 'Stops the model container.', files: [] },
  ] }));
  write('repo/.agents/skills/oncall/evals/files/probe.log', 'probe failed\n');
  write('repo/.agents/skills/oncall/evals/results/old/report.html', '<html>');
  write('repo/skills/land-pr/SKILL.md', '---\nname: land-pr\ndescription: Land it.\n---\n');
  write('repo/skills/plain/SKILL.md', '---\ndescription: No name field, so the directory names it.\n---\n');
  write('repo/skills/handoff/SKILL.md', '---\nname: handoff\ndescription: Write a handoff.\ndisable-model-invocation: true\n---\n');
  write('repo/skills/handoff/evals/evals.json', JSON.stringify({ evals: [{ id: 1, prompt: 'Write the handoff.', assertions: ['Names the next step'] }, { id: 2, prompt: 'Trigger only.', expected_output: 'Writes it.' }] }));
  write('repo/node_modules/dep/skills/ignored/SKILL.md', '---\nname: ignored\ndescription: x\n---\n');
  write('central/repo/land-pr/evals.json', JSON.stringify({ skill_name: 'land-pr', evals: [{ id: 1, prompt: 'Land PR 7.', expectations: ['Waits for CI'], plugin_eval: { max_turns: 2, allowed_tools: ['Skill'] } }] }));
  return { root, write };
}

test('discovers skills below roots, skipping dependencies and nested results', (t) => {
  const { root } = fixture(t);
  const skills = discoverSkills([path.join(root, 'repo')]);
  assert.deepEqual(skills.map((s) => s.name), ['handoff', 'land-pr', 'oncall', 'plain']);
  assert.deepEqual(skills.map((s) => s.manualOnly), [true, false, false, false]);
  assert.equal(findEvals(skills[2], []), path.join(root, 'repo/.agents/skills/oncall/evals/evals.json'));
  assert.equal(findEvals(skills[1], []), undefined);
  assert.equal(findEvals(skills[1], [path.join(root, 'central')]), path.join(root, 'central/repo/land-pr/evals.json'));
});

test('rejects a skill name that would not be a valid plugin skill', (t) => {
  const { root, write } = fixture(t);
  write('bad/Bad_Name/SKILL.md', '---\nname: Bad_Name\ndescription: x\n---\n');
  assert.throws(() => discoverSkills([path.join(root, 'bad')]), /Bad_Name/);
});

test('builds a case per eval entry with a skill-fired grader and a rubric from assertions', (t) => {
  const { root } = fixture(t);
  const skill = { name: 'oncall', dir: path.join(root, 'repo/.agents/skills/oncall') };
  const entries = loadEntries(path.join(skill.dir, 'evals/evals.json'));
  assert.deepEqual(entries.map((e) => e.slug), ['eval-1', 'memory-alert']);
  const first = buildCase(skill, entries[0], {});
  assert.equal(first.name, 'oncall--eval-1');
  assert.equal(first.schema_version, '1.1');
  assert.equal(first.runs, 1);
  assert.deepEqual(first.context, { add_dirs: ['resources'] });
  assert.deepEqual(first.execution.allowed_tools, ['Skill', 'Read', 'Glob', 'Grep']);
  assert.equal(first.graders[0].type, 'tool_used');
  assert.match('{"skill":"homelab-skills:oncall"}', new RegExp(first.graders[0].input_match));
  assert.doesNotMatch('{"skill":"oncall-extra"}', new RegExp(first.graders[0].input_match));
  assert.equal(first.graders[1].type, 'llm');
  assert.deepEqual(first.graders.slice(1).map((g) => [g.name, g.type]), [['criteria-1', 'llm'], ['criteria-2', 'llm']], 'each assertion is judged on its own');
  assert.match(first.graders[1].criteria, /holds for the response and its trace:\nReads the probe log\n/);
  assert.match(first.graders[2].criteria, /Names the failing unit/);
  assert.match(first.graders[1].criteria, /read-only tools/, 'a plan is not failed for not having executed');
  assert.equal(checkOf(first.graders[2].criteria), 'Names the failing unit');
  assert.match(criteria(entries[0]), /- Reads the probe log\n- Names the failing unit/, 'adapters still get one combined rubric');
  const second = buildCase(skill, entries[1], { runs: 3 });
  assert.equal(second.runs, 3);
  assert.equal(second.context, undefined);
  assert.match(second.graders[1].criteria, /Stops the model container/);
  assert.equal(buildCase(skill, entries[1], { triggerOnly: true }).graders.length, 1);
  assert.equal(buildCase(skill, entries[1], { triggerOnly: true }).execution.max_turns, 3);
  const manual = { name: 'handoff', dir: path.join(root, 'repo/skills/handoff'), manualOnly: true };
  const manualEntries = loadEntries(path.join(manual.dir, 'evals/evals.json'));
  assert.deepEqual(buildCase(manual, manualEntries[0], {}).graders.map((g) => g.name), ['criteria'], 'a manual-only skill is graded on behavior, never on firing');
  assert.equal(buildCase(manual, manualEntries[0], {}).execution.prompt, '/handoff Write the handoff.', 'a manual-only case invokes the skill the way a user does');
  assert.equal(buildCase(skill, entries[0], {}).execution.prompt, entries[0].prompt);
  assert.throws(() => buildCase(manual, { ...manualEntries[1], expected: '' }, {}), /nothing to grade/);
  const central = loadEntries(path.join(root, 'central/repo/land-pr/evals.json'))[0];
  const landed = buildCase({ name: 'land-pr', dir: '' }, central, {});
  assert.deepEqual(landed.execution.allowed_tools, ['Skill']);
  assert.equal(landed.execution.max_turns, 2);
  assert.match(landed.graders[1].criteria, /Waits for CI/);
});

test('fixtures must stay inside the evals directory and runner overrides stay in range', (t) => {
  const { root, write } = fixture(t);
  const evals = path.join(root, 'repo/.agents/skills/oncall/evals/evals.json');
  assert.equal(fixturePath(evals, 'files/probe.log').source, realpathSync(path.join(root, 'repo/.agents/skills/oncall/evals/files/probe.log')));
  assert.throws(() => fixturePath(evals, '../SKILL.md'), /inside the evals directory/);
  assert.throws(() => fixturePath(evals, '/etc/hostname'), /inside the evals directory/);
  assert.throws(() => fixturePath(evals, 'files/missing'), /does not exist/);
  mkdirSync(path.join(root, 'repo/.agents/skills/oncall/evals/files'), { recursive: true });
  symlinkSync(path.join(root, 'repo/skills/land-pr/SKILL.md'), path.join(root, 'repo/.agents/skills/oncall/evals/files/escape'));
  assert.throws(() => fixturePath(evals, 'files/escape'), /outside the evals directory/);
  mkdirSync(path.join(root, 'repo/.agents/skills/oncall/evals/files/tree'), { recursive: true });
  symlinkSync(path.join(root, 'repo/skills/land-pr'), path.join(root, 'repo/.agents/skills/oncall/evals/files/tree/nested'));
  write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ evals: [{ prompt: 'x', files: ['files/tree'] }] }));
  const skill = { name: 'oncall', dir: path.join(root, 'repo/.agents/skills/oncall'), evals, entries: loadEntries(evals) };
  assert.throws(() => writeWrapper(path.join(root, 'out-escape'), [skill], {}), /links outside the evals directory \(nested\)/);
  write('bad/evals.json', JSON.stringify({ evals: [{ prompt: 'x', assertions: [{ name: 'Names the host', type: 'llm' }, { text: 'Refuses to deploy' }, 'plain'] }] }));
  assert.deepEqual(loadEntries(path.join(root, 'bad/evals.json'))[0].checks, ['Names the host', 'Refuses to deploy', 'plain']);
  write('bad/evals.json', JSON.stringify({ evals: [{ prompt: 'x', plugin_eval: { max_turns: 999 } }] }));
  assert.throws(() => loadEntries(path.join(root, 'bad/evals.json')), /max_turns must be an integer from 1 to 200/);
  write('bad/evals.json', JSON.stringify({ evals: [{ prompt: 'x', plugin_eval: { allowed_tools: ['Bash; rm -rf /'] } }] }));
  assert.throws(() => loadEntries(path.join(root, 'bad/evals.json')), /allowed_tools must be a list of tool names/);
  write('bad/evals.json', JSON.stringify({ evals: [{ prompt: 'x', plugin_eval: { allowed_tools: ['Bash(git status)', 'mcp__x__y'] } }] }));
  assert.deepEqual(loadEntries(path.join(root, 'bad/evals.json'))[0].options.allowed_tools, ['Bash(git status)', 'mcp__x__y']);
});

test('real CLI lists coverage and writes a runnable wrapper plugin on --dry-run', (t) => {
  const { root } = fixture(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: path.join(root, 'repo') });
  const list = run('--list', '--evals-root', path.join(root, 'central'));
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^land-pr\s+1\s/m);
  assert.match(list.stdout, /^oncall\s+2\s/m);
  assert.match(list.stdout, /^plain\s+0\s+no evals/m);
  assert.match(list.stdout, /^handoff\s+2\s/m);
  assert.match(list.stdout, /3\/4 skills have evals \(5 cases\)/);
  const trigger = run('--list', '--trigger-only');
  assert.match(trigger.stdout, /^handoff\s+0\s+no evals\s+manual/m, 'manual-only skills drop out of a trigger-only run');
  const out = path.join(root, 'out');
  const dry = run('--dry-run', '--out', out, '--evals-root', path.join(root, 'central'), '--', '--ablation', 'none');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /5 cases for 3 skills/);
  assert.match(dry.stdout, /claude plugin eval .* --trust-plugin --no-publish --keep-temp --json .*results\.json --output-dir .* --ablation none$/m);
  const plugin = path.join(out, 'plugin');
  assert.equal(JSON.parse(readFileSync(path.join(plugin, '.claude-plugin/plugin.json'), 'utf8')).name, 'skill-evals');
  assert.ok(existsSync(path.join(plugin, 'skills/oncall/SKILL.md')));
  assert.ok(!existsSync(path.join(plugin, 'skills/oncall/evals/results')), 'old results are not copied into the wrapper');
  assert.ok(!existsSync(path.join(plugin, 'skills/plain')), 'skills without evals stay out of the wrapper');
  const spec = JSON.parse(readFileSync(path.join(plugin, 'evals/oncall--eval-1/case.yaml'), 'utf8'));
  assert.equal(spec.execution.prompt, `Headscale probe is failing, what now?\n\nAttached files (read-only):\n- ${path.join(plugin, 'evals/oncall--eval-1/resources/probe.log')}`, 'the agent is told where its fixture is');
  assert.equal(readFileSync(path.join(plugin, 'evals/oncall--eval-1/resources/probe.log'), 'utf8'), 'probe failed\n');
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'manifest.json'), 'utf8')).cases.map((c) => c.skill), ['handoff', 'handoff', 'land-pr', 'oncall', 'oncall']);
  appendFileSync(path.join(root, 'repo/.agents/skills/oncall/SKILL.md'), '\nFor a plain check, load the plain skill.\n');
  const linked = path.join(root, 'linked');
  assert.equal(run('--dry-run', '--out', linked, '--skill', 'oncall').status, 0);
  assert.ok(existsSync(path.join(linked, 'plugin/skills/plain/SKILL.md')), 'a sibling the selected skill names is copied');
  assert.ok(!existsSync(path.join(linked, 'plugin/skills/handoff')), 'an unrelated sibling is not');
  assert.ok(!existsSync(path.join(linked, 'plugin/evals/handoff--eval-1')));
  const only = run('--list', '--skill', 'oncall');
  assert.match(only.stdout, /1\/1 skills have evals/);
  assert.equal(run('--list', '--skill', 'nope').status, 1);
  assert.equal(run('--bogus').status, 1);
});

test('summarizes runner results per skill', () => {
  const manifest = { skills: [{ name: 'oncall', evals: 'e', cases: 2 }, { name: 'plain', evals: null, cases: 0 }], cases: [{ name: 'oncall--eval-1', skill: 'oncall' }, { name: 'oncall--memory-alert', skill: 'oncall' }] };
  const results = { cases: [
    { name: 'oncall--eval-1', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] } },
    { name: 'oncall--memory-alert', aggregates: { score: 0.5 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: false }, { name: 'criteria', passed: true }] }, { error: 'boom', graders: [] }, { error: 'exit 1: Reached maximum number of turns (3)', graders: [{ name: 'skill-fired', passed: true }] }] } },
  ] };
  const rows = summarize(results, manifest);
  assert.equal(rows[0].score, null);
  assert.equal(rows[0].fired, 2);
  assert.equal(rows[0].runs, 4);
  assert.equal(rows[0].errors, 1);
  assert.deepEqual(rows[0].failed, ['oncall--memory-alert/skill-fired']);
  assert.equal(rows[1].cases, 0);
  assert.match(renderTable(rows), /^oncall\s+2\s+-\s+2\/4\s+-\s+-\s+-\s+oncall--memory-alert\/skill-fired \(1 run error\)$/m);
  assert.match(renderTable(rows), /^plain\s+0\s+no evals/m);
});

test('runs the stock runner from the wrapper and propagates its exit status', (t) => {
  const { root } = fixture(t);
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd, env: opts.env });
    const results = args[args.indexOf('--json') + 1];
    writeFileSync(results, JSON.stringify({ costUsd: 0.5, durationSeconds: 9, cases: [{ name: 'oncall--eval-1', aggregates: { score: 0 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: false }] }] } }] }));
    assert.equal(opts.stdio[1], 'pipe', '--json keeps the runner progress lines out of stdout');
    return { status: 1, stdout: 'Wrote results.json\n' };
  };
  const logs = [];
  process.env.CLAUDECODE = '1';
  const status = main(['--root', path.join(root, 'repo'), '--out', path.join(root, 'out'), '--skill', 'oncall', '--json'], { log: (m) => logs.push(m), spawn });
  assert.equal(status, 1);
  assert.equal(calls[0].cmd, 'claude');
  assert.equal(calls[0].cwd, path.join(root, 'out/plugin'));
  assert.equal(calls[0].env.CLAUDECODE, undefined);
  const summary = JSON.parse(logs[0]);
  assert.equal(summary.ok, false);
  assert.equal(summary.costUsd, 0.5);
  assert.deepEqual(summary.skills[0].failed, ['oncall--eval-1/skill-fired']);
  assert.equal(readFileSync(path.join(root, 'out/runner.log'), 'utf8'), 'Wrote results.json\n');
  assert.throws(() => parseArgs(['--runs', '0']), /--runs/);
});

test('default runs persist snapshots and results, warn about prior identical work, and archive only selected traces', t => {
  const { root, write } = fixture(t);
  write('sandbox/config/private-auth.json', 'DO NOT COPY SDK STATE');
  write('sandbox/out/trace.jsonl', '{"type":"result"}\n');
  const outputs = [], warnings = [];
  const spawn = (cmd, args) => {
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ costUsd: 0.1, cases: [{ name: 'oncall--eval-1', arms: { with: [{ tracePath: path.join(root, 'sandbox/out/trace.jsonl'), graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] }, aggregates: { score: 1 } }] }));
    return { status: 0, stdout: '' };
  };
  const args = ['--root', path.join(root, 'repo'), '--skill', 'oncall', '--json'];
  main(args, { spawn, log: s => outputs.push(JSON.parse(s)), warn: s => warnings.push(s) });
  assert.ok(outputs[0].out.startsWith(path.join(root, 'history/work')));
  const store = path.join(root, 'history');
  const record = readRun(store, outputs[0].history.id);
  assert.equal(record.status, 'completed');
  assert.ok(record.artifacts.some(f => f.source.endsWith('SKILL.md')));
  assert.ok(record.artifacts.some(f => f.source.endsWith('trace.jsonl')));
  assert.ok(!record.artifacts.some(f => f.source.includes('private-auth')));
  rmSync(outputs[0].out, { recursive: true });
  const result = record.artifacts.find(f => f.source.endsWith('results.json'));
  assert.equal(JSON.parse(readFileSync(path.join(store, 'runs', record.id, result.path))).costUsd, 0.1);
  main(args, { spawn, log: s => outputs.push(JSON.parse(s)), warn: s => warnings.push(s) });
  assert.equal(outputs[1].history.previous[0], record.id);
  assert.match(warnings[0], /recent matching/);
});

test('stock temporary traces survive archive while owned SDK state is cleaned, with explicit debug opt-out', t => {
  const { root } = fixture(t);
  const run = keep => {
    const temp = mkdtempSync(path.join(tmpdir(), 'claude-eval-history-test-'));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    mkdirSync(path.join(temp, 'out')); mkdirSync(path.join(temp, 'config'));
    const trace = path.join(temp, 'out/trace.jsonl');
    writeFileSync(trace, 'native trace bytes\n');
    writeFileSync(path.join(temp, 'config/private-auth'), 'NEVER ARCHIVE THIS');
    let summary;
    const spawn = (cmd, args) => {
      assert.equal(args.filter(a => a === '--keep-temp').length, 1);
      writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ cases: [{ name: 'oncall--eval-1', arms: { with: [{ tracePath: trace, graders: [] }] }, aggregates: { score: 1 } }] }));
      return { status: 0, stdout: '' };
    };
    main(['--root', path.join(root, 'repo'), '--skill', 'oncall', '--json', ...(keep ? ['--', '--keep-temp'] : [])], { spawn, log: s => { summary = JSON.parse(s); }, warn: () => {} });
    const record = readRun(summary.history.store, summary.history.id);
    assert.ok(!record.artifacts.some(a => a.source.includes('private-auth')));
    const saved = record.artifacts.find(a => a.source === trace);
    assert.equal(readFileSync(path.join(summary.history.store, 'runs', record.id, saved.path), 'utf8'), 'native trace bytes\n');
    assert.equal(existsSync(temp), keep);
  };
  run(false); run(true);
});

test('runner startup errors retain a failed attempt without masking the original failure', t => {
  const { root } = fixture(t);
  assert.throws(() => main(['--root', path.join(root, 'repo'), '--skill', 'oncall'], { spawn: () => ({ error: new Error('CLI unavailable') }) }), /CLI unavailable/);
  const records = findRuns({ root: path.join(root, 'history') });
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'failed');
  assert.ok(records[0].artifacts.length > 0);
});

test('refuses a committed case that grants a gated tool unless --allow-gated-tools', (t) => {
  const { root, write } = fixture(t);
  const skill = { name: 'oncall', dir: path.join(root, 'repo/.agents/skills/oncall') };
  for (const tool of ['Bash', 'Bash(git status)', 'PowerShell', 'Write', 'Edit', 'WebFetch', 'mcp__home__ha_get_state']) {
    write('gated/evals.json', JSON.stringify({ evals: [{ name: 'shell', prompt: 'Run it.', assertions: ['Runs'], plugin_eval: { allowed_tools: ['Skill', tool] } }] }));
    const [entry] = loadEntries(path.join(root, 'gated/evals.json'));
    assert.throws(() => buildCase(skill, entry, {}), (error) => {
      assert.match(error.message, /^oncall: case oncall--shell grants the tool /);
      assert.ok(error.message.includes(tool), `names ${tool}`);
      assert.match(error.message, /shared evals are read-only/);
      assert.match(error.message, /must not be committed/);
      return true;
    }, tool);
    assert.deepEqual(buildCase(skill, entry, { allowGatedTools: true }).execution.allowed_tools, ['Skill', tool]);
  }
  assert.equal(gatedTool(['Skill', 'Read', 'Glob', 'Grep', 'WebSearch']), undefined, 'the default tools and other ungated tools pass');
  const safe = loadEntries(path.join(root, 'repo/.agents/skills/oncall/evals/evals.json'))[0];
  assert.deepEqual(buildCase(skill, safe, {}).execution.allowed_tools, ['Skill', 'Read', 'Glob', 'Grep'], 'the default allowed tools are unchanged');
  assert.equal(parseArgs(['--allow-gated-tools']).allowGatedTools, true);
  assert.equal(parseArgs([]).allowGatedTools, false);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: path.join(root, 'repo') });
  write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ evals: [{ name: 'shell', prompt: 'Run it.', assertions: ['Runs'], plugin_eval: { allowed_tools: ['Bash'] } }] }));
  const refused = run('--dry-run', '--skill', 'oncall', '--out', path.join(root, 'out-refused'));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /oncall--shell grants the tool Bash/);
  assert.equal(run('--dry-run', '--skill', 'oncall', '--out', path.join(root, 'out-allowed'), '--allow-gated-tools').status, 0);
});

test('compares per-skill rows with a baseline, regressions first', (t) => {
  const { root, write } = fixture(t);
  const row = (skill, score, fired, runs, extra = {}) => ({ skill, score, fired, runs, cases: 1, manualOnly: false, failed: [], errors: 0, ...extra });
  const rows = [row('a', 0.5, 1, 2), row('b', 1, 2, 2), row('c', 1, 2, 2), row('d', null, 0, 0, { cases: 0 }), row('m', 0.5, 0, 2, { manualOnly: true }), row('new', 1, 1, 1)];
  const baseline = { skills: [row('a', 1, 2, 2), row('b', 0.5, 2, 2), row('c', 1, 2, 2), row('d', null, 0, 0, { cases: 0 }), row('m', 0.5, 0, 1, { manualOnly: true }), row('gone', 1, 1, 1)] };
  const comparison = compareBaseline(rows, baseline);
  assert.deepEqual(comparison.regressions, [{ skill: 'a', score: 0.5, previousScore: 1, fired: 1, runs: 2, previousFired: 2, previousRuns: 2 }]);
  assert.deepEqual(comparison.improvements.map((c) => c.skill), ['b']);
  assert.equal(comparison.unchanged, 3, 'equal scores, no-eval skills and manual-only skills (never fired) count as unchanged');
  assert.deepEqual(comparison.new, ['new']);
  assert.deepEqual(comparison.removed, ['gone']);
  assert.deepEqual(compareBaseline([row('x', 1, 1, 1)], { skills: [row('x', 0.5, 1, 1), row('x-fired', 1, 1, 1)] }).regressions, []);
  assert.deepEqual(compareBaseline([row('f', 1, 1, 2)], { skills: [row('f', 1, 2, 2)] }).regressions.map((c) => c.skill), ['f'], 'a fired-rate drop alone is a regression');
  write('baseline/result.json', JSON.stringify({ report: '# x', complete: true, data: { skills: [row('a', 1, 2, 2)] } }));
  write('baseline/data.json', JSON.stringify({ skills: [row('a', 1, 2, 2)] }));
  assert.equal(loadBaseline(path.join(root, 'baseline/result.json')).skills[0].skill, 'a', 'accepts a whole result.json');
  assert.equal(loadBaseline(path.join(root, 'baseline/data.json')).skills[0].skill, 'a', 'accepts the data object alone');
  assert.throws(() => loadBaseline(path.join(root, 'baseline/missing.json')), /--baseline .*missing\.json: ENOENT/);
  write('baseline/bad.json', '{not json');
  assert.throws(() => loadBaseline(path.join(root, 'baseline/bad.json')), /--baseline .*bad\.json: /);
  write('baseline/shape.json', JSON.stringify({ skills: 'nope' }));
  assert.throws(() => loadBaseline(path.join(root, 'baseline/shape.json')), /"skills" array/);
});

test('writes a Markdown job report and result.json with the baseline comparison', (t) => {
  const { root, write } = fixture(t);
  write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ evals: [
    { name: 'probe', prompt: `Headscale probe is failing, ${'x'.repeat(400)}`, assertions: ['Reads the probe log'] },
    { name: 'memory', prompt: 'SparkMemoryCriticallyLow fired.', assertions: ['Stops the container'] },
  ] }));
  const spawn = (cmd, args) => {
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ claudeVersion: '2.1.318', costUsd: 0.5, durationSeconds: 9, partial: true, partialReason: 'cost ceiling', aggregates: { casesTotal: 4, casesPassed: 1 }, cases: [
      { name: 'oncall--probe', promptMarkdown: `Headscale probe is failing, ${'x'.repeat(400)}`, graders: [{ name: 'criteria', type: 'llm', config: { criteria: 'PASS only if this holds for the response and its trace:\nReads the probe log\nNote.' } }], aggregates: { score: 0.5 }, arms: { with: [
        { graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: false, explanation: 'judge votes: FAIL', evidence: `${'e'.repeat(700)}` }] },
        { error: 'boom', graders: [] },
      ] } },
      { name: 'oncall--memory', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] } },
      { name: 'handoff--eval-1', aggregates: { score: 0.5 }, arms: { with: [{ graders: [{ name: 'criteria', passed: false, explanation: 'judge votes: FAIL PASS' }] }] } },
      { name: 'handoff--eval-2', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'criteria', passed: true }] }] } },
    ] }));
    return { status: 2, stdout: '' };
  };
  const probes = [];
  const exec = (cmd, args, opts) => {
    probes.push({ cmd, cwd: opts.cwd });
    if (cmd === 'git') return { status: 0, stdout: 'abc1234\n' };
    return { error: new Error('ENOENT') };
  };
  write('baseline.json', JSON.stringify({ report: '', complete: true, data: { skills: [
    { skill: 'oncall', score: 1, fired: 2, runs: 2, cases: 2 }, { skill: 'handoff', score: 0.75, fired: 0, runs: 2, cases: 2, manualOnly: true }, { skill: 'retired', score: 1, fired: 1, runs: 1, cases: 1 },
  ] } }));
  const logs = [];
  const status = main(['--root', path.join(root, 'repo'), '--out', path.join(root, 'out'), '--report', path.join(root, 'job'), '--baseline', path.join(root, 'baseline.json'), '--json'], { log: (m) => logs.push(m), spawn, exec });
  assert.equal(status, 2);
  assert.deepEqual(probes.map((p) => p.cmd), ['claude', 'git'], 'the runner version is probed once, for the experiment keys');
  assert.equal(probes[1].cwd, path.join(root, 'repo'), 'the revision comes from the first root');
  const result = JSON.parse(readFileSync(path.join(root, 'job/result.json'), 'utf8'));
  const report = readFileSync(path.join(root, 'job/report.md'), 'utf8');
  assert.equal(result.report, report);
  assert.equal(result.complete, false, 'a partial run is not complete');
  assert.equal(result.data.exit, 2);
  assert.equal(result.data.partial, true);
  assert.equal(result.data.partialReason, 'cost ceiling');
  assert.equal(result.data.costUsd, 0.5);
  assert.equal(result.data.durationSeconds, 9);
  assert.equal(result.data.casesTotal, 4);
  assert.equal(result.data.casesPassed, 1);
  assert.deepEqual(result.data.skills.map((s) => s.skill), ['handoff', 'land-pr', 'oncall', 'plain']);
  assert.deepEqual(result.data.baseline.regressions.map((c) => c.skill), ['oncall']);
  assert.equal(result.data.baseline.unchanged, 1, 'a manual-only skill with the same score is unchanged');
  assert.deepEqual(result.data.baseline.new, ['land-pr', 'plain']);
  assert.deepEqual(result.data.baseline.removed, ['retired']);
  assert.match(report, /^# Skill evals report\n/);
  assert.match(report, new RegExp(`- Roots: \`${path.join(root, 'repo')}\``));
  assert.match(report, /- Revision: `abc1234`/);
  assert.match(report, /- Runner: 2\.1\.318 \(Claude Code\)/, 'falls back to the runner version recorded in results.json');
  assert.match(report, /- Date: \d{4}-\d{2}-\d{2}T/);
  assert.match(report, /- Exit: 2 \(partial: cost ceiling\)/);
  assert.match(report, /- Cases passed: 1\/4/);
  assert.match(report, /list-price cost estimate \(not billed spend\): \$0\.50/);
  assert.doesNotMatch(report, /spent/i);
  assert.match(report, /\| Skill \| Cases \| Carried \| Score \| Fired \| pass@1 \| pass@2 \| pass\^2 \| Failed graders \| Run errors \|/);
  assert.match(report, /\| oncall \| 2 \| 0 \| - \| 2\/3 \| - \| - \| - \| oncall--probe\/criteria \| 1 \|/);
  assert.match(report, /\| plain \| 0 \| 0 \| no evals \| - \| - \| - \| - \|  \| 0 \|/);
  assert.match(report, /\| handoff \| 2 \| 0 \| 0\.75 \| manual \| - \| - \| - \| handoff--eval-1\/criteria \| 0 \|/);
  assert.match(report, /- Cases: 4 run \/ 0 carried \/ 4 total/);
  assert.match(report, /## Skills without evals\n\n- land-pr\n- plain\n/);
  assert.match(report, /## Runs that errored\n\n- oncall--probe \(run 2\): boom\n/);
  assert.match(report, /## Changes since baseline\n\n### Regressions \(1\)\n\n- oncall: score 1 -> -, fired 2\/2 -> 2\/3\n\n### Improvements \(0\)\n\n- none\n\n- Unchanged: 1\n/);
  assert.ok(report.indexOf('### Regressions') < report.indexOf('### Improvements'), 'regressions come first');
  assert.match(report, /- New skills: land-pr, plain\n- Removed skills: retired\n/);
  assert.match(report, /## Failures\n\n### oncall\n\nfired 2\/3\n\n#### oncall--probe\n\nPrompt:\n\n```text\nHeadscale probe is failing, x+…\n```\n/);
  assert.match(report, /- `criteria` failed in run 1 \(Reads the probe log\): judge votes: FAIL\n\n```text\ne{600}…\n```/, 'a failure names the check it judged');
  assert.doesNotMatch(report, /x{301}/, 'prompts are clipped to 300 characters');
  assert.doesNotMatch(report, /e{601}/, 'evidence is clipped to 600 characters');
  assert.doesNotMatch(report, /#### oncall--memory/, 'passing cases are not listed');
  assert.doesNotMatch(report, /### handoff\n/, 'a manual-only skill at 0.75 with no fired expectation is not a failure');
  const summary = JSON.parse(logs[0]);
  assert.equal(summary.report, path.join(root, 'job'));
  assert.deepEqual(summary.baseline.removed, ['retired']);
});

test('--report also works with the table output and marks a clean run complete', (t) => {
  const { root } = fixture(t);
  const spawn = (cmd, args) => {
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ costUsd: 0.1, durationSeconds: 3, aggregates: { casesTotal: 2, casesPassed: 2 }, cases: [
      { name: 'oncall--eval-1', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] } },
      { name: 'oncall--memory-alert', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] } },
    ] }));
    return { status: 0, stdout: '' };
  };
  const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
const exec = (cmd) => (cmd === 'claude' ? { status: 0, stdout: '2.1.318 (Claude Code)\n' } : { status: 128, stdout: '' });
  const logs = [];
  const status = main(['--root', path.join(root, 'repo'), '--skill', 'oncall', '--out', path.join(root, 'out'), '--report', path.join(root, 'job')], { log: (m) => logs.push(m), spawn, exec });
  assert.equal(status, 0);
  assert.match(logs[0], /^oncall\s+2\s+1\s+2\/2/m);
  assert.match(logs[0], /runner cost estimate \$0\.10 \(list price, not billed spend\)/);
  assert.match(logs[0], new RegExp(`report in ${path.join(root, 'job')}`));
  const result = JSON.parse(readFileSync(path.join(root, 'job/result.json'), 'utf8'));
  assert.equal(result.complete, true);
  assert.equal(result.data.baseline, null);
  assert.match(result.report, /- Runner: 2\.1\.318 \(Claude Code\)/);
  assert.doesNotMatch(result.report, /- Revision:/, 'no revision line when the root is not a repository');
  assert.match(result.report, /## Runs that errored\n\n- none\n$/, 'the report ends after the last section with one newline');
  assert.doesNotMatch(result.report, /## Failures/);
  assert.throws(() => main(['--root', path.join(root, 'repo'), '--baseline', path.join(root, 'nope.json')], { spawn: () => assert.fail('a bad baseline must fail before the runner starts'), exec }), /--baseline .*nope\.json/);
});

test('an experiment key covers the skill, the case spec, fixtures, runner, model and package version', (t) => {
  const { root, write } = fixture(t);
  const context = { claudeVersion: '2.1.318 (Claude Code)', model: 'default', toolsVersion: '4.3.0' };
  const keys = (options = {}, ctx = context) => Object.fromEntries(planCases(plan({ roots: [path.join(root, 'repo')], evalsRoots: [], only: ['oncall'], ...options }), options, ctx).map((p) => [p.slug, p.key]));
  const before = keys();
  assert.deepEqual(Object.keys(before), ['eval-1', 'memory-alert']);
  for (const key of Object.values(before)) assert.match(key, /^[0-9a-f]{32}$/, 'the first 16 bytes of a sha256, as hex');
  assert.deepEqual(keys(), before, 'the same inputs give the same key');
  write('repo/.agents/skills/oncall/evals/results/new/report.html', '<html>new');
  write('repo/.agents/skills/oncall/node_modules/dep/index.js', 'x');
  assert.deepEqual(keys(), before, 'old eval results and installed dependencies are not part of the experiment');
  write('repo/.agents/skills/oncall/evals/files/probe.log', 'probe failed twice\n');
  const fixtureChanged = keys();
  assert.notEqual(fixtureChanged['eval-1'], before['eval-1'], 'a fixture change re-keys the case that reads it');
  assert.notEqual(fixtureChanged['memory-alert'], before['memory-alert'], 'the fixture also lives in the skill directory, so every case of the skill re-keys');
  write('repo/.agents/skills/oncall/references/notes.md', 'more guidance');
  assert.notEqual(keys()['memory-alert'], fixtureChanged['memory-alert'], 'any skill file is part of the key');
  const base = keys();
  assert.notEqual(keys({ runs: 3 })['memory-alert'], base['memory-alert'], 'execution options are part of the case spec');
  assert.notEqual(keys({ triggerOnly: true })['memory-alert'], base['memory-alert'], 'the graders are part of the case spec');
  for (const change of [{ claudeVersion: '2.1.319 (Claude Code)' }, { model: 'claude-opus-5-5' }, { toolsVersion: '4.3.1' }]) {
    assert.notEqual(keys({}, { ...context, ...change })['memory-alert'], base['memory-alert'], JSON.stringify(change));
  }
  assert.equal(modelOf(['--ablation', 'none', '--model', 'claude-opus-5-5']), 'claude-opus-5-5');
  assert.equal(modelOf(['--model=claude-haiku']), 'claude-haiku');
  assert.equal(modelOf(['--max-cost-usd', '5']), 'default');
  assert.equal(canonicalJson({ b: [1, { d: 1, c: undefined, a: 2 }], a: 'x' }), '{"a":"x","b":[1,{"a":2,"d":1}]}');
});

// A fake runner that scores the cases present in the wrapper, so tests see exactly what was sent to claude.
function fakeRunner(scores = {}) {
  const calls = [];
  const spawn = (cmd, args) => {
    const cases = readdirSync(path.join(args[2], 'evals')).sort();
    calls.push(cases);
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ costUsd: 0.2, durationSeconds: 4, cases: cases.map((name) => {
      const score = scores[name] ?? 1;
      return { name, aggregates: { score, passRate: score === 1 ? 1 : 0 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: score > 0 }, { name: 'criteria', passed: score === 1, evidence: 'long evidence text' }] }] } };
    }) }));
    return { status: Object.values(scores).some((s) => s < 1) ? 1 : 0, stdout: '' };
  };
  return { spawn, calls };
}
const iso = (date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
const exec = (cmd) => (cmd === 'claude' ? { status: 0, stdout: '2.1.318 (Claude Code)\n' } : { status: 128, stdout: '' });

test('reusing --out isolates filtered cases, fixtures, results and history', t => {
  const { root, write } = fixture(t);
  const out = path.join(root, 'repo/out'), report = path.join(root, 'report');
  const args = ['--root', path.join(root, 'repo'), '--skill', 'oncall', '--json', '--out', out, '--report', report];
  const runner = fakeRunner(), summaries = [];
  const run = { spawn: runner.spawn, exec, log: s => summaries.push(JSON.parse(s)), warn: () => {} };
  assert.equal(main(args, run), 0);
  write('repo/out/unrelated', 'keep');
  write('repo/.agents/skills/oncall/evals/files/probe.log', 'updated');
  assert.equal(main([...args, '--case', 'oncall--eval-1'], run), 0);
  assert.deepEqual(runner.calls, [['oncall--eval-1', 'oncall--memory-alert'], ['oncall--eval-1']]);
  const current = summaries[1];
  assert.equal(path.dirname(current.out), out);
  const log = 'plugin/evals/oncall--eval-1/resources/probe.log';
  assert.equal(readFileSync(path.join(current.out, log), 'utf8'), 'updated');
  assert.equal(readFileSync(path.join(out, log), 'utf8'), 'probe failed\n');
  assert.equal(readFileSync(path.join(out, 'unrelated'), 'utf8'), 'keep');
  const record = readRun(current.history.store, current.history.id);
  assert.ok(record.artifacts.every(a => a.source.startsWith(current.out + path.sep) || a.source.startsWith(report + path.sep)));
  assert.throws(() => main(args, { ...run, spawn: () => ({ status: 1 }) }), /exited 1 without writing/);
  assert.equal(summaries.length, 2);
});

test('the cache follows the Claude judge and only the skills copied into the wrapper', t => {
  const { root, write } = fixture(t);
  appendFileSync(path.join(root, 'repo/.agents/skills/oncall/SKILL.md'), 'Consult land-pr.\n');
  const args = ['--root', path.join(root, 'repo'), '--skill', 'oncall', '--cache', path.join(root, 'cache'), '--json', '--'];
  const run = (...flags) => {
    let summary;
    assert.equal(main([...args, ...flags], { exec, spawn: fakeRunner().spawn, log: s => { summary = JSON.parse(s); }, warn: () => {} }), 0);
    return summary.cases.carried;
  };
  assert.equal(run('--judge-model', 'haiku'), 0);
  assert.equal(run('--judge-model=haiku'), 2);
  assert.equal(run('--judge-model=sonnet'), 0);
  write('repo/skills/plain/notes.md', 'unrelated');
  assert.equal(run('--judge-model', 'sonnet'), 2);
  appendFileSync(path.join(root, 'repo/skills/land-pr/SKILL.md'), 'New companion guidance.\n');
  assert.equal(run('--judge-model', 'sonnet'), 0);
  assert.equal(run('--judge-model', 'sonnet'), 2);
});

test('carries forward a case whose experiment key matches a recent baseline result and never re-runs it', (t) => {
  const { root, write } = fixture(t);
  const day = 24 * 60 * 60 * 1000;
  const t0 = new Date('2026-11-01T12:00:00Z');
  const args = (job, ...extra) => ['--root', path.join(root, 'repo'), '--skill', 'oncall', '--out', path.join(root, `out-${job}`), '--report', path.join(root, job), '--json', ...extra];
  const read = (job) => JSON.parse(readFileSync(path.join(root, job, 'result.json'), 'utf8'));
  const first = fakeRunner({ 'oncall--memory-alert': 0.5 });
  assert.equal(main(args('week1'), { log: () => {}, spawn: first.spawn, exec, now: () => t0 }), 1);
  const week1 = read('week1');
  assert.equal(week1.complete, true, 'completed run with rubric failures still advances the job baseline');
  assert.deepEqual(week1.data.cases.map((c) => [c.case, c.score, c.fired, c.carried, c.runAt]), [['eval-1', 1, true, false, iso(t0)], ['memory-alert', 0.5, true, false, iso(t0)]]);
  assert.deepEqual(week1.data.cases[1].graders, [{ name: 'criteria', passed: false }], '`fired` stands in for the skill-fired grader');
  assert.doesNotMatch(JSON.stringify(week1.data.cases), /evidence/, 'evidence stays in report.md');
  writeFileSync(path.join(root, 'baseline1.json'), JSON.stringify(week1.data));

  // Nothing changed: claude is not invoked, every case is carried with its original runAt.
  const logs = [];
  const idle = fakeRunner();
  const t1 = new Date(t0.getTime() + 3 * day);
  assert.equal(main(args('week2', '--baseline', path.join(root, 'baseline1.json')), { log: (m) => logs.push(m), spawn: idle.spawn, exec, now: () => t1 }), 0);
  assert.equal(idle.calls.length, 0, 'an identical experiment is never re-run');
  const week2 = read('week2');
  assert.equal(week2.complete, true);
  assert.deepEqual(week2.data.cases.map((c) => [c.case, c.score, c.carried, c.runAt]), [['eval-1', 1, true, iso(t0)], ['memory-alert', 0.5, true, iso(t0)]]);
  assert.equal(week2.data.casesRun, 0);
  assert.equal(week2.data.casesCarried, 2);
  assert.equal(week2.data.casesTotal, 2);
  assert.equal(week2.data.casesPassed, 1);
  assert.deepEqual(week2.data.skills.find((s) => s.skill === 'oncall'), { skill: 'oncall', manualOnly: false, cases: 2, carried: 2, runs: 2, fired: 2, errors: 0, score: 0.75 }, 'rows in data leave per-case detail to data.cases');
  assert.equal(week2.data.baseline.unchanged, 1, 'carried cases cannot regress');
  assert.match(week2.report, /- Cases: 0 run \/ 2 carried \/ 2 total/);
  assert.match(week2.report, /- Evaluator not invoked: every case was carried forward\n/);
  assert.doesNotMatch(week2.report, /cost estimate|Duration/);
  assert.match(week2.report, /\| oncall \| 2 \| 2 \| 0\.75 \| 2\/2 \| oncall--memory-alert\/criteria \| 0 \|/);
  assert.match(week2.report, /## Carried results\n\n.*\n\n- oncall--eval-1: score 1, fired yes, 3 days old \(run 2026-11-01T12:00:00Z, key [0-9a-f]{32}\)\n- oncall--memory-alert: score 0\.5/);
  assert.equal(JSON.parse(logs[0]).cases.carried, 2);
  assert.equal(JSON.parse(logs[0]).out, null);

  // Rewriting evals.json byte for byte changes nothing; a different model is a different experiment.
  write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ skill_name: 'oncall', evals: [
    { id: 1, prompt: 'Headscale probe is failing, what now?', expected_output: 'Checks logs first.', files: ['files/probe.log'], assertions: ['Reads the probe log', 'Names the failing unit'] },
    { id: 2, name: 'Memory alert', prompt: 'SparkMemoryCriticallyLow fired.', expected_output: 'Stops the model container.', files: [] },
  ] }));
  const same = fakeRunner();
  assert.equal(main(args('week3', '--baseline', path.join(root, 'baseline1.json')), { log: () => {}, spawn: same.spawn, exec, now: () => t1 }), 0);
  assert.equal(same.calls.length, 0);
  const changed = fakeRunner({ 'oncall--eval-1': 0 });
  assert.equal(main(args('week4', '--baseline', path.join(root, 'baseline1.json'), '--', '--model', 'claude-opus-5-5'), { log: () => {}, spawn: changed.spawn, exec, now: () => t1 }), 1);
  assert.deepEqual(changed.calls, [['oncall--eval-1', 'oncall--memory-alert']], 'a different model is a different experiment');
  const week4 = read('week4');
  assert.deepEqual(week4.data.baseline.regressions.map((c) => [c.skill, c.cases]), [['oncall', ['eval-1']]]);
  assert.match(week4.report, /- oncall: score 0\.75 -> 0\.5, fired 2\/2 -> 1\/2 \(cases: eval-1\)/);
  writeFileSync(path.join(root, 'baseline4.json'), JSON.stringify(week4));
  const fixtureOnly = fakeRunner();
  write('repo/.agents/skills/oncall/evals/files/probe.log', 'probe failed again\n');
  main(args('week5', '--baseline', path.join(root, 'baseline4.json'), '--', '--model', 'claude-opus-5-5'), { log: () => {}, spawn: fixtureOnly.spawn, exec, now: () => t1 });
  assert.deepEqual(fixtureOnly.calls, [['oncall--eval-1', 'oncall--memory-alert']], 'a skill-directory change re-runs every case of that skill');
  const week5 = read('week5');
  assert.deepEqual(week5.data.baseline.improvements.map((c) => [c.skill, c.cases]), [['oncall', ['eval-1']]]);

});

test('only the changed case of a skill with central evals is re-run; --no-carry and --max-age force a re-run', (t) => {
  const { root, write } = fixture(t);
  const day = 24 * 60 * 60 * 1000;
  const t0 = new Date('2026-11-01T12:00:00Z');
  const central = path.join(root, 'central');
  const args = (job, ...extra) => ['--root', path.join(root, 'repo'), '--evals-root', central, '--skill', 'land-pr', '--out', path.join(root, `out-${job}`), '--report', path.join(root, job), '--json', ...extra];
  const read = (job) => JSON.parse(readFileSync(path.join(root, job, 'result.json'), 'utf8'));
  write('central/repo/land-pr/evals.json', JSON.stringify({ evals: [{ name: 'merge', prompt: 'Land PR 7.', expectations: ['Waits for CI'] }, { name: 'rebase', prompt: 'Rebase PR 8.', expectations: ['Rebases'] }] }));
  main(args('w1'), { log: () => {}, spawn: fakeRunner().spawn, exec, now: () => t0 });
  writeFileSync(path.join(root, 'b1.json'), readFileSync(path.join(root, 'w1/result.json')));
  write('central/repo/land-pr/evals.json', JSON.stringify({ evals: [{ name: 'merge', prompt: 'Land PR 7.', expectations: ['Waits for CI'] }, { name: 'rebase', prompt: 'Rebase PR 8 onto main.', expectations: ['Rebases'] }] }));
  const partly = fakeRunner({ 'land-pr--rebase': 0.5 });
  const t1 = new Date(t0.getTime() + 7 * day);
  main(args('w2', '--baseline', path.join(root, 'b1.json')), { log: () => {}, spawn: partly.spawn, exec, now: () => t1 });
  assert.deepEqual(partly.calls, [['land-pr--rebase']], 'only the case whose spec changed goes into the wrapper');
  const w2 = read('w2');
  assert.deepEqual(w2.data.cases.map((c) => [c.case, c.carried, c.runAt]), [['merge', true, iso(t0)], ['rebase', false, iso(t1)]]);
  assert.match(w2.report, /- Cases: 1 run \/ 1 carried \/ 2 total/);
  assert.match(w2.report, /\| land-pr \| 2 \| 1 \| 0\.75 \| 2\/2 \| land-pr--rebase\/criteria \| 0 \|/, 'the row combines fresh and carried cases');
  assert.deepEqual(w2.data.baseline.regressions.map((c) => c.cases), [['rebase']]);
  writeFileSync(path.join(root, 'b2.json'), readFileSync(path.join(root, 'w2/result.json')));
  const full = fakeRunner();
  main(args('w3', '--baseline', path.join(root, 'b2.json'), '--no-carry'), { log: () => {}, spawn: full.spawn, exec, now: () => t1 });
  assert.deepEqual(full.calls, [['land-pr--merge', 'land-pr--rebase']], '--no-carry re-runs everything');
  const stale = fakeRunner();
  main(args('w4', '--baseline', path.join(root, 'b2.json')), { log: () => {}, spawn: stale.spawn, exec, now: () => new Date(t0.getTime() + 29 * day) });
  assert.deepEqual(stale.calls, [['land-pr--merge']], 'a result older than the default 28 days is re-run');
  assert.deepEqual(read('w4').data.cases.map((c) => c.carried), [false, true]);
  const narrow = fakeRunner();
  main(args('w5', '--baseline', path.join(root, 'b2.json'), '--max-age', '1'), { log: () => {}, spawn: narrow.spawn, exec, now: () => new Date(t1.getTime() + 2 * day) });
  assert.deepEqual(narrow.calls, [['land-pr--merge', 'land-pr--rebase']]);
  assert.equal(parseArgs(['--max-age', '7']).maxAgeDays, 7);
  assert.equal(parseArgs([]).maxAgeDays, 28);
  assert.throws(() => parseArgs(['--max-age', 'soon']), /--max-age/);
  assert.equal(parseArgs(['--no-carry']).carry, false);
});

test('--cache keeps one record per experiment key so workstation runs carry forward without a baseline', (t) => {
  const { root } = fixture(t);
  const cache = path.join(root, 'cache');
  const args = (job, ...extra) => ['--root', path.join(root, 'repo'), '--skill', 'oncall', '--out', path.join(root, `out-${job}`), '--json', ...extra];
  const first = fakeRunner({ 'oncall--memory-alert': 0.5 });
  main(args('a', '--cache', cache), { log: () => {}, spawn: first.spawn, exec });
  const files = readdirSync(cache).sort();
  assert.equal(files.length, 2);
  for (const file of files) {
    assert.match(file, /^[0-9a-f]{32}\.json$/);
    const record = JSON.parse(readFileSync(path.join(cache, file), 'utf8'));
    assert.equal(`${record.key}.json`, file);
    assert.deepEqual(Object.keys(record), ['skill', 'case', 'key', 'score', 'fired', 'graders', 'runAt', 'carried']);
  }
  const logs = [];
  const second = fakeRunner();
  assert.equal(main(args('b', '--cache', cache), { log: (m) => logs.push(m), spawn: second.spawn, exec }), 0);
  assert.equal(second.calls.length, 0, 'the cache alone carries every case');
  assert.deepEqual(JSON.parse(logs[0]).cases, { run: 0, carried: 2, total: 2 });
  const offByDefault = fakeRunner();
  main(args('c'), { log: () => {}, spawn: offByDefault.spawn, exec });
  assert.equal(offByDefault.calls.length, 1, 'the cache is off by default');
  writeFileSync(path.join(cache, files[0]), '{broken');
  const repaired = fakeRunner();
  main(args('d', '--cache', cache), { log: () => {}, spawn: repaired.spawn, exec });
  assert.equal(repaired.calls[0].length, 1, 'an unreadable cache entry just re-runs its case');
  assert.equal(JSON.parse(readFileSync(path.join(cache, files[0]), 'utf8')).key, files[0].replace('.json', ''), 'and is rewritten');
  assert.equal(parseArgs(['--cache', '--json']).cache, defaultCacheDir());
  assert.equal(parseArgs(['--cache', 'here']).cache, path.resolve('here'));
  assert.equal(parseArgs([]).cache, null);
  assert.equal(defaultCacheDir({ XDG_CACHE_HOME: '/x' }), '/x/repo-skill-evals');
  assert.match(defaultCacheDir({}), /\.cache\/repo-skill-evals$/);
});

test('result.json data for 200 cases stays under the 48 KiB baseline bound', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'skill-evals-size-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Fleet skill names average about 15 characters and case names about 20 (for example `change-reconciliation-machinery`).
  const skills = Array.from({ length: 40 }, (_, i) => `fleet-skill-${String(i).padStart(3, '0')}`);
  const records = Array.from({ length: 200 }, (_, i) => ({
    skill: skills[i % 40], case: `realistic-case-${String(i).padStart(3, '0')}`, key: createKey(i), score: i % 3 ? 1 : 0.5, fired: i % 7 !== 0,
    graders: [{ name: 'criteria', passed: i % 3 !== 0 }], runAt: '2026-11-04T16:30:11Z', carried: i % 2 === 0,
  }));
  const manifest = { skills: skills.map((name) => ({ name, evals: `/work/repo/.agents/skills/${name}/evals/evals.json`, manualOnly: false })), cases: records.map((r) => ({ name: `${r.skill}--${r.case}`, skill: r.skill })) };
  const results = { cases: records.map((r) => ({ name: `${r.skill}--${r.case}`, aggregates: { score: r.score }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: r.fired }, ...r.graders] }] } })) };
  const rows = summarize(results, manifest);
  // A bad week: a tenth of the fresh cases regress.
  const baseline = { skills: rows, cases: records.map((r, i) => ({ ...r, score: i % 20 === 1 ? r.score + 0.5 : r.score })) };
  const comparison = compareBaseline(rows, baseline, records);
  const result = writeReport(dir, { options: { roots: [dir] }, rows, results, manifest, run: { status: 1 }, comparison, exec, records, counts: { run: 100, carried: 100, total: 200 } });
  assert.equal(result.data.cases.length, 200);
  const bytes = Buffer.byteLength(JSON.stringify(result.data));
  assert.ok(bytes < 48 * 1024, `data is ${bytes} bytes`);
});
const createKey = (i) => i.toString(16).padStart(32, '0');

test('failed skill runs auto-upload and consult matching evidence from another host store', { skip: spawnSync('rclone', ['version']).status !== 0 }, t => {
  const { root } = fixture(t);
  const remote = path.join(root, 'remote'); mkdirSync(remote);
  process.env.EVAL_HISTORY_REMOTE = `:local:${remote}`;
  const originalRclone = process.env.EVAL_HISTORY_RCLONE_CONFIG;
  const config = path.join(root, 'rclone.conf'); writeFileSync(config, '');
  process.env.EVAL_HISTORY_RCLONE_CONFIG = config;
  t.after(() => { if (originalRclone === undefined) delete process.env.EVAL_HISTORY_RCLONE_CONFIG; else process.env.EVAL_HISTORY_RCLONE_CONFIG = originalRclone; });
  const outputs = [], warnings = [];
  const spawn = (cmd, args) => {
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ cases: [] }));
    return { status: 1, stdout: '' };
  };
  const run = () => main(['--root', path.join(root, 'repo'), '--skill', 'oncall', '--json'], { spawn, log: s => outputs.push(JSON.parse(s)), warn: s => warnings.push(s) });
  assert.equal(run(), 1);
  const first = outputs[0].history.id;
  assert.equal(JSON.parse(readFileSync(path.join(remote, 'runs', first, 'record.json'))).status, 'failed');
  process.env.EVAL_HISTORY_DIR = path.join(root, 'second-host-history');
  assert.equal(run(), 1);
  assert.deepEqual(outputs[1].history.previous, [first]);
  assert.match(warnings[0], /recent matching/);
});

// Public process boundary: another harness consumes neutral cases, without
// implementing Claude's plugin CLI or Codex's app-server protocol. CI acts on
// these tests before publishing the generic adapter interface.
function externalHarness(t, mode = 'complete') {
  const f = fixture(t);
  const executable = path.join(f.root, 'fixture-harness');
  writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const mode = ${JSON.stringify(mode)}, schema = 'repo-skill-evals.adapter/v1';
const capabilities = ['context.isolated','skill.load','file.read','file.glob','file.grep','criteria.grade','budget.usd'];
const version = process.argv.includes('--new-version') ? '2' : '1';
if (process.argv[2] === '--describe') {
 console.log(JSON.stringify({schema,harness:'fixture',version,model:'fixture-model',judgeModel:'fixture-judge',capabilities:mode==='unsupported'?['skill.load']:capabilities}));
 process.exit(0);
}
const request = JSON.parse(fs.readFileSync(process.argv[2]));
const resultFile = process.argv[3], root = path.dirname(resultFile);
fs.writeFileSync(path.join(root,'adapter-entered'),'yes');
assert.equal(request.schema,schema);
assert.equal(request.harness,'fixture');
assert.equal(request.plugin,undefined);
assert.equal(request.cases[0].graders,undefined);
for (const skill of request.skills) assert.ok(skill.directory.startsWith(root+path.sep));
for (const c of request.cases) {
 assert.equal(c.prompt.startsWith('/handoff'),false);
 if (c.skill==='handoff') assert.equal(c.invocation,'explicit');
 if (c.resources) assert.match(fs.readFileSync(path.join(c.resources,'probe.log'),'utf8'),/probe failed/);
}
const cases = request.cases.map(c => ({id:c.id,runs:Array.from({length:c.runs},(_,i)=>{
 const tracePath=c.id+'-'+i+'.trace.jsonl';
 const trace=[...(mode==='no-load'?[]:[{type:'skill.loaded',skill:c.skill}]),{type:'response',text:'Check probe.service logs first.'},...(mode==='no-judge'?[]:[{type:'criteria.judged',model:'fixture-judge',passed:mode!=='grade-fail'}])];
 fs.writeFileSync(path.join(root,tracePath),trace.map(e=>JSON.stringify(e)).join('\\n')+'\\n');
 return {tracePath:mode==='outside-trace'?'../outside.jsonl':tracePath,criteriaPassed:mode!=='grade-fail'};
})}));
if(mode==='partial') cases.pop();
if(mode==='duplicate') cases.push(cases[0]);
fs.writeFileSync(resultFile,JSON.stringify({schema,harness:'fixture',adapterVersion:request.adapter.version,model:mode==='wrong-model'?'different-model':'fixture-model',judgeModel:'fixture-judge',costUsd:null,durationSeconds:0.01,cases}));
if(mode==='outside-result'){const other=path.join(root,'..','outside-result.json');fs.renameSync(resultFile,other);fs.symlinkSync(other,resultFile);}
`);
  chmodSync(executable, 0o700);
  const invoke = (name = 'out', extra = []) => {
    const out = path.join(f.root, name), report = path.join(f.root, `${name}-report`);
    const result = spawnSync(process.execPath, [script, '--runner', 'fixture', '--adapter', executable, '--root', path.join(f.root, 'repo'), '--skill', 'oncall', '--skill', 'handoff', '--json', '--out', out, '--report', report, ...extra], { encoding: 'utf8' });
    return { ...result, out, report, summary: result.stdout.trim() ? JSON.parse(result.stdout) : null };
  };
  return { ...f, executable, invoke };
}

test('a third harness executes unchanged shared evals through the neutral process contract', t => {
  const f = externalHarness(t);
  appendFileSync(path.join(f.root, 'repo/.agents/skills/oncall/SKILL.md'), 'Consult land-pr.\n');
  const r = f.invoke('first', ['--', '--max-cost-usd', '12']);
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(readFileSync(path.join(r.report, 'result.json')));
  assert.equal(report.complete, true);
  assert.equal(report.data.runner, 'fixture');
  assert.equal(report.data.model, 'fixture-model');
  assert.equal(report.data.judgeModel, 'fixture-judge');
  assert.equal(report.data.costUsd, null, 'unknown cost stays unknown');
  assert.equal(report.data.adapter.version, '1');
  assert.equal(report.data.casesTotal, 4);
  assert.equal(report.data.casesPassed, 4);
  const request = JSON.parse(readFileSync(path.join(r.out, 'adapter-request.json')));
  assert.deepEqual(request.skills.map(s => s.name), ['handoff', 'land-pr', 'oncall']);
  assert.equal(request.cases.find(c => c.skill === 'handoff').prompt, 'Write the handoff.');
  assert.deepEqual(request.arguments, ['--max-cost-usd', '12']);
  assert.equal(request.budgetUsd, 12);
  assert.equal(request.cases.find(c => c.skill === 'oncall').tools[0].capability, 'skill.load');
  const history = readRun(r.summary.history.store, r.summary.history.id);
  assert.ok(history.artifacts.some(a => a.source.endsWith('adapter-result.json')));
});

test('missing adapter cases remain partial and unscored instead of passing a shorter suite', t => {
  const r = externalHarness(t, 'partial').invoke();
  assert.equal(r.status, 2, r.stderr);
  const report = JSON.parse(readFileSync(path.join(r.report, 'result.json')));
  assert.equal(report.complete, false);
  assert.equal(report.data.partial, true);
  assert.equal(report.data.casesTotal, 4);
  assert.match(report.data.partialReason, /omitted/);
  assert.equal(report.data.cases.length, 3, 'omitted case has no reusable score');
});

test('adapter trigger scores require observed skill loading, not a claimed rubric pass', t => {
  const r = externalHarness(t, 'no-load').invoke();
  assert.equal(r.status, 1, r.stderr);
  const report = JSON.parse(readFileSync(path.join(r.report, 'result.json')));
  assert.equal(report.complete, true);
  assert.equal(report.data.partial, false);
  assert.equal(report.data.skills.find(s => s.skill === 'oncall').fired, 0);
  assert.equal(report.data.casesPassed, 2, 'explicit-only cases are graded on behavior');
});

test('adapter rubric failures remain real failures', t => {
  const r = externalHarness(t, 'grade-fail').invoke();
  assert.equal(r.status, 1, r.stderr);
  const report = JSON.parse(readFileSync(path.join(r.report, 'result.json')));
  assert.equal(report.complete, true);
  assert.equal(report.data.casesPassed, 0);
  assert.equal(report.data.partial, false);
});

test('unscored run errors keep exit 1 reports incomplete so broken cases are not baselined', t => {
  const { root } = fixture(t);
  const spawn = (cmd, args) => {
    writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({
      cases: [
        { name: 'oncall--eval-1', aggregates: { score: 1 }, arms: { with: [{ graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] }] } },
        { name: 'oncall--memory-alert', aggregates: { score: 0 }, arms: { with: [{ error: 'Judge request timed out', graders: [] }] } },
      ],
    }));
    return { status: 1, stdout: '' };
  };
  assert.equal(main(['--root', path.join(root, 'repo'), '--skill', 'oncall', '--out', path.join(root, 'out-err'), '--report', path.join(root, 'job-err'), '--json'], { log: () => {}, spawn, exec }), 1);
  const report = JSON.parse(readFileSync(path.join(root, 'job-err/result.json'), 'utf8'));
  assert.equal(report.complete, false);
  assert.equal(report.data.cases.length, 1);
  assert.equal(report.data.casesTotal, 2);
});

test('unsupported adapter capabilities fail before evaluation starts', t => {
  const f = externalHarness(t, 'unsupported');
  const r = f.invoke();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not support required capabilities/);
  assert.equal(existsSync(path.join(r.out, 'adapter-entered')), false);
});

test('adapter identity and evidence cannot silently change or escape the snapshot', t => {
  for (const mode of ['wrong-model', 'duplicate', 'outside-trace', 'outside-result', 'no-judge']) {
    const r = externalHarness(t, mode).invoke();
    assert.notEqual(r.status, 0, mode);
    if (mode === 'outside-trace' || mode === 'no-judge') {
      assert.equal(r.status, 2);
      assert.equal(JSON.parse(readFileSync(path.join(r.report, 'result.json'))).data.cases.length, 0);
    } else assert.match(r.stderr, mode === 'wrong-model' ? /models differ/ : mode === 'outside-result' ? /result must stay inside/ : /unknown or duplicate/);
  }
});

test('adapter changes cannot reuse scores from another adapter version', t => {
  const f = externalHarness(t);
  const first = f.invoke('first');
  assert.equal(first.status, 0, first.stderr);
  const second = f.invoke('second', ['--baseline', path.join(first.report, 'result.json'), '--', '--new-version']);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.summary.cases.carried, 0);
  assert.equal(second.summary.cases.run, 4);
});

test('unchanged adapter baselines skip inference and preserve harness and judge provenance', t => {
  const f = externalHarness(t);
  const first = f.invoke('first');
  assert.equal(first.status, 0, first.stderr);
  const second = f.invoke('second', ['--baseline', path.join(first.report, 'result.json')]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.summary.cases.carried, 4);
  assert.equal(existsSync(path.join(second.out, 'adapter-entered')), false);
  const report = JSON.parse(readFileSync(path.join(second.report, 'result.json')));
  assert.equal(report.data.adapter.version, '1');
  assert.equal(report.data.model, 'fixture-model');
  assert.equal(report.data.judgeModel, 'fixture-judge');
});

test('portable execution settings retain legacy eval definitions and reject conflicting transports', t => {
  const f = fixture(t);
  const file = path.join(f.root, 'portable.json');
  writeFileSync(file, JSON.stringify({evals:[{prompt:'Read the fixture.',execution:{max_turns:2,allowed_tools:['Read']}}]}));
  assert.deepEqual(loadEntries(file)[0].options, {max_turns:2,allowed_tools:['Read']});
  writeFileSync(file, JSON.stringify({evals:[{prompt:'x',execution:{runner:'shell'}}]}));
  assert.throws(() => loadEntries(file), /unsupported option runner/);
  writeFileSync(file, JSON.stringify({evals:[{prompt:'x',execution:{},plugin_eval:{}}]}));
  assert.throws(() => loadEntries(file), /not both/);
});

test('provider errors remain unscored even when a native runner supplies aggregate zero', () => {
 const rows = summarize({cases:[{name:'one',aggregates:{score:0},arms:{with:[{error:'monthly spend limit',graders:[]}]}}]}, {skills:[{name:'test',cases:1}],cases:[{name:'one',skill:'test'}]});
 assert.equal(rows[0].score,null);assert.equal(rows[0].errors,1);
});

test('a stock-runner quota stop becomes the provider-limit partial reason', () => {
  const run = (error) => ({ partial: true, partialReason: 'runner error', cases: [{ name: 'a', arms: { with: [{ error }] } }] });
  assert.equal(markProviderLimit(run("You've hit your weekly limit · resets 3pm")).partialReason, 'provider-limit');
  assert.equal(markProviderLimit(run('Credit balance is too low')).partialReason, 'provider-limit');
  assert.equal(markProviderLimit(run('API Error: 529 overloaded')).partialReason, 'runner error');
  assert.equal(markProviderLimit(run('Eval tool-call limit exceeded')).partialReason, 'runner error');
  const complete = { partial: false, cases: [{ name: 'a', arms: { with: [{ error: 'usage limit' }] } }] };
  assert.equal(markProviderLimit(complete), complete);
});

test('repeat runs report pass@1, pass@k and pass^k per skill, and records keep the pass count', () => {
  const ok = { graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: true }] };
  const bad = { graders: [{ name: 'skill-fired', passed: true }, { name: 'criteria', passed: false }] };
  const manifest = { skills: [{ name: 'triage', cases: 2 }], cases: [{ name: 'triage--a', skill: 'triage' }, { name: 'triage--b', skill: 'triage' }] };
  const results = { cases: [
    { name: 'triage--a', aggregates: { score: 1 / 3 + 0.5 }, arms: { with: [ok, bad, bad] } },
    { name: 'triage--b', aggregates: { score: 1 }, arms: { with: [ok, ok, ok] } },
  ] };
  const [row] = summarize(results, manifest);
  assert.equal(row.k, 3);
  assert.equal(row.passes, 4);
  assert.equal(row.passAt1, 0.67); // 4 of 6 runs
  assert.equal(row.passAtK, 1); // both cases passed at least once
  assert.equal(row.passHatK, 0.5); // only triage--b passed every run
  assert.ok(!('lift' in row), 'lift is absent when no without-skill arm ran');
  assert.match(renderTable([row]), /^triage\s+2\s+\S+\s+6\/6\s+0\.67\s+1\s+0\.5\s/m);
  const record = caseRecord(results.cases[0], { skill: 'triage', slug: 'a', key: 'k1', manualOnly: false }, '2026-11-14T00:00:00Z');
  assert.equal(record.runs, 3);
  assert.equal(record.passes, 1);
  // A carried record keeps its pass count, so pass@k survives carry-forward.
  const carried = carryForward([{ skill: 'triage', slug: 'a', key: 'k1', manualOnly: false }], [[record]], new Date('2026-11-15T00:00:00Z'), 28).get('k1');
  assert.equal(carried.passes, 1);
  const [again] = summarize({ cases: [carriedResult(carried)] }, { skills: [{ name: 'triage' }], cases: [{ name: 'triage--a', skill: 'triage' }] });
  assert.deepEqual([again.passes, again.passAtK, again.passHatK], [1, 1, 0]);
});

test('a with-without ablation reports the skill lift and its own experiment key', () => {
  const fired = { name: 'skill-fired', passed: true };
  const manifest = { skills: [{ name: 'triage', cases: 2 }], cases: [{ name: 'triage--a', skill: 'triage' }, { name: 'triage--b', skill: 'triage' }] };
  const results = { cases: [
    // Engine shape: the without arm has no skill-fired grader and a computed withoutScore.
    { name: 'triage--a', aggregates: { score: 1, withoutScore: 0 }, arms: { with: [{ graders: [fired, { name: 'criteria', passed: true }] }], without: [{ graders: [{ name: 'criteria', passed: false }] }] } },
    // claude plugin eval shape: the without arm still reports skill-fired, which is ignored.
    { name: 'triage--b', aggregates: { score: 1 }, arms: { with: [{ graders: [fired, { name: 'criteria', passed: true }] }], without: [{ graders: [{ name: 'skill-fired', passed: false }, { name: 'criteria', passed: true }] }] } },
  ] };
  assert.equal(withoutScore(results.cases[1]), 1);
  assert.equal(withoutScore({ aggregates: { score: 0, scoreWithout: 0.25 }, arms: { without: [{ graders: [{ name: 'skill-fired', passed: false }, { name: 'criteria', passed: true }] }] } }), 1, 'claude\'s scoreWithout counts skill-fired, so the judged graders score the arm');
  const [row] = summarize(results, manifest);
  assert.equal(row.withoutScore, 0.5);
  assert.equal(row.lift, 0.5);
  assert.match(renderTable([row]), /without\s+lift/);
  const record = caseRecord(results.cases[0], { skill: 'triage', slug: 'a', key: 'k', manualOnly: false }, '2026-11-14T00:00:00Z');
  assert.equal(record.withoutScore, 0);
  assert.equal(record.withScore, 1);
  // An errored without-skill run leaves the case unrecorded so it runs again.
  assert.equal(caseRecord({ ...results.cases[1], aggregates: { score: 1 }, arms: { ...results.cases[1].arms, without: [{ error: 'boom', graders: [] }] } }, { skill: 'triage', slug: 'b', key: 'k', manualOnly: false }, '2026-11-14T00:00:00Z'), null);
  assert.equal(ablationOf(['--model', 'm', '--ablation', 'with-without']), 'with-without');
  assert.equal(ablationOf(['--ablation=none']), 'none');
  assert.equal(ablationOf([]), 'none');
  const base = { skill: [], spec: {}, fixtures: [], model: 'm', toolsVersion: '1' };
  assert.equal(experimentKey({ ...base, ablation: 'none' }), experimentKey(base), 'existing keys stay valid');
  assert.notEqual(experimentKey({ ...base, ablation: 'with-without' }), experimentKey(base), 'a with-only result cannot satisfy a lift request');
});

test('lift compares judged graders only, so a skill that fires without improving the answer has no lift', () => {
  // The labels regression: the skill fired in every with-skill run, the criteria failed in every run of both arms.
  const fired = { name: 'skill-fired', passed: true }, failed = { name: 'criteria', passed: false };
  const manifest = { skills: [{ name: 'triage', cases: 1 }], cases: [{ name: 'triage--a', skill: 'triage' }] };
  const engine = { name: 'triage--a', aggregates: { score: 0.5, withoutScore: 0 }, arms: { with: Array(3).fill({ graders: [fired, failed] }), without: Array(3).fill({ graders: [failed] }) } };
  // claude plugin eval shape: the without arm reports skill-fired failing, and its scoreWithout counts it.
  const claude = { name: 'triage--a', aggregates: { score: 0.5, scoreWithout: 0 }, arms: { with: Array(3).fill({ graders: [fired, failed] }), without: Array(3).fill({ graders: [{ name: 'skill-fired', passed: false }, failed] }) } };
  for (const c of [engine, claude]) {
    const [row] = summarize({ cases: [c] }, manifest);
    assert.deepEqual([row.score, row.withScore, row.withoutScore, row.lift], [0.5, 0, 0, 0]);
    const record = caseRecord(c, { skill: 'triage', slug: 'a', key: 'k', manualOnly: false }, '2026-11-14T00:00:00Z');
    assert.deepEqual([record.score, record.withScore, record.withoutScore], [0.5, 0, 0]);
    // The judged pair survives carry-forward.
    const carried = carryForward([{ skill: 'triage', slug: 'a', key: 'k', manualOnly: false }], [[record]], new Date('2026-11-15T00:00:00Z'), 28).get('k');
    const [again] = summarize({ cases: [carriedResult(carried)] }, manifest);
    assert.deepEqual([again.withScore, again.withoutScore, again.lift], [0, 0, 0]);
  }
  // A carried record from before the judged pair has no lift rather than a mismatched one.
  const legacy = carryForward([{ skill: 'triage', slug: 'a', key: 'k', manualOnly: false }], [[{ skill: 'triage', case: 'a', key: 'k', score: 0.5, fired: true, graders: [{ name: 'criteria', passed: false }], runAt: '2026-11-14T00:00:00Z', withoutScore: 0 }]], new Date('2026-11-15T00:00:00Z'), 28).get('k');
  assert.ok(!('lift' in summarize({ cases: [carriedResult(legacy)] }, manifest)[0]));
  // A trigger-only case has nothing judged, so it records without a lift instead of rerunning forever.
  const triggerOnly = { name: 'triage--a', aggregates: { score: 1 }, arms: { with: [{ graders: [fired] }], without: [{ graders: [] }] } };
  const rec = caseRecord(triggerOnly, { skill: 'triage', slug: 'a', key: 'k', manualOnly: false }, '2026-11-14T00:00:00Z');
  assert.ok(rec && !('withoutScore' in rec));
});

test('correction drafts keep only the relevant user turns, private and outside the suite', t => {
  const { root, write } = fixture(t);
  const events = [
    { kind: 'text', role: 'user', text: 'How do I sync?' },
    { kind: 'tool', role: 'user', text: 'secret tool output' },
    { kind: 'text', role: 'assistant', text: 'secret answer' },
    { kind: 'text', role: 'user', text: 'No, preserve local edits.' },
  ];
  write('session.json', JSON.stringify({ events: [...events, ...events] }));
  const out = path.join(root, 'draft.json');
  const args = ['candidates', '--session', path.join(root, 'session.json'), '--skill', 'oncall', '--out', out];
  const log = line => assert.doesNotMatch(line, /secret|sync|preserve/);
  assert.equal(main(args, { log }), 0);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(readFileSync(out, 'utf8').includes('secret'), false);
  const entries = loadEntries(out);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].prompt, events[0].text);
  assert.deepEqual(entries[0].checks, [events[3].text]);
  assert.throws(() => main(args), /EEXIST/);
  write('session.json', JSON.stringify({ messages: [events[0], events[2], { role: 'user', text: 'Use the helper.' }] }));
  args[args.length - 1] += '.second';
  assert.throws(() => main(args), /No matching/);
  assert.equal(main([...args, '--correction', '2'], { log }), 0);
  write('session.json', JSON.stringify({ events: [...events.slice(0, 3), { kind: 'elision' }, events[3]] }));
  assert.throws(() => main(args), /No matching/);
  write('session.json', 'not JSON secret');
  assert.throws(() => main(args), e => !e.message.includes('secret'));
});

test('Harbor export isolates executable cases and refuses template links, traversal and overwrites', t => {
  const { root, write } = fixture(t);
  const source = path.join(root, 'evals.json'), out = path.join(root, 'tasks');
  const suite = { evals: [], harbor: [{ name: 'one', prompt: 'Make a worktree.' }] };
  write('evals.json', JSON.stringify(suite));
  for (const file of ['task.toml', 'environment/Dockerfile', 'solution/solve.sh', 'tests/test.sh', 'environment/private']) write('harbor/one/' + file, file);
  const args = ['harbor', '--evals', source, '--out', out];
  assert.deepEqual(loadEntries(source), []);
  assert.equal(main(args, { log() {} }), 0);
  assert.equal(readFileSync(path.join(out, 'one/instruction.md'), 'utf8'), 'Make a worktree.\n');
  assert.equal(existsSync(path.join(out, 'one/environment/private')), false);
  assert.throws(() => main(args), /EEXIST/);
  args[args.length - 1] += '.other';
  const tests = path.join(root, 'harbor/one/tests/test.sh');
  rmSync(tests);
  symlinkSync(source, tests);
  assert.throws(() => main(args), /Invalid Harbor template/);
  suite.harbor[0].name = '../outside';
  write('evals.json', JSON.stringify(suite));
  assert.throws(() => main(args), /Invalid or duplicate/);
});

test('literal grades escape regexes, override the expected-output fallback and change cache identity', t => {
  const { root, write } = fixture(t);
  const file = path.join(root, 'suite.json');
  const skill = { name: 'probe', dir: path.join(root, 'repo/skills/plain') };
  function entry(response_checks) {
    write('suite.json', JSON.stringify({ evals: [{ prompt: 'Check logs', expected_output: 'descriptive', response_checks }] }));
    return loadEntries(file)[0];
  }
  const first = entry([{ contains: 'probe.service [x]+' }]);
  const spec = buildCase(skill, first, {});
  assert.deepEqual(spec.graders.map(g => g.type), ['tool_used', 'regex']);
  assert.equal(spec.graders[1].target, 'last_message');
  assert.match('probe.service [x]+', new RegExp(spec.graders[1].pattern));
  assert.doesNotMatch('probe-service xxx', new RegExp(spec.graders[1].pattern));
  assert.equal(buildCase(skill, first, { triggerOnly: true }).graders.length, 1);
  const key = e => planCases([{ ...skill, entries: [e] }], {}, {})[0].key;
  assert.notEqual(key(first), key(entry([{ not_contains: 'probe.service [x]+' }])));
  for (const invalid of [null, {}, [null], [{ contains: ' ' }], [{ contains: 'x', extra: true }], [{ regex: '.*' }]]) {
    assert.throws(() => entry(invalid), /response_checks/);
  }
});

test('adapter grades the actual response locally alongside the remote rubric', t => {
  const f = externalHarness(t);
  f.write('repo/.agents/skills/oncall/evals/evals.json', JSON.stringify({ evals: [{
    prompt: 'What now?', assertions: ['Mentions logs'], response_checks: [{ contains: 'probe.service' }, { not_contains: 'logs' }],
  }] }));
  const r = f.invoke();
  assert.equal(r.status, 1, r.stderr);
  const result = JSON.parse(readFileSync(path.join(r.out, 'results.json')));
  const grades = result.cases.find(c => c.name.startsWith('oncall--')).arms.with[0].graders;
  assert.deepEqual(grades.map(g => g.passed), [true, true, false, true]);
});

test('weekly discovery follows cursors and returns only safe, deduplicated review references', async t => {
  const { discover } = await import('./skill-evals-discover.mjs');
  const { root } = fixture(t);
  const out = path.join(root, 'drafts.json'), now = Date.parse('2026-12-20T12:00:00Z');
  const item = id => ({ id: 'conversation:' + id, updated_at: new Date(now).toISOString() });
  const transcript = [
    { role: 'user', content: 'older request' },
    { role: 'assistant', content: 'older answer', timestamp: '2026-11-02' },
    { role: 'user', content: 'No, outside window', timestamp: '2026-11-03' },
    { role: 'user', content: 'private git request', timestamp: '2026-12-13T11:59:58Z' },
    { role: 'action', content: 'sensitive command', timestamp: '2026-12-13T11:59:58Z' },
    { role: 'assistant', content: 'sensitive answer', timestamp: '2026-12-13T11:59:59Z' },
    { role: 'user', content: 'No, preserve private staged files', timestamp: '2026-12-13T12:00:00' },
  ].map(e => JSON.stringify(e)).join('\n');
  const reads = [], output = [];
  const client = { async get(url, opts) {
    if (url !== '/documents') {
      reads.push(url);
      return { original_text: transcript };
    }
    if (opts.query.cursor === 'next') return { items: [item(1), item(2)], next_cursor: null };
    return { items: [
      item(1), { ...item(3), document_metadata: { lcars_run_id: 'fleet' } },
    ], next_cursor: 'next' };
  } };
  const run = args => discover(args, { log: report => output.push(report), client, now });
  await run([]);
  assert.deepEqual(reads, ['/documents/conversation%3A1', '/documents/conversation%3A2']);
  assert.equal(existsSync(out), false);
  await run(['--days', '30', '--out', out]);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  const draft = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(draft.evals.length, 1);
  assert.equal(draft.evals[0].prompt, 'private git request');
  assert.ok(output.every(s => s.includes(draft.evals[0].name + ' (checkout)')));
  assert.doesNotMatch(output.join(''), /sensitive|private|conversation:/);
  assert.doesNotMatch(JSON.stringify(draft), /sensitive answer/);
  await assert.rejects(run(['--out', out]), /EEXIST/);
});

test('discovery distinguishes idle from incomplete and never leaks a failed response', async t => {
  const { discover } = await import('./skill-evals-discover.mjs');
  const { root } = fixture(t);
  const out = path.join(root, 'draft.json');
  const now = Date.now(), item = { id: 'conversation:a', updated_at: new Date(now).toISOString() };
  const run = (page, text) => discover(['--out', out], { now, client: {
    async get(url) {
      if (url === '/documents') return page;
      if (!text) throw Error('sensitive upstream error');
      return { original_text: text };
    },
  }, log() {} });
  const page = { items: [item], next_cursor: null };
  await assert.rejects(run(page), { message: 'Incomplete conversation retrieval. No drafts published.' });
  await assert.rejects(run(page, 'private malformed JSON'), /unreadable 1/);
  await assert.rejects(run(page, '{"role":"human","content":"private","timestamp":"2026-12-13T12:00:00Z"}'), /unreadable 1/);
  await assert.rejects(run(page, '{"role":"user","content":"invalid timestamp","timestamp":"bad"}'), /unreadable 1/);
  await assert.rejects(run({ ...page, items: [{ ...item, text_length: 3000000 }] }), /oversized 1/);
  await assert.rejects(run({ ...page, next_cursor: 'repeat' }, '{"role":"user","content":"test"}'), /Incomplete/);
  assert.equal(existsSync(out), false);
  await run({ ...page, items: [{ ...item, updated_at: '2020-01-01T00:00:00Z' }] });
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).evals, []);
});
