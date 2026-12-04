import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { shardSkills } from './skill-evals-job.mjs';

const source = fileURLToPath(new URL('./skill-evals-job.mjs', import.meta.url));

// The job runs the sibling skill-evals.mjs, so each fixture copies the job next to a fake evaluator.
function fixture(t, { status = 1, report = true, reportStatus = status, partial = reportStatus === 2, complete = reportStatus === 0 && !partial, hangAfterReport = false, skills = [] } = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'skill-evals-job-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = path.join(directory, 'bin');
  mkdirSync(bin);
  copyFileSync(source, path.join(bin, 'skill-evals-job.mjs'));
  writeFileSync(path.join(bin, 'skill-evals.mjs'), `import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
if (argv.includes('--list')) {
  console.log(JSON.stringify({ skills: ${JSON.stringify(skills)} }));
  process.exit(0);
}
const work = path.join(process.env.TMPDIR, 'skill-evals');
fs.appendFileSync(path.join(work, 'calls'), 'called\\n');
fs.writeFileSync(path.join(work, 'arguments.json'), JSON.stringify(argv));
fs.writeFileSync(path.join(work, 'env.json'), JSON.stringify({ remote: process.env.EVAL_HISTORY_REMOTE, rcloneConfig: process.env.EVAL_HISTORY_RCLONE_CONFIG }));
if (${report}) {
  const reportDirectory = argv[argv.indexOf('--report') + 1];
  fs.mkdirSync(reportDirectory, { recursive: true });
  fs.writeFileSync(path.join(reportDirectory, 'report.md'), '# Report');
  fs.writeFileSync(path.join(reportDirectory, 'result.json'), JSON.stringify({ report: 'Original grade', complete: ${complete}, data: { exit: ${reportStatus}, partial: ${partial} } }));
}
console.log('original evaluator output');
if (${hangAfterReport}) setInterval(() => {}, 1000); else process.exit(${status});
`);
  const rclone = path.join(directory, 'garage-rclone');
  writeFileSync(rclone, '[garage]\n');
  const args = (extra = []) => [path.join(bin, 'skill-evals-job.mjs'), '--root', '.agents/skills', '--history-remote', 'garage:eval-history', '--history-rclone-config', rclone, ...extra];
  const options = { encoding: 'utf8', cwd: directory, env: { ...process.env, TMPDIR: directory } };
  return {
    directory,
    rclone,
    work: path.join(directory, 'skill-evals'),
    run: (extra) => spawnSync(process.execPath, args(extra), options),
    start: () => spawn(process.execPath, args(), { ...options, detached: true, stdio: 'ignore' }),
  };
}

const read = (file) => readFileSync(file, 'utf8');

for (const status of [0, 1, 2]) {
  test(`a repeated job keeps the first report and evaluator exit ${status}`, (t) => {
    const { work, run, rclone } = fixture(t, { status });
    mkdirSync(work);
    writeFileSync(path.join(work, 'baseline.json'), '{"skills":[]}');
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    const original = read(path.join(work, 'report/result.json'));
    assert.equal(read(path.join(work, 'report/report.md')), '# Report');
    assert.equal(run().status, 0);
    assert.equal(read(path.join(work, 'calls')), 'called\n');
    assert.equal(read(path.join(work, 'report/result.json')), original);
    assert.equal(read(path.join(work, 'invocation/exit')), `${status}\n`);
    const args = JSON.parse(read(path.join(work, 'arguments.json')));
    assert.deepEqual(args.slice(0, 2), ['--root', '.agents/skills']);
    assert.equal(args[args.indexOf('--baseline') + 1], path.join(work, 'baseline.json'));
    assert.equal(args[args.indexOf('--report') + 1], path.join(work, 'invocation/report'));
    assert.deepEqual(args.slice(args.indexOf('--') + 1), ['--ablation', 'with-without', '--max-cost-usd', '12', '-j', '2']);
    assert.deepEqual(JSON.parse(read(path.join(work, 'env.json'))), { remote: 'garage:eval-history', rcloneConfig: rclone });
  });
}

test('explicit runner options replace the defaults and suite options pass through', (t) => {
  const { work, run } = fixture(t, { status: 0 });
  assert.equal(run(['--runs', '3', '--', '--ablation', 'none']).status, 0);
  const args = JSON.parse(read(path.join(work, 'arguments.json')));
  assert.equal(args[args.indexOf('--runs') + 1], '3');
  assert.deepEqual(args.slice(args.indexOf('--') + 1), ['--ablation', 'none']);
});

test('a missing report remains a failure and never repeats evaluation', (t) => {
  const { work, run } = fixture(t, { report: false });
  assert.equal(run().status, 1);
  assert.equal(run().status, 75);
  assert.equal(read(path.join(work, 'calls')), 'called\n');
});

for (const [status, partial] of [[2, false], [0, true]]) {
  test(`a report claiming completion for exit ${status}${partial ? ' with a partial run' : ''} is rejected`, (t) => {
    const { work, run } = fixture(t, { status, reportStatus: status, partial, complete: true });
    assert.equal(run().status, 1);
    assert.throws(() => read(path.join(work, 'report/result.json')), { code: 'ENOENT' });
    assert.equal(run().status, 75);
    assert.equal(read(path.join(work, 'calls')), 'called\n');
  });
}

test('a killed evaluator stays a failure even when it wrote a report', (t) => {
  const { work, run } = fixture(t, { status: 137 });
  assert.equal(run().status, 137);
  assert.equal(run().status, 137);
  assert.equal(read(path.join(work, 'calls')), 'called\n');
});

for (const status of [1, 137]) {
  test(`a successful report cannot hide evaluator exit ${status}`, (t) => {
    const { work, run } = fixture(t, { status, reportStatus: 0 });
    const first = run();
    assert.notEqual(first.status, 0);
    assert.match(first.stderr, /original evaluator output/);
    assert.throws(() => read(path.join(work, 'report/result.json')), { code: 'ENOENT' });
    const diagnostic = read(path.join(work, 'invocation/report/result.json'));
    assert.equal(JSON.parse(diagnostic).complete, true);
    assert.notEqual(run().status, 0);
    assert.equal(read(path.join(work, 'invocation/report/result.json')), diagnostic);
    assert.equal(read(path.join(work, 'calls')), 'called\n');
  });
}

test('killing the whole job cannot publish a report before the evaluator exits', async (t) => {
  const { work, run, start } = fixture(t, { status: 0, hangAfterReport: true });
  const child = start();
  const closed = once(child, 'close');
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } });
  const staged = path.join(work, 'invocation/report/result.json');
  let diagnostic;
  for (let attempt = 0; attempt < 200 && !diagnostic; attempt++) {
    try { diagnostic = read(staged); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await setTimeout(20);
    }
  }
  assert.equal(JSON.parse(diagnostic).complete, true);
  process.kill(-child.pid, 'SIGKILL');
  const [code, signal] = await closed;
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  assert.throws(() => read(path.join(work, 'report/result.json')), { code: 'ENOENT' });
  assert.equal(run().status, 75);
  assert.equal(read(path.join(work, 'calls')), 'called\n');
});

test('an in-progress or interrupted invocation cannot start a second evaluator', (t) => {
  const { work, run } = fixture(t);
  mkdirSync(path.join(work, 'invocation'), { recursive: true });
  assert.equal(run().status, 75);
  assert.throws(() => read(path.join(work, 'calls')), { code: 'ENOENT' });
});

test('a shard scores only its balanced share of skills', (t) => {
  const skills = [{ skill: 'a', cases: 5 }, { skill: 'b', cases: 3 }, { skill: 'c', cases: 2 }, { skill: 'd', cases: 0 }];
  const { work, run } = fixture(t, { status: 0, skills });
  assert.equal(run(['--shard', '2/2']).status, 0);
  const args = JSON.parse(read(path.join(work, 'arguments.json')));
  assert.deepEqual(args.filter((_, i) => args[i - 1] === '--skill'), ['b', 'c']);
  assert.deepEqual(shardSkills(skills, { index: 1, count: 2 }), ['a']);
});

test('bad options fail before an invocation is claimed', (t) => {
  const { directory, work, run } = fixture(t, { status: 0, skills: [{ skill: 'a', cases: 1 }] });
  const invalidOptions = [
    ['--shard', '3/2'],
    ['--shard', '2/2'],
    ['--report', 'x'],
    ['--work', ''],
    ['--history-remote', ''],
    ['--history-rclone-config', ''],
    ['--history-rclone-config', directory],
    ['--history-rclone-config', path.join(directory, 'missing.conf')],
  ];
  for (const extra of invalidOptions) {
    const result = run(extra);
    assert.equal(result.status, 1, extra.join(' '));
    assert.throws(() => statSync(path.join(work, 'invocation')), { code: 'ENOENT' });
    assert.throws(() => statSync(path.join(directory, 'invocation')), { code: 'ENOENT' });
  }
});
