import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { decide, isShipped, shippedChanges, shippedPackageFields } from './release-needed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('what a consumer receives releases, and this repository\'s own tooling does not', () => {
  const shipped = [
    'bin/skill-evals.mjs',
    'bin/nx.sh',
    'eslint/index.mjs',
    'plugins/repo-tools/skills/land-pr/SKILL.md',
    'plugins/repo-tools/scripts/repo-watch-prs.sh',
    'plugins/repo-tools/hooks.json',
    '.claude-plugin/marketplace.json',
    '.agents/plugins/marketplace.json',
    '.pre-commit-hooks.yaml',
    'LICENSE',
    'a-new-top-level-file.txt',
  ];
  const unshipped = [
    'bin/skill-evals.test.mjs',
    'bin/scan-live-processes.test.sh',
    'bin/skill-evals-acp.fixture.mjs',
    'plugins/manifests.test.mjs',
    'renovate-preset.test.mjs',
    'renovate-preset.json',
    'renovate.json',
    'README.md',
    'AGENTS.md',
    'ARCHITECTURE.md',
    'CHANGELOG.md',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'release-please-config.json',
    '.github/workflows/ci.yml',
    '.lcars/jobs/skill-evals/run.sh',
    '.claude/settings.json',
    '.codex/hooks.json',
    'docs/interfaces.md',
    'evals/land-pr/evals.json',
    'infra/github-ruleset/main.tf',
    'scripts/build-eslint.mjs',
    'eslint/src/index.ts',
    'eslint/test/rules/use-server-actions-only.spec.ts',
  ];
  for (const file of shipped) assert.equal(isShipped(file), true, `${file} must release`);
  for (const file of unshipped) assert.equal(isShipped(file), false, `${file} must not release`);
});

test('every file the package manifest ships is treated as shipped', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const file of Object.values(manifest.bin)) assert.equal(isShipped(file), true, `${file} is a published command`);
  for (const entry of manifest.files) assert.equal(isShipped(entry.includes('.') ? entry : `${entry}/file.mjs`), true, `${entry} is in files`);
});

test('package.json releases only for a field a consumer installs or runs', () => {
  const base = { version: '1.0.0', scripts: { test: 'a' }, devDependencies: { vitest: '1' }, dependencies: { zod: '4.0.0' }, bin: { a: 'bin/a' }, engines: { node: '>=24' } };
  assert.deepEqual(shippedPackageFields(base, { ...base, version: '1.0.1', scripts: { test: 'b' }, devDependencies: { vitest: '2' } }), []);
  assert.deepEqual(shippedPackageFields(base, { ...base, dependencies: { zod: '4.1.0' } }), ['dependencies']);
  assert.deepEqual(shippedPackageFields(base, { ...base, bin: { a: 'bin/a', b: 'bin/b' }, engines: { node: '>=26' } }), ['bin', 'engines']);
  assert.deepEqual(shippedPackageFields(base, { ...base, files: ['bin'] }), ['files']);
  const { engines, ...withoutEngines } = base;
  assert.deepEqual(shippedPackageFields(base, withoutEngines), ['engines']);

  assert.deepEqual(shippedChanges(['package.json', 'pnpm-lock.yaml'], base, { ...base, devDependencies: { vitest: '2' } }), []);
  assert.deepEqual(shippedChanges(['package.json', 'pnpm-lock.yaml', 'bin/a.mjs'], base, { ...base, dependencies: { zod: '4.1.0' } }), ['bin/a.mjs', 'package.json: dependencies']);
});

test('the decision follows what differs from the last release tag', (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), 'release-needed-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  const write = (file, text) => { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); };
  const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
  const manifest = (version, extra = {}) => JSON.stringify({ name: 'x', version, bin: { a: 'bin/a.mjs' }, devDependencies: { vitest: '1' }, ...extra });

  git('init', '-q', '-b', 'main');
  write('.release-please-manifest.json', '{".":"1.0.0"}');
  write('package.json', manifest('1.0.0'));
  write('bin/a.mjs', 'a');
  write('plugins/repo-tools/skills/s/SKILL.md', 'skill');
  write('plugins/repo-tools/skills/s/evals/evals.json', '{}');
  commit('chore(main): release 1.0.0');
  assert.deepEqual(decide(repo), { needed: true, reason: 'v1.0.0 is not tagged yet', shipped: [] });

  git('tag', 'v1.0.0');
  assert.equal(decide(repo).needed, false);

  write('README.md', 'readme');
  write('bin/a.test.mjs', 'test');
  write('pnpm-lock.yaml', 'lock');
  write('package.json', manifest('1.0.0', { devDependencies: { vitest: '2' }, scripts: { test: 'node --test' } }));
  commit('chore: tooling only');
  assert.deepEqual(decide(repo), { needed: false, reason: 'none of 4 changed paths since v1.0.0 reach consumers', shipped: [] });

  // Moving a file out of a shipped directory changes what consumers receive.
  git('mv', 'plugins/repo-tools/skills/s/evals', 'evals');
  commit('refactor: move evals');
  assert.deepEqual(decide(repo).shipped, ['plugins/repo-tools/skills/s/evals/evals.json']);
  git('reset', '-q', '--hard', 'HEAD~1');

  write('bin/a.mjs', 'b');
  commit('fix: a');
  const fixed = decide(repo);
  assert.equal(fixed.needed, true);
  assert.deepEqual(fixed.shipped, ['bin/a.mjs']);

  // A shipped change that is reverted before the release leaves nothing to release.
  write('bin/a.mjs', 'a');
  commit('revert: a');
  assert.equal(decide(repo).needed, false);

  write('package.json', manifest('1.0.0', { dependencies: { zod: '4.0.0' } }));
  commit('deps: zod');
  assert.deepEqual(decide(repo).shipped, ['package.json: dependencies']);

  const output = path.join(repo, 'github-output');
  const printed = execFileSync(process.execPath, [path.join(root, 'scripts/release-needed.mjs')], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } });
  assert.match(printed, /^Release needed: 1 of 4 changed paths since v1\.0\.0 reach consumers\.\n {2}package\.json: dependencies\n$/);
  assert.equal(readFileSync(output, 'utf8'), 'needed=true\n');
});
