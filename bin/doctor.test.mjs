// Runs repo-doctor against throwaway HOME, PATH, and agent configuration
// directories laid out like real pnpm-global and plugin installs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('./doctor.mjs', import.meta.url));
const root = path.dirname(path.dirname(script));
const { bin: bins, engines } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
let tmp;
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// A pnpm-global-like layout: PATH shims recording their package target, a
// Codex hook calling repo-set-tmux-task-title, and both plugin caches.
function fixture() {
  tmp = mkdtempSync(path.join(tmpdir(), 'doctor-'));
  const shims = path.join(tmp, 'shims');
  const tools = path.join(tmp, 'tools');
  const codex = path.join(tmp, 'codex');
  const claude = path.join(tmp, 'claude');
  for (const dir of [shims, tools, codex, claude]) mkdirSync(dir);
  for (const tool of ['git', 'bash', 'gh', 'jq']) {
    const found = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found) symlinkSync(found, path.join(tools, tool));
  }
  for (const [name, target] of Object.entries(bins)) {
    writeFileSync(path.join(shims, name), `#!/bin/sh\nexec "${path.join(root, target)}" "$@"\n# cmd-shim-target=${path.join(root, target)}\n`, { mode: 0o755 });
  }
  writeFileSync(
    path.join(codex, 'hooks.json'),
    JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'input=$(cat); printf %s "$input" | repo-set-tmux-task-title # SECRET_PROMPT' }] }] } }),
  );
  writeFileSync(path.join(codex, 'config.toml'), '[plugins."repo-tools@repo-tools"]\nenabled = true\n');
  mkdirSync(path.join(codex, 'plugins/cache/repo-tools/repo-tools/2.0.9'), { recursive: true });
  mkdirSync(path.join(codex, 'plugins/cache/repo-tools/repo-tools/2.0.10'), { recursive: true });
  const installPath = path.join(claude, 'plugins/cache/repo-tools/repo-tools/2.0.10');
  mkdirSync(installPath, { recursive: true });
  writeFileSync(
    path.join(claude, 'plugins/installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'repo-tools@repo-tools': [{ version: '2.0.10', installPath }] } }),
  );
  return { shims, tools, codex, claude, installPath, path: `${shims}:${tools}` };
}

function run(fx, args = ['--json'], pathValue = fx.path) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: tmp,
    encoding: 'utf8',
    input: 'SECRET_PROMPT from stdin',
    env: { HOME: tmp, PATH: pathValue, CODEX_HOME: fx.codex, CLAUDE_CONFIG_DIR: fx.claude },
  });
  return { status: result.status, stdout: result.stdout, json: args.includes('--json') ? JSON.parse(result.stdout) : undefined };
}
const check = (report, name) => report.checks.find((c) => c.name === name);

test('healthy install passes outside a repository without leaking hook text', () => {
  const fx = fixture();
  const { status, json, stdout } = run(fx);
  assert.equal(status, 0, stdout);
  assert.equal(json.ok, true);
  assert.equal(json.repository, null);
  assert.equal(json.package.root, root);
  assert.equal(check(json, 'hooks:codex').detail.endsWith('calls repo-set-tmux-task-title'), true);
  assert.equal(check(json, 'command:repo-set-tmux-task-title').status, 'ok');
  assert.equal(check(json, 'plugin:codex').detail.startsWith('2.0.10 '), true);
  assert.equal(check(json, 'plugin:versions'), undefined);
  assert.doesNotMatch(stdout, /SECRET_PROMPT/);

  const human = run(fx, []);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /^repository: none \(not a git repository\)$/m);
  assert.match(human.stdout, new RegExp(`^OK   commands: ${Object.keys(bins).length}/${Object.keys(bins).length} resolve on PATH$`, 'm'));
  assert.match(human.stdout, /\nOK\n$/);
});

test('a command a hook needs is a failure naming that command', () => {
  const fx = fixture();
  rmSync(path.join(fx.shims, 'repo-set-tmux-task-title'));
  rmSync(path.join(fx.shims, 'repo-nx'));
  const { status, json } = run(fx);
  assert.equal(status, 1);
  assert.deepEqual(check(json, 'command:repo-set-tmux-task-title'), {
    name: 'command:repo-set-tmux-task-title',
    status: 'fail',
    detail: 'missing repo-set-tmux-task-title on PATH (required by codex hooks)',
  });
  // Not referenced by a hook: reported, not fatal.
  assert.equal(check(json, 'command:repo-nx').status, 'warn');

  const human = run(fx, []);
  assert.match(human.stdout, /^FAIL command:repo-set-tmux-task-title: missing repo-set-tmux-task-title on PATH/m);
  assert.match(human.stdout, /\nFAIL command:repo-set-tmux-task-title\n$/);
});

test('missing git is a required runtime failure', () => {
  const fx = fixture();
  const { status, json } = run(fx, ['--json'], fx.shims);
  assert.equal(status, 1);
  assert.deepEqual(check(json, 'runtime:git'), { name: 'runtime:git', status: 'fail', detail: 'missing git on PATH' });
  assert.equal(check(json, 'runtime:jq').status, 'warn');
});

test('stale shim targets and plugin cache paths fail', () => {
  const fx = fixture();
  writeFileSync(path.join(fx.shims, 'repo-set-tmux-task-title'), '#!/bin/sh\n# cmd-shim-target=/gone/repo-tools/bin/set-tmux-task-title.mjs\n', { mode: 0o755 });
  rmSync(fx.installPath, { recursive: true });
  rmSync(path.join(fx.codex, 'plugins/cache/repo-tools/repo-tools'), { recursive: true });
  const { status, json } = run(fx);
  assert.equal(status, 1);
  assert.match(check(json, 'command:repo-set-tmux-task-title').detail, /^stale: .* points at missing \/gone\/repo-tools\/bin\/set-tmux-task-title\.mjs \(required by codex hooks\)$/);
  assert.equal(check(json, 'plugin:claude:repo-tools@repo-tools').status, 'fail');
  assert.match(check(json, 'plugin:codex').detail, /^stale: repo-tools is enabled/);
});

test('mismatched plugin versions and mixed installs warn', () => {
  const fx = fixture();
  rmSync(path.join(fx.codex, 'plugins/cache/repo-tools/repo-tools/2.0.10'), { recursive: true });
  const other = path.join(tmp, 'other/bin');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(other, 'nx.sh'), '', { mode: 0o755 });
  rmSync(path.join(fx.shims, 'repo-nx'));
  symlinkSync(path.join(other, 'nx.sh'), path.join(fx.shims, 'repo-nx'));
  const { status, json } = run(fx);
  assert.equal(status, 0);
  assert.deepEqual(check(json, 'plugin:versions'), { name: 'plugin:versions', status: 'warn', detail: 'codex has 2.0.9, claude has 2.0.10' });
  assert.equal(check(json, 'commands:install').status, 'warn');
});

test('reports the enclosing repository and rejects unknown flags', () => {
  const fx = fixture();
  execFileSync('git', ['init', '-q', tmp]);
  assert.equal(run(fx).json.repository, execFileSync('git', ['-C', tmp, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  assert.equal(spawnSync(process.execPath, [script, '--fix']).status, 64);
});

test('hooks calling a command the package no longer ships still fail', () => {
  const fx = fixture();
  writeFileSync(
    path.join(fx.codex, 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh $HOME/.codex/plugins/cache/repo-tools/x.sh; repo-claim-status || true' }] }] } }),
  );
  const { status, json } = run(fx);
  assert.equal(status, 1);
  assert.match(check(json, 'hooks:codex').detail, /calls repo-claim-status$/);
  assert.equal(check(json, 'command:repo-claim-status').detail, 'missing repo-claim-status on PATH (required by codex hooks)');
  assert.equal(check(json, 'command:repo-tools'), undefined);
});

test('hook references are sorted, unique and private, and unreadable JSON warns', () => {
  const fx = fixture();
  const hooks = { Stop: [{ command: 'repo-watch-prs || repo-doctor' }, { hooks: [{ command: 'repo-doctor # PRIVATE' }] }] };
  writeFileSync(path.join(fx.codex, 'hooks.json'), JSON.stringify({ hooks }));
  writeFileSync(path.join(fx.claude, 'settings.json'), '{PRIVATE');
  const result = run(fx);
  assert.match(check(result.json, 'hooks:codex').detail, /calls repo-doctor, repo-watch-prs$/);
  assert.equal(check(result.json, 'hooks:claude').status, 'warn');
  assert.doesNotMatch(result.stdout, /PRIVATE/);
});

test('a non-executable PATH entry is not a usable command', () => {
  const fx = fixture();
  chmodSync(path.join(fx.shims, 'repo-set-tmux-task-title'), 0o644);
  const { status, json } = run(fx);
  assert.equal(status, 1);
  assert.match(check(json, 'command:repo-set-tmux-task-title').detail, /^missing repo-set-tmux-task-title on PATH/);
});

test('a disabled Codex plugin needs no cache', () => {
  const fx = fixture();
  writeFileSync(path.join(fx.codex, 'config.toml'), '[plugins."repo-tools@repo-tools"]\nenabled = false\n\n[other]\nenabled = true\n');
  rmSync(path.join(fx.codex, 'plugins/cache/repo-tools/repo-tools'), { recursive: true });
  const { status, json } = run(fx);
  assert.equal(status, 0);
  assert.equal(check(json, 'plugin:codex'), undefined);
});

// Exercise the real CLI with the version reported by its current process.
// A patch floor must not be reduced to a major-only health check.
test('runtime diagnosis rejects vulnerable patches and unsupported majors', () => {
  const fx = fixture();
  const preload = path.join(tmp, 'runtime-version.mjs');
  for (const [version, expected] of [
    ['26.12.0', 'warn'], ['26.12.1', 'ok'], ['26.13.0', 'ok'],
    ['24.22.0', 'warn'], ['24.22.1', 'ok'], ['24.22.2', 'ok'],
    ['25.0.0', 'warn'], ['27.0.0', 'warn'],
  ]) {
    writeFileSync(preload, `Object.defineProperty(process.versions, 'node', {value: ${JSON.stringify(version)}});`);
    const result = spawnSync(process.execPath, ['--import', preload, script, '--json'], {
      cwd: tmp, encoding: 'utf8',
      env: { HOME: tmp, PATH: fx.path, CODEX_HOME: fx.codex, CLAUDE_CONFIG_DIR: fx.claude },
    });
    assert.equal(result.status, 0, result.stderr);
    const runtime = check(JSON.parse(result.stdout), 'runtime:node');
    assert.equal(runtime.status, expected, version);
    if (expected === 'warn') assert.ok(runtime.detail.includes(`package engines require ${engines.node}`));
  }
});

test('diagnoses Antigravity and OpenCode plugin installations and four-harness version drift', () => {
  const fx = fixture();
  const gemini = path.join(tmp, 'gemini');
  const xdgConfig = path.join(tmp, 'xdg-config');

  // Healthy aligned Antigravity + OpenCode installs at 2.0.10.
  const agyDir = path.join(gemini, 'config/plugins/repo-tools');
  mkdirSync(path.join(agyDir, 'scripts'), { recursive: true });
  writeFileSync(path.join(agyDir, 'plugin.json'), JSON.stringify({ name: 'repo-tools', version: '2.0.10' }));
  writeFileSync(
    path.join(agyDir, 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "./scripts/repo-autonomous-work-hook.mjs" --harness antigravity # SECRET_AGY_HOOK' }] }] } }),
  );
  writeFileSync(path.join(agyDir, 'scripts/repo-autonomous-work-hook.mjs'), '#!/usr/bin/env node\n');

  const marketplacePlugin = path.join(fx.claude, 'plugins/marketplaces/repo-tools/plugins/repo-tools');
  mkdirSync(path.join(marketplacePlugin, 'opencode'), { recursive: true });
  writeFileSync(path.join(marketplacePlugin, 'plugin.json'), JSON.stringify({ name: 'repo-tools', version: '2.0.10' }));
  writeFileSync(path.join(marketplacePlugin, 'opencode/autonomous-work.mjs'), 'export default async () => ({});\n');

  mkdirSync(path.join(xdgConfig, 'opencode/plugins'), { recursive: true });
  const loader = path.join(xdgConfig, 'opencode/plugins/repo-tools-autonomous-work.js');
  const entry = path.join(marketplacePlugin, 'opencode/autonomous-work.mjs');
  writeFileSync(loader, `export { default } from '${pathToFileURL(entry)}';`);

  const runFour = () => {
    const result = spawnSync(process.execPath, [script, '--json'], {
      cwd: tmp,
      encoding: 'utf8',
      env: {
        HOME: tmp,
        PATH: fx.path,
        CODEX_HOME: fx.codex,
        CLAUDE_CONFIG_DIR: fx.claude,
        GEMINI_CONFIG_DIR: gemini,
        XDG_CONFIG_HOME: xdgConfig,
      },
    });
    return { status: result.status, stdout: result.stdout, json: JSON.parse(result.stdout) };
  };

  const healthy = runFour();
  assert.equal(healthy.status, 0, healthy.stdout);
  assert.equal(check(healthy.json, 'plugin:antigravity').status, 'ok');
  assert.equal(check(healthy.json, 'plugin:opencode').status, 'ok');
  assert.equal(check(healthy.json, 'plugin:versions'), undefined);
  assert.doesNotMatch(healthy.stdout, /SECRET_AGY_HOOK/);

  // Antigravity version drift warns (exit 0) without failing reconciliation.
  writeFileSync(path.join(agyDir, 'plugin.json'), JSON.stringify({ name: 'repo-tools', version: '2.0.9' }));
  const drifted = runFour();
  assert.equal(drifted.status, 0);
  assert.deepEqual(check(drifted.json, 'plugin:versions'), {
    name: 'plugin:versions',
    status: 'warn',
    detail: 'codex has 2.0.10, claude has 2.0.10, antigravity has 2.0.9, opencode has 2.0.10',
  });

  // Missing script referenced by Antigravity hooks.json fails (exit 1).
  rmSync(path.join(agyDir, 'scripts/repo-autonomous-work-hook.mjs'));
  const brokenAgy = runFour();
  assert.equal(brokenAgy.status, 1);
  assert.equal(check(brokenAgy.json, 'plugin:antigravity').status, 'fail');

  // Launcher-backed Antigravity hooks.json requires both launcher and .mjs target.
  writeFileSync(
    path.join(agyDir, 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'sh "./scripts/run-autonomous-work-hook.sh" --harness antigravity' }] }] } }),
  );
  writeFileSync(path.join(agyDir, 'scripts/run-autonomous-work-hook.sh'), '#!/bin/sh\n');
  const missingTargetAgy = runFour();
  assert.equal(missingTargetAgy.status, 1);
  assert.equal(check(missingTargetAgy.json, 'plugin:antigravity').status, 'fail');
  writeFileSync(path.join(agyDir, 'scripts/repo-autonomous-work-hook.mjs'), '#!/usr/bin/env node\n');
  writeFileSync(path.join(agyDir, 'plugin.json'), JSON.stringify({ name: 'repo-tools', version: '2.0.10' }));
  assert.equal(runFour().status, 0);

  // Container-rewritten Claude installPath warns instead of failing when host cache exists.
  writeFileSync(
    path.join(fx.claude, 'plugins/installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: { 'repo-tools@repo-tools': [{ version: '2.0.10', installPath: '/native/claude/plugins/cache/repo-tools/repo-tools/2.0.10' }] },
    }),
  );
  const remappedClaude = runFour();
  assert.equal(remappedClaude.status, 0, remappedClaude.stdout);
  assert.equal(check(remappedClaude.json, 'plugin:claude:repo-tools@repo-tools').status, 'warn');
  assert.match(check(remappedClaude.json, 'plugin:claude:repo-tools@repo-tools').detail, /records foreign root \/native\/claude/);
  writeFileSync(
    path.join(fx.claude, 'plugins/installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'repo-tools@repo-tools': [{ version: '2.0.10', installPath: fx.installPath }] } }),
  );

  // A marketplace copy cannot establish the target of a different loader.
  writeFileSync(loader, 'export default async () => ({});');
  assert.equal(check(runFour().json, 'plugin:opencode').status, 'warn');
  writeFileSync(loader, `// export { default } from '${entry}';\nthrow Error("SECRET_LOADER");`);
  const opaque = runFour();
  assert.equal(opaque.status, 0);
  assert.equal(check(opaque.json, 'plugin:opencode').status, 'warn');
  assert.doesNotMatch(opaque.stdout, /SECRET_LOADER/);
  writeFileSync(loader, "export { default } from './missing/opencode/autonomous-work.mjs';");
  const missing = runFour();
  assert.equal(missing.status, 1);
  assert.equal(check(missing.json, 'plugin:opencode').status, 'fail');

  const pinned = path.join(tmp, 'other copy/opencode/autonomous-work.mjs');
  mkdirSync(path.dirname(pinned), { recursive: true });
  writeFileSync(pinned, 'throw Error("must never import the plugin");');
  writeFileSync(path.join(tmp, 'other copy/plugin.json'), JSON.stringify({ version: '2.0.8' }));
  writeFileSync(loader, `import monitor from '${path.relative(path.dirname(loader), pinned)}'; export default monitor;`);
  const relative = runFour();
  assert.equal(relative.status, 0);
  assert.match(check(relative.json, 'plugin:opencode').detail, /^2\.0\.8 /);
  assert.match(check(relative.json, 'plugin:versions').detail, /opencode has 2\.0\.8/);

  // A direct file URL resolves the same version and fails when it disappears.
  rmSync(agyDir, { recursive: true });
  rmSync(loader);
  const config = path.join(xdgConfig, 'opencode/opencode.jsonc');
  const url = pathToFileURL(pinned).href;
  const entries = [url, [url, { token: 'PRIVATE_OPTION' }]];
  const diagnoseEntry = entry => {
    writeFileSync(config, `{\n  // "file:///missing/opencode/autonomous-work.mjs"\n  "plugin": [${JSON.stringify(entry)},]\n}`);
    const result = runFour();
    assert.doesNotMatch(result.stdout, /PRIVATE_OPTION/);
    return result;
  };
  for (const entry of entries) {
    const direct = check(diagnoseEntry(entry).json, 'plugin:opencode');
    assert.equal(direct?.status, 'ok');
    assert.match(direct.detail, /^2\.0\.8 /);
  }
  rmSync(pinned);
  for (const entry of entries) {
    const broken = diagnoseEntry(entry);
    assert.equal(broken.status, 1);
    assert.equal(check(broken.json, 'plugin:opencode').status, 'fail');
  }
});

test('Pi package paths resolve relative to settings and report drift and broken resources privately', () => {
  const fx = fixture();
  const dir = path.join(tmp, '.pi/agent');
  mkdirSync(dir, { recursive: true });
  const settings = path.join(dir, 'settings.json');
  const pkg = path.join(tmp, 'repo-tools');
  writeFileSync(settings, JSON.stringify({ packages: ['../../repo-tools'], other: 'SECRET_PROMPT' }));
  assert.equal(run(fx).status, 1);
  mkdirSync(pkg);
  const { name, pi } = JSON.parse(readFileSync(path.join(root, 'package.json')));
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version: '3.1.0', pi }));
  assert.match(check(run(fx).json, 'plugin:pi').detail, /autonomous-work.mjs/);
  symlinkSync(path.join(root, 'plugins'), path.join(pkg, 'plugins'));
  const { status, json, stdout } = run(fx);
  assert.equal(status, 0);
  assert.equal(check(json, 'plugin:pi').status, 'ok');
  assert.match(check(json, 'plugin:versions').detail, /pi has 3.1.0/);
  assert.doesNotMatch(stdout, /SECRET_PROMPT/);
  writeFileSync(settings, JSON.stringify({ packages: [{ source: pkg, extensions: [] }] }));
  assert.equal(check(run(fx).json, 'plugin:pi').status, 'warn');
});
