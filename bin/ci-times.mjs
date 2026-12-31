#!/usr/bin/env node
// Compare a repository's recent GitHub Actions times with the weeks before and
// name what got slower.
//
// Usage: repo-ci-times --repo <owner/name> --workflow <file.yml> [--workflow ...]
//   [--days 7] [--baseline-days 28] [--gap-days 0] [--threshold 10]
//   [--min-seconds 10] [--runs 40] [--json]
//
// The current window is the last --days; the baseline is the --baseline-days
// before it. --gap-days moves the baseline that much further back, so a rise
// too slow to stand out against last month still shows. Up to --runs successful first-attempt runs are sampled evenly from
// each window, for default-branch pushes and for pull requests separately.
// A series is `regressed` when its median rose by at least --threshold percent
// and --min-seconds, and a rank test says the shift is not chance (p < 0.05).
// A rise that fails the rank test is `noisy`; one with too few samples is
// `insufficient`. Exit 0 means measured, whatever the verdicts; 1 means not.
//
// The unnamed workflow total covers every run whatever jobs it had, so a group whose jobs appeared or
// disappeared sets `layoutChanged`: check its total against the jobs by hand. A
// different share of full-suite runs moves it too.
//
// Reads GitHub through `gh api` with the caller's credentials; writes nothing.
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const DAY = 86400_000;
const MIN_SAMPLES = 8;
const PARALLEL = 12;
// Whoever reads a verdict still has to prove its cause, so a missed regression
// costs more than a false alarm.
const P_VALUE = 0.05;
// A step whose name carries this marker runs the full suite. When it is skipped
// the job short-circuited, so the two kinds of run are separate series.
const FULL_SUITE = '[full-suite]';

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** One-sided Mann-Whitney U (normal approximation, tie-corrected): the chance
 *  of seeing `after` this much larger than `before` if nothing changed. */
export function slowerPValue(before, after) {
  const all = [...before.map((v) => [v, 0]), ...after.map((v) => [v, 1])].sort((a, b) => a[0] - b[0]);
  const n = all.length;
  let rankSum = 0;
  let ties = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    while (j < n && all[j][0] === all[i][0]) j++;
    const rank = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) if (all[k][1]) rankSum += rank;
    ties += (j - i) ** 3 - (j - i);
    i = j;
  }
  const [a, b] = [after.length, before.length];
  const u = rankSum - (a * (a + 1)) / 2;
  const sd = Math.sqrt(((a * b) / 12) * (n + 1 - ties / (n * (n - 1))));
  if (!sd) return 1;
  const z = (u - (a * b) / 2 - 0.5) / sd;
  // Abramowitz-Stegun 26.2.17.
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? tail : 1 - tail;
}

/** The split of time-ordered samples that best separates two rank levels. */
export function shiftIndex(values) {
  // Tied values share their average rank, so order among them says nothing.
  const sorted = [...values].sort((a, b) => a - b);
  const ranks = values.map((v) => (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2);
  const n = ranks.length;
  const total = (n * (n - 1)) / 2;
  let sum = 0;
  let best = { score: -Infinity, index: 0 };
  for (let k = 1; k < n; k++) {
    sum += ranks[k - 1];
    const score = ((total - sum) / (n - k) - sum / k) * Math.sqrt((k * (n - k)) / n);
    if (score > best.score) best = { score, index: k };
  }
  return best.index;
}

export function sampleEvenly(items, count) {
  if (items.length <= count) return items;
  return Array.from({ length: count }, (_, i) => items[Math.floor((i * items.length) / count)]);
}

const seconds = (from, to) => (Date.parse(to) - Date.parse(from)) / 1000;

/** Timed series of one run: whole workflow, then each job, its queue and steps. */
export function runSeries(jobs) {
  const done = jobs.filter((job) => job.conclusion === 'success' && job.started_at && job.completed_at);
  if (!done.length) return [];
  // Jobs may share a name. A run is one sample, so keep the slowest of them.
  const series = new Map();
  const add = (kind, job, step, value) => {
    const key = JSON.stringify([kind, job, step]);
    if (value >= 0 && !(series.get(key)?.value >= value)) series.set(key, { kind, job, step, value });
  };
  const kinds = new Set();
  for (const job of done) {
    const marker = job.steps?.find((step) => step.name.includes(FULL_SUITE));
    const variant = marker ? (marker.conclusion === 'skipped' ? ' (short-circuit)' : ' (full suite)') : '';
    if (marker) kinds.add(variant);
    const name = job.name + variant;
    add('job', name, '', seconds(job.started_at, job.completed_at));
    add('queue', name, '', seconds(job.created_at, job.started_at));
    // A repeated step name is one series: the time the job spends under it.
    const steps = new Map();
    for (const step of job.steps ?? []) {
      if (step.conclusion !== 'success' || !step.started_at || !step.completed_at) continue;
      steps.set(step.name, (steps.get(step.name) ?? 0) + seconds(step.started_at, step.completed_at));
    }
    for (const [step, value] of steps) add('step', name, step, value);
  }
  const from = done.map((job) => job.created_at).sort()[0];
  const to = done.map((job) => job.completed_at).sort().at(-1);
  // The unnamed total covers every run, so it survives a marker being added or
  // removed; the named one compares like with like while the marker lasts.
  add('workflow', '', '', seconds(from, to));
  if (kinds.size === 1) add('workflow', [...kinds][0].trim(), '', seconds(from, to));
  return [...series.values()];
}

/** Verdict for one series. Samples are `{ at, sha, value }`. */
export function compare(before, after, { threshold, minSeconds }) {
  const byTime = (a, b) => a.at.localeCompare(b.at);
  const values = (samples) => samples.map((sample) => sample.value);
  const result = { baselineRuns: before.length, currentRuns: after.length };
  if (before.length) result.baselineMedian = median(values(before));
  if (after.length) result.currentMedian = median(values(after));
  if (!before.length || !after.length) return { ...result, verdict: before.length ? 'gone' : 'new' };
  result.deltaSeconds = result.currentMedian - result.baselineMedian;
  result.deltaPercent = result.baselineMedian ? (100 * result.deltaSeconds) / result.baselineMedian : null;
  const over = (delta, base) => delta >= minSeconds && 100 * delta >= threshold * base;
  if (over(-result.deltaSeconds, result.baselineMedian)) return { ...result, verdict: 'improved' };
  if (!over(result.deltaSeconds, result.baselineMedian)) return { ...result, verdict: 'steady' };
  if (before.length < MIN_SAMPLES || after.length < MIN_SAMPLES) return { ...result, verdict: 'insufficient' };
  result.pValue = slowerPValue(values(before), values(after));
  if (result.pValue >= P_VALUE) return { ...result, verdict: 'noisy' };
  const ordered = [...before, ...after].sort(byTime);
  const index = shiftIndex(values(ordered));
  const [last, first] = [ordered[index - 1], ordered[index]];
  return {
    ...result,
    verdict: 'regressed',
    // Sampled runs: the cause can be any commit in this range, or no commit.
    shift: { lastBefore: { at: last.at, sha: last.sha }, firstAfter: { at: first.at, sha: first.sha } },
  };
}

/** `windows` is `{ before, after }`, each a list of `{ at, sha, jobs }` runs. */
export function analyze(windows, options) {
  const table = new Map();
  for (const side of ['before', 'after']) {
    for (const { at, sha, jobs } of windows[side]) {
      for (const { kind, job, step, value } of runSeries(jobs)) {
        const key = JSON.stringify([kind, job, step]);
        if (!table.has(key)) table.set(key, { kind, job, step, before: [], after: [] });
        table.get(key)[side].push({ at, sha, value });
      }
    }
  }
  return [...table.values()].map(({ before, after, ...id }) => ({ ...id, ...compare(before, after, options) }));
}

const PERMANENT_GH_ERROR = /\bHTTP (?:400|401|404|422)\b|bad credentials|not logged in|gh auth login/i;

export function isPermanentGhError(error) {
  if (error?.code === 'ENOENT') return true;
  const detail = String(error?.stderr || error?.message || '');
  return PERMANENT_GH_ERROR.test(detail);
}

async function gh(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await run('gh', ['api', path], { maxBuffer: 64 << 20, timeout: 60_000 });
      return JSON.parse(stdout);
    } catch (error) {
      if (attempt === 3 || isPermanentGhError(error)) {
        throw new Error(`gh api ${path}: ${(error.stderr || error.message).trim()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

// Every request in the process shares one limit, however the callers nest.
let active = 0;
const waiting = [];
async function limited(path) {
  if (active >= PARALLEL) await new Promise((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await gh(path);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

/** Every item GitHub will list, and whether it held some back (it stops a
 *  filtered run search at 1,000). */
async function listAll(path, query, field) {
  const items = [];
  for (let page = 1; ; page++) {
    const body = await limited(`${path}?${new URLSearchParams({ ...query, per_page: '100', page: String(page) })}`);
    items.push(...body[field]);
    if (items.length >= body.total_count) return { items, truncated: false };
    if (!body[field].length) return { items, truncated: true };
  }
}

async function windowRuns({ repo, workflow, event, branch, from, to, count }) {
  // One query a day keeps a busy week from hiding behind GitHub's result cap.
  const days = [];
  for (let end = to; end > from; end -= DAY) days.push([Math.max(from, end - DAY), end]);
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';
  const pages = await Promise.all(
    days.map(([start, end]) =>
      listAll(
        `repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs`,
        { event, status: 'success', created: `${stamp(start)}..${stamp(end - 1000)}`, ...(event === 'push' ? { branch } : {}) },
        'workflow_runs',
      ),
    ),
  );
  const found = pages
    .flatMap((page) => page.items)
    // A rerun repeats only some jobs, so its times are not a whole run's.
    .filter((item) => item.run_attempt === 1)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const runs = await Promise.all(sampleEvenly(found, count).map(async (item) => {
    const { items: jobs, truncated } = await listAll(`repos/${repo}/actions/runs/${item.id}/jobs`, {}, 'jobs');
    if (truncated) throw new Error(`GitHub did not list every job of run ${item.id}`);
    return { at: item.created_at, sha: item.head_sha, jobs };
  }));
  return { found: found.length, truncated: pages.some((page) => page.truncated), runs };
}

export async function measure(options) {
  const { repo, workflows, days, baselineDays, gapDays, runs: count } = options;
  const { default_branch: branch } = await gh(`repos/${repo}`);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const split = now - days * DAY;
  const end = split - gapDays * DAY;
  const start = end - baselineDays * DAY;
  const groups = await Promise.all(
    workflows.flatMap((workflow) =>
      ['push', 'pull_request'].map(async (event) => {
        const scope = { repo, workflow, event, branch, count };
        const [before, after] = await Promise.all([
          windowRuns({ ...scope, from: start, to: end }),
          windowRuns({ ...scope, from: split, to: now }),
        ]);
        const series = analyze({ before: before.runs, after: after.runs }, options);
        return {
          workflow,
          event,
          baselineRuns: { found: before.found, sampled: before.runs.length },
          currentRuns: { found: after.found, sampled: after.runs.length },
          incomplete: before.truncated || after.truncated,
          layoutChanged: series.some((row) => row.kind === 'job' && ['new', 'gone'].includes(row.verdict)),
          series,
        };
      }),
    ),
  );
  const iso = (ms) => new Date(ms).toISOString();
  return {
    repository: repo,
    baseline: { from: iso(start), to: iso(end) },
    current: { from: iso(split), to: iso(now) },
    thresholdPercent: options.threshold,
    minSeconds: options.minSeconds,
    groups,
  };
}

const KIND_ORDER = ['workflow', 'job', 'step', 'queue'];

export function markdown(result) {
  const cell = (text) => String(text).replaceAll('|', '\\|');
  const time = (value) => (value === undefined ? '-' : `${Math.round(value)}s`);
  const lines = [
    `# CI times: ${result.repository}`,
    '',
    `Current ${result.current.from.slice(0, 10)} to ${result.current.to.slice(0, 10)}, baseline ${result.baseline.from.slice(0, 10)} to ${result.baseline.to.slice(0, 10)}. ` +
      `A regression is a median at least ${result.thresholdPercent}% and ${result.minSeconds}s slower with p < ${P_VALUE}.`,
  ];
  for (const group of result.groups) {
    const { baselineRuns: b, currentRuns: c } = group;
    lines.push('', `## ${group.workflow} on ${group.event}`, '', `Sampled ${c.sampled} of ${c.found} current and ${b.sampled} of ${b.found} baseline runs.`);
    if (group.incomplete) lines.push('', 'Incomplete: a day had more runs than GitHub lists, so its earliest were not sampled.');
    if (group.layoutChanged) lines.push('', 'Jobs were added or removed, so the workflow total compares different work.');
    // Whole workflows and jobs always show; a step or queue only when it moved.
    const rows = group.series
      .filter((row) => ['workflow', 'job'].includes(row.kind) || ['regressed', 'noisy'].includes(row.verdict))
      .sort((x, y) => KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind) || (y.deltaSeconds ?? 0) - (x.deltaSeconds ?? 0));
    if (!rows.length) continue;
    lines.push('', '| Verdict | Kind | Name | Baseline | Current | Change | Runs | Shift between |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of rows) {
      const change = row.deltaSeconds === undefined ? '-' : `${row.deltaSeconds >= 0 ? '+' : ''}${Math.round(row.deltaSeconds)}s${row.deltaPercent === null ? '' : ` (${row.deltaPercent.toFixed(0)}%)`}`;
      const shift = row.shift ? `${row.shift.lastBefore.sha.slice(0, 9)}..${row.shift.firstAfter.sha.slice(0, 9)}` : '';
      const name = [row.job, row.step].filter(Boolean).join(' / ') || group.workflow;
      lines.push(`| ${row.verdict} | ${row.kind} | ${cell(name)} | ${time(row.baselineMedian)} | ${time(row.currentMedian)} | ${change} | ${row.baselineRuns}/${row.currentRuns} | ${shift} |`);
    }
  }
  return lines.join('\n') + '\n';
}

export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      repo: { type: 'string' },
      workflow: { type: 'string', multiple: true },
      days: { type: 'string', default: '7' },
      'baseline-days': { type: 'string', default: '28' },
      'gap-days': { type: 'string', default: '0' },
      threshold: { type: 'string', default: '10' },
      'min-seconds': { type: 'string', default: '10' },
      runs: { type: 'string', default: '40' },
      json: { type: 'boolean', default: false },
    },
  });
  if (!/^[\w.-]+\/[\w.-]+$/.test(values.repo ?? '')) throw new Error('--repo <owner/name> is required');
  if (!values.workflow?.length) throw new Error('at least one --workflow <file.yml> is required');
  const positive = (name) => {
    const value = Number(values[name]);
    if (!(value > 0) || !Number.isFinite(value)) throw new Error(`--${name} must be a positive number`);
    return value;
  };
  const gapDays = Number(values['gap-days']);
  if (!values['gap-days'].trim() || !(gapDays >= 0) || !Number.isFinite(gapDays)) throw new Error('--gap-days must be zero or a positive number');
  return {
    repo: values.repo,
    workflows: values.workflow,
    days: positive('days'),
    baselineDays: positive('baseline-days'),
    gapDays,
    threshold: positive('threshold'),
    minSeconds: positive('min-seconds'),
    runs: Math.ceil(positive('runs')),
    json: values.json,
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseOptions(process.argv.slice(2));
    const result = await measure(options);
    process.stdout.write(options.json ? JSON.stringify(result, null, 2) + '\n' : markdown(result));
  } catch (error) {
    console.error(`repo-ci-times: ${error.message}`);
    process.exitCode = 1;
  }
}
