#!/usr/bin/env node
// Run repo-skill-evals once for a scheduled job and publish only a report that
// matches the evaluator's real exit status.
//
// Usage: repo-skill-evals-job [--work DIR] [--shard I/N] [--history-remote REMOTE]
//                             [--history-rclone-config FILE]
//                             <repo-skill-evals options> [-- <runner options>]
//
// The work directory (default `${TMPDIR:-/tmp}/skill-evals`) holds one
// invocation. The first call claims `<work>/invocation` atomically, runs the
// evaluator with `--json --out <work>/run --report <work>/invocation/report`
// (plus `--baseline <work>/baseline.json` when that file exists), records its
// exit status, and only after the evaluator exits moves a valid result to
// `<work>/report/result.json` (with report.md). A later call never evaluates
// again: it re-reads the recorded outcome, or exits 75 while the first
// invocation has not finished or was interrupted. Evaluator exits 0, 1 and 2
// are graded outcomes and publish their report; any other status (a signal, a
// crash) is returned with the last 40 log lines and publishes nothing.
//
// --shard I/N scores the I-th of N skill groups balanced by case count, so a
// suite that outgrows one job's timeout runs as N jobs. It is resolved before
// the invocation is claimed, so a bad value cannot strand one.
// --history-remote and --history-rclone-config set EVAL_HISTORY_REMOTE and
// EVAL_HISTORY_RCLONE_CONFIG for the evaluator; the config must point to a regular file.
// Without `--`, the runner options are `--ablation with-without
// --max-cost-usd 12 -j 2`.
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_RUNNER_OPTIONS = ['--ablation', 'with-without', '--max-cost-usd', '12', '-j', '2'];
export const BUSY = 75;
const evaluator = fileURLToPath(new URL('./skill-evals.mjs', import.meta.url));
const GRADED = new Set([0, 1, 2]);

class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { work: path.join(process.env.TMPDIR || tmpdir(), 'skill-evals'), shard: null, history: {}, evalArgs: [], runnerArgs: null, roots: [] };
  const args = [...argv];
  const value = (flag) => {
    const next = args.shift();
    if (!next || next === '--') throw new UsageError(`${flag} needs a value`);
    return next;
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--') { options.runnerArgs = args.splice(0); break; }
    if (arg === '--work') options.work = path.resolve(value(arg));
    else if (arg === '--shard') options.shard = parseShard(value(arg));
    else if (arg === '--history-remote') options.history.EVAL_HISTORY_REMOTE = value(arg);
    else if (arg === '--history-rclone-config') options.history.EVAL_HISTORY_RCLONE_CONFIG = value(arg);
    else if (['--json', '--out', '--report', '--baseline', '--list', '--dry-run', '--skill'].includes(arg)) {
      throw new UsageError(`${arg} is set by repo-skill-evals-job; pass only suite and run options`);
    } else if (arg === '--root' || arg === '--evals-root') {
      const dir = value(arg);
      options.roots.push(arg, dir);
      options.evalArgs.push(arg, dir);
    } else options.evalArgs.push(arg);
  }
  const config = options.history.EVAL_HISTORY_RCLONE_CONFIG;
  if (config && !statSync(config, { throwIfNoEntry: false })?.isFile()) {
    throw new UsageError(`history rclone config ${config} must be a regular file`);
  }
  options.runnerArgs ??= DEFAULT_RUNNER_OPTIONS;
  return options;
}

function parseShard(text) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(text);
  if (!match || Number(match[1]) > Number(match[2])) throw new UsageError('--shard must be I/N with 1 <= I <= N');
  return { index: Number(match[1]), count: Number(match[2]) };
}

// Greedy balance by case count, largest first; ties by name so every shard computes the same split.
export function shardSkills(skills, { index, count }) {
  const ordered = skills.filter((s) => s.cases > 0).sort((a, b) => b.cases - a.cases || (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0));
  const load = Array(count).fill(0);
  const mine = [];
  for (const skill of ordered) {
    let k = 0;
    for (let j = 1; j < count; j++) if (load[j] < load[k]) k = j;
    load[k] += skill.cases;
    if (k === index - 1) mine.push(skill.skill);
  }
  if (!mine.length) throw new UsageError(`shard ${index}/${count} has no skills`);
  return mine;
}

const exitCode = (result) => result.status ?? 128 + (constants.signals[result.signal] ?? 0);

function tail(file, warn) {
  if (!existsSync(file)) return;
  const lines = readFileSync(file, 'utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  warn(lines.slice(-40).join('\n'));
}

export function validResult(file, status) {
  try {
    const result = JSON.parse(readFileSync(file, 'utf8'));
    return typeof result.report === 'string' && typeof result.complete === 'boolean' && Boolean(result.data) && typeof result.data === 'object' &&
      !Array.isArray(result.data) && result.data.exit === status && !((status === 2 || Boolean(result.data.partial)) && result.complete);
  } catch { return false; }
}

export function main(argv, { log = console.log, warn = console.error, spawn = spawnSync } = {}) {
  const options = parseArgs(argv);
  const { work } = options;
  const state = path.join(work, 'invocation');
  const published = path.join(work, 'report');
  const env = { ...process.env, ...options.history };
  const run = (args, extra) => spawn(process.execPath, [evaluator, ...args], { env, ...extra });

  let skills = [];
  if (options.shard) {
    const listed = run([...options.roots, '--list', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    if (exitCode(listed) !== 0) throw new Error(`listing skills failed with exit ${exitCode(listed)}`);
    skills = shardSkills(JSON.parse(listed.stdout).skills, options.shard);
  }

  mkdirSync(work, { recursive: true });
  let status;
  let result = path.join(state, 'report', 'result.json');
  let claimed = true;
  try { mkdirSync(state); } catch (error) { if (error.code === 'EEXIST') claimed = false; else throw error; }
  if (claimed) {
    const args = [...options.evalArgs, '--json', '--out', path.join(work, 'run'), '--report', path.join(state, 'report')];
    for (const skill of skills) args.push('--skill', skill);
    const baseline = path.join(work, 'baseline.json');
    if (existsSync(baseline)) args.push('--baseline', baseline);
    args.push('--', ...options.runnerArgs);
    const output = openSync(path.join(state, 'output.log'), 'w');
    try { status = exitCode(run(args, { stdio: ['ignore', output, output] })); } finally { closeSync(output); }
    writeFileSync(path.join(state, 'exit'), `${status}\n`);
  } else {
    if (!existsSync(path.join(state, 'exit'))) {
      warn('Evaluator already started; wait for its existing command. An interrupted run must not restart.');
      return BUSY;
    }
    status = Number(readFileSync(path.join(state, 'exit'), 'utf8').trim());
    result = path.join(published, 'result.json');
    if (!existsSync(result)) {
      warn('Original invocation has not published a report; do not restart evaluation.');
      return GRADED.has(status) ? BUSY : status;
    }
  }

  // Signals and unexpected failures stay visible; their staged output is diagnostic only.
  if (!GRADED.has(status)) { tail(path.join(state, 'output.log'), warn); return status; }
  if (!validResult(result, status)) {
    warn('Evaluator did not produce a valid report matching its exit status');
    tail(path.join(state, 'output.log'), warn);
    return 1;
  }
  if (result !== path.join(published, 'result.json')) {
    mkdirSync(published, { recursive: true });
    const markdown = path.join(state, 'report', 'report.md');
    if (existsSync(markdown)) copyFileSync(markdown, path.join(published, 'report.md'));
    renameSync(result, path.join(published, 'result.json'));
  }
  log(`Evaluator exited ${status}. Exact report saved at ${path.join(published, 'result.json')}; evaluation will not run again.`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
