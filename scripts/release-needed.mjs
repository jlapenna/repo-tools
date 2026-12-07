#!/usr/bin/env node
// Decide whether main differs from the last release in anything a consumer
// receives. The release workflow runs release-please only when it does, so a
// change to this repository's own tooling does not hand every consumer an
// update that changes nothing for them.
//
// Consumers receive the npm package (`files` in package.json), the pre-commit
// hooks, the agent plugin and its marketplace manifests. A path releases
// unless it is listed below, so a new file releases until someone decides
// otherwise.
//
// Usage: release-needed.mjs [<base-ref> [<head-ref>]]
// The base defaults to the tag of the version in .release-please-manifest.json
// and the head to HEAD. Prints the decision with its reason, and writes
// `needed=true|false` to $GITHUB_OUTPUT when that is set.

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Directories no consumer receives: this repository's CI, infrastructure, jobs,
// contributor agent settings, documentation, skill evals and build inputs
// (eslint/index.mjs is the built file consumers import).
export const UNSHIPPED_DIRS = ['.claude/', '.codex/', '.github/', '.lcars/', 'docs/', 'eslint/src/', 'eslint/test/', 'evals/', 'infra/', 'scripts/'];

// Files no consumer receives. A consumer's package manager ignores a
// dependency's lockfile and workspace settings. Renovate reads
// renovate-preset.json from main, so a release does not deliver it.
export const UNSHIPPED_FILES = [
  '.gitignore',
  '.release-please-manifest.json',
  'AGENTS.md',
  'ARCHITECTURE.md',
  'CHANGELOG.md',
  'README.md',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'release-please-config.json',
  'renovate-preset.json',
  'renovate.json',
];

// Tests and their fixtures travel inside shipped directories but run nowhere
// outside this repository.
const TEST_FILE = /\.(test|spec|fixture)\.(mjs|cjs|js|ts|sh)$/;

// package.json fields that change nothing a consumer installs or runs.
// release-please owns `version`.
export const UNSHIPPED_PACKAGE_FIELDS = ['devDependencies', 'scripts', 'version'];

export function isShipped(file) {
  if (UNSHIPPED_FILES.includes(file) || TEST_FILE.test(file)) return false;
  return !UNSHIPPED_DIRS.some((dir) => file.startsWith(dir));
}

// The package.json fields that differ, ignoring the unshipped ones.
export function shippedPackageFields(base, head) {
  const fields = new Set([...Object.keys(base), ...Object.keys(head)]);
  return [...fields]
    .filter((field) => !UNSHIPPED_PACKAGE_FIELDS.includes(field))
    .filter((field) => JSON.stringify(base[field]) !== JSON.stringify(head[field]))
    .sort();
}

// `changed` is every path that differs between the two refs; the package.json
// arguments are its parsed content at each ref (absent: `{}`).
export function shippedChanges(changed, basePackage = {}, headPackage = {}) {
  const shipped = changed.filter((file) => file !== 'package.json' && isShipped(file));
  if (changed.includes('package.json')) {
    shipped.push(...shippedPackageFields(basePackage, headPackage).map((field) => `package.json: ${field}`));
  }
  return shipped;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function packageAt(cwd, ref) {
  try { return JSON.parse(git(cwd, 'show', `${ref}:package.json`)); } catch { return {}; }
}

export function decide(cwd, base, head = 'HEAD') {
  if (!base) {
    const version = JSON.parse(readFileSync(`${cwd}/.release-please-manifest.json`, 'utf8'))['.'];
    base = `v${version}`;
    try { git(cwd, 'rev-parse', '--quiet', '--verify', `refs/tags/${base}^{commit}`); } catch {
      // The release commit is on main and release-please has not tagged it yet.
      return { needed: true, reason: `${base} is not tagged yet`, shipped: [] };
    }
  }
  // --no-renames lists both the old and the new path, so moving a file out of a shipped directory counts.
  const changed = git(cwd, 'diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean);
  const shipped = shippedChanges(changed, packageAt(cwd, base), packageAt(cwd, head));
  const count = `${changed.length} changed ${changed.length === 1 ? 'path' : 'paths'}`;
  return shipped.length
    ? { needed: true, reason: `${shipped.length} of ${count} since ${base} reach consumers`, shipped }
    : { needed: false, reason: `none of ${count} since ${base} reach consumers`, shipped };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  const { needed, reason, shipped } = decide(process.cwd(), base, head);
  console.log(`${needed ? 'Release needed' : 'No release needed'}: ${reason}.`);
  for (const file of shipped.slice(0, 50)) console.log(`  ${file}`);
  if (shipped.length > 50) console.log(`  and ${shipped.length - 50} more`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `needed=${needed}\n`);
}
