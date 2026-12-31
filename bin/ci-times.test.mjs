import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze, compare, isPermanentGhError, median, parseOptions, runSeries, sampleEvenly, shiftIndex, slowerPValue } from './ci-times.mjs';

const script = fileURLToPath(new URL('./ci-times.mjs', import.meta.url));
const options = { threshold: 10, minSeconds: 10 };
const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 3600_000).toISOString();
const samples = (values, offset = 0) => values.map((value, i) => ({ at: at(i + offset), sha: `sha${i + offset}`, value }));
const jitter = (base, n) => Array.from({ length: n }, (_, i) => base + ((i * 7) % 5));

test('median, sampling and shift location', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.deepEqual(sampleEvenly([1, 2], 5), [1, 2]);
  assert.deepEqual(sampleEvenly([0, 1, 2, 3, 4, 5], 3), [0, 2, 4]);
  assert.equal(shiftIndex([1, 2, 1, 2, 9, 8, 9, 8]), 4);
});

test('the rank test separates a shift from noise and from no variation', () => {
  assert.ok(slowerPValue(jitter(100, 20), jitter(120, 20)) < 0.001);
  assert.ok(slowerPValue(jitter(100, 20), jitter(100, 20)) > 0.4);
  assert.ok(slowerPValue(jitter(120, 20), jitter(100, 20)) > 0.99);
  assert.equal(slowerPValue([5, 5, 5], [5, 5, 5]), 1);
  // Exact one-sided p for complete separation of 8 and 8 is 1/12870.
  assert.ok(slowerPValue([1, 2, 3, 4, 5, 6, 7, 8], [9, 10, 11, 12, 13, 14, 15, 16]) < 0.001);
});

test('a sustained rise at the threshold regresses and names the commits around it', () => {
  const result = compare(samples(Array(20).fill(100)), samples(Array(10).fill(110), 20), options);
  assert.equal(result.verdict, 'regressed');
  assert.equal(result.deltaPercent, 10);
  assert.equal(result.shift.lastBefore.sha, 'sha19');
  assert.equal(result.shift.firstAfter.sha, 'sha20');
});

test('smaller, shorter, scarcer or chance rises do not regress', () => {
  const verdict = (before, after) => compare(samples(before), samples(after, before.length), options).verdict;
  assert.equal(verdict(Array(20).fill(100), Array(20).fill(109)), 'steady');
  assert.equal(verdict(Array(20).fill(10), Array(20).fill(19)), 'steady');
  assert.equal(verdict(Array(20).fill(100), Array(7).fill(200)), 'insufficient');
  assert.equal(verdict([50, 300, 60, 310, 55, 305, 58, 100, 100], [50, 300, 60, 310, 130, 305, 58, 120, 130]), 'noisy');
  assert.equal(verdict(Array(20).fill(200), Array(20).fill(100)), 'improved');
  assert.equal(verdict(Array(8).fill(0), Array(8).fill(60)), 'regressed');
  assert.equal(verdict([], [1]), 'new');
  assert.equal(verdict([1], []), 'gone');
});

const job = (name, { queued = 5, took = 60, conclusion = 'success', steps = [] } = {}) => ({
  name,
  conclusion,
  created_at: at(0),
  started_at: new Date(Date.parse(at(0)) + queued * 1000).toISOString(),
  completed_at: new Date(Date.parse(at(0)) + (queued + took) * 1000).toISOString(),
  steps,
});
const step = (name, took, conclusion = 'success') => ({
  name,
  conclusion,
  started_at: at(0),
  completed_at: new Date(Date.parse(at(0)) + took * 1000).toISOString(),
});

test('a run yields workflow, job, queue and step times and ignores skipped work', () => {
  const series = runSeries([
    job('build', { steps: [step('test', 20), step('test', 5), step('off', 9, 'skipped')] }),
    job('lint', { queued: 10, took: 90 }),
    job('manual', { conclusion: 'skipped', took: -1 }),
  ]);
  const value = (kind, name = '', stepName = '') => series.find((row) => row.kind === kind && row.job === name && row.step === stepName)?.value;
  assert.equal(value('workflow'), 100);
  assert.equal(value('job', 'build'), 60);
  assert.equal(value('queue', 'lint'), 10);
  assert.equal(value('step', 'build', 'test'), 25);
  assert.equal(series.some((row) => row.step === 'off' || row.job === 'manual'), false);
  assert.deepEqual(runSeries([job('manual', { conclusion: 'skipped' })]), []);
});

test('jobs sharing a name give one sample per run, the slowest', () => {
  const run = (i, took) => ({
    at: at(i),
    sha: `s${i}`,
    jobs: [job('Test', { took, steps: [step('unit', took)] }), job('Test', { queued: 9, took: took - 10, steps: [step('unit', took - 10)] })],
  });
  const rows = analyze({ before: [0, 1, 2, 3].map((i) => run(i, 30)), after: [4, 5, 6, 7].map((i) => run(i, 60)) }, options);
  for (const kind of ['job', 'step']) {
    const row = rows.find((item) => item.kind === kind);
    assert.deepEqual([row.baselineRuns, row.currentRuns, row.baselineMedian, row.currentMedian, row.verdict], [4, 4, 30, 60, 'insufficient']);
  }
  assert.equal(rows.find((row) => row.kind === 'queue').currentMedian, 9);
});

test('full-suite and short-circuit runs are separate series', () => {
  const run = (i, conclusion, took) => ({ at: at(i), sha: `s${i}`, jobs: [job('e2e', { took, steps: [step('Run [full-suite]', took, conclusion)] })] });
  const rows = analyze(
    {
      before: Array.from({ length: 10 }, (_, i) => run(i, 'skipped', 20)),
      after: Array.from({ length: 10 }, (_, i) => run(i + 10, 'success', 900)),
    },
    options,
  );
  // Only the total over every run moves with the mix.
  assert.deepEqual(rows.filter((row) => row.verdict === 'regressed').map((row) => [row.kind, row.job]), [['workflow', '']]);
  assert.deepEqual(rows.filter((row) => row.kind === 'job').map((row) => row.job).sort(), ['e2e (full suite)', 'e2e (short-circuit)']);
});

test('the total over every run still compares after the full-suite marker is removed', () => {
  const run = (i, name, took) => ({ at: at(i), sha: `s${i}`, jobs: [job('test', { took, steps: [step(name, took)] })] });
  const rows = analyze(
    {
      before: Array.from({ length: 10 }, (_, i) => run(i, 'Run [full-suite]', 400)),
      after: Array.from({ length: 10 }, (_, i) => run(i + 10, 'Run', 800)),
    },
    options,
  );
  assert.deepEqual(rows.filter((row) => row.kind === 'workflow').map((row) => [row.job, row.verdict]), [['', 'regressed'], ['(full suite)', 'gone']]);
});

test('rejects incomplete or nonsensical arguments', () => {
  assert.throws(() => parseOptions(['--workflow', 'ci.yml']), /--repo/);
  assert.throws(() => parseOptions(['--repo', 'a/b']), /--workflow/);
  assert.throws(() => parseOptions(['--repo', 'a/b', '--workflow', 'ci.yml', '--days', '0']), /--days/);
  assert.throws(() => parseOptions(['--repo', 'a/b', '--workflow', 'ci.yml', '--gap-days=-1']), /--gap-days/);
  assert.equal(parseOptions(['--repo', 'a/b', '--workflow', 'ci.yml']).gapDays, 0);
  assert.equal(parseOptions(['--repo', 'a/b', '--workflow', 'ci.yml']).threshold, 10);
});

test('classifies permanent gh errors so auth and 404 failures fail fast without retrying', () => {
  assert.equal(isPermanentGhError({ stderr: 'gh: HTTP 401 Unauthorized' }), true);
  assert.equal(isPermanentGhError({ stderr: 'gh: Not Found (HTTP 404)' }), true);
  assert.equal(isPermanentGhError({ stderr: 'HTTP 422 Unprocessable Entity' }), true);
  assert.equal(isPermanentGhError({ stderr: 'You are not logged into any GitHub hosts. Run: gh auth login' }), true);
  assert.equal(isPermanentGhError({ code: 'ENOENT', message: 'spawn gh ENOENT' }), true);
  assert.equal(isPermanentGhError({ stderr: 'gh: HTTP 502 Bad Gateway' }), false);
  assert.equal(isPermanentGhError({ stderr: 'gh: HTTP 429 Too Many Requests' }), false);
  assert.equal(isPermanentGhError({ stderr: 'gh: API rate limit exceeded (HTTP 403)' }), false);
  assert.equal(isPermanentGhError({ message: 'ETIMEDOUT' }), false);
});

test('measures through gh, skips reruns, and fails loudly when gh does', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-times-'));
  try {
    const t = Date.UTC(2026, 0, 1);
    const jobsPage1 = path.join(dir, 'jobs-p1.json');
    writeFileSync(
      jobsPage1,
      JSON.stringify({
        total_count: 101,
        jobs: Array.from({ length: 100 }, (_, i) => ({
          name: 'quick ' + i,
          conclusion: 'success',
          created_at: new Date(t).toISOString(),
          started_at: new Date(t).toISOString(),
          completed_at: new Date(t + 1000).toISOString(),
          steps: [],
        })),
      }),
    );
    const cutoff = new Date(Date.now() - 7.5 * 86400000).toISOString().slice(0, 19) + 'Z';
    const failCountFile = path.join(dir, 'fail-count');
    const sq = (value) => `'${value.replace(/'/g, `'\\''`)}'`;
    // Recent days serve slower runs than baseline days; attempt 2 is absurd.
    writeFileSync(
      path.join(dir, 'gh'),
      `#!/usr/bin/env bash
set -euo pipefail
if [[ -n "\${GH_FAIL:-}" ]]; then
  printf 'x\\n' >> ${sq(failCountFile)}
  echo 'HTTP 401' >&2
  exit 1
fi
url=$2
page=1
case "$url" in
  *'&page='*) page=\${url##*'&page='}; page=\${page%%&*} ;;
  *'?page='*) page=\${url##*'?page='}; page=\${page%%&*} ;;
esac
if [[ $url == */runs/*/jobs* ]]; then
  rest=\${url#*/runs/}
  id=\${rest%%/jobs*}
  if [[ $page == 1 ]]; then
    printf '%s\\n' "$(<${sq(jobsPage1)})"
  else
    printf '{"total_count":101,"jobs":[{"name":"build","conclusion":"success","created_at":"2026-01-01T00:00:00.000Z","started_at":"2026-01-01T00:00:00.000Z","completed_at":"2026-01-01T00:%02d:%02d.000Z","steps":[]}]}\\n' $((id / 60)) $((id % 60))
  fi
elif [[ $url == *'/runs?'* ]]; then
  if [[ $url != *event=push* ]]; then
    printf '{"total_count":0,"workflow_runs":[]}\\n'
    exit 0
  fi
  created=\${url#*created=}
  created=\${created%%&*}
  start=\${created%%..*}
  start=\${start//%3A/:}
  if [[ $start > ${sq(cutoff)} ]]; then id=200; else id=100; fi
  total=3
  if [[ -n "\${GH_CAP:-}" ]]; then total=2000; fi
  sha=cccccccccccccccccccccccccccccccccccccccc
  if [[ $page == 1 ]]; then
    printf '{"total_count":%s,"workflow_runs":[{"id":%s,"run_attempt":1,"created_at":"%s","head_sha":"%s"},{"id":99999,"run_attempt":2,"created_at":"%s","head_sha":"%s"}]}\\n' "$total" "$id" "$start" "$sha" "$start" "$sha"
  elif [[ $page == 2 ]]; then
    printf '{"total_count":%s,"workflow_runs":[{"id":%s,"run_attempt":1,"created_at":"%s","head_sha":"%s"}]}\\n' "$total" "$id" "$start" "$sha"
  else
    printf '{"total_count":%s,"workflow_runs":[]}\\n' "$total"
  fi
else
  printf '{"default_branch":"main"}\\n'
fi
`,
    );
    chmodSync(path.join(dir, 'gh'), 0o755);
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    const args = [script, '--repo', 'a/b', '--workflow', 'ci.yml', '--runs', '8'];
    const result = JSON.parse(execFileSync(process.execPath, [...args, '--json'], { env, encoding: 'utf8' }));
    const [push, pr] = result.groups;
    assert.deepEqual([push.currentRuns.found, push.baselineRuns.found, pr.series.length], [14, 56, 0]);
    const row = push.series.find((item) => item.job === 'build' && item.kind === 'job');
    const total = push.series.find((item) => item.kind === 'workflow');
    assert.deepEqual([total.baselineMedian, total.currentMedian, push.incomplete], [100, 200, false]);
    const capped = JSON.parse(execFileSync(process.execPath, [...args, '--json'], { env: { ...env, GH_CAP: '1' }, encoding: 'utf8' }));
    assert.equal(capped.groups[0].incomplete, true);
    assert.deepEqual([row.verdict, row.baselineMedian, row.currentMedian], ['regressed', 100, 200]);
    assert.equal(push.layoutChanged, false);
    assert.match(execFileSync(process.execPath, args, { env, encoding: 'utf8' }), /\| regressed \| job \| build \| 100s \| 200s \| \+100s \(100%\) \|/);
    // A gap moves only the baseline; the runs between the windows are unread.
    const gapped = JSON.parse(execFileSync(process.execPath, [...args, '--gap-days', '84', '--json'], { env, encoding: 'utf8' }));
    assert.equal(Date.parse(gapped.current.from) - Date.parse(gapped.baseline.to), 84 * 86400000);
    assert.equal(Date.parse(gapped.baseline.to) - Date.parse(gapped.baseline.from), 28 * 86400000);
    assert.deepEqual([gapped.groups[0].currentRuns.found, gapped.groups[0].baselineRuns.found], [14, 56]);
    const failed = spawnSync(process.execPath, args, { env: { ...env, GH_FAIL: '1' }, encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /HTTP 401/);
    assert.equal(failed.stdout, '');
    assert.equal(readFileSync(failCountFile, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses to publish timings when a run is missing jobs', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-times-'));
  try {
    writeFileSync(
      path.join(dir, 'gh'),
      `#!${process.execPath}
const url = new URL(process.argv[3], 'https://example.test');
const out = (value) => console.log(JSON.stringify(value));
if (url.pathname.endsWith('/jobs')) {
  // The first page promises two jobs, but the next page is empty.
  const first = (url.searchParams.get('page') ?? '1') === '1';
  out({ total_count: 2, jobs: first ? [${JSON.stringify(job('build'))}] : [] });
} else if (url.pathname.endsWith('/runs')) {
  const runs = url.searchParams.get('event') === 'push' ? [{ id: 42, run_attempt: 1, created_at: '${at(0)}', head_sha: 'abc' }] : [];
  out({ total_count: runs.length, workflow_runs: runs });
} else out({ default_branch: 'main' });
`,
      { mode: 0o755 },
    );
    const result = spawnSync(process.execPath, [script, '--repo', 'a/b', '--workflow', 'ci.yml', '--days', '1', '--baseline-days', '1', '--json'], {
      env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /did not list every job of run 42/);
    assert.equal(result.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
