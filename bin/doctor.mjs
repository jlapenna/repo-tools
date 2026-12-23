#!/usr/bin/env node
// Read-only diagnosis of the installed repo-tools runtime: where it resolves
// from, whether its commands and the ones Codex/Claude hooks call are on PATH
// and point at files that still exist, and which plugin versions are
// installed. It never repairs, installs, edits configuration, or uses the
// network, and reads hook configuration only for command names: prompt data,
// hook payloads, and hook command text are never read from stdin or printed.
//
// Usage: repo-doctor [--json]
// Exit: 0 when no check fails (warnings allowed), 1 when any check fails,
// 64 on a usage error.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const commands = Object.keys(manifest.bin);

// Required by every command and hook helper; the rest serve specific commands.
// lcars lets repo-watch-prs subscribe to PR events instead of polling.
const RUNTIME = { git: true, bash: true, gh: false, jq: false, lcars: false };

function which(name, env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return candidate;
      }
    } catch {
      // absent or not executable here; the shell would keep searching too
    }
  }
  return null;
}

// The file a PATH entry finally runs: a symlink's target, or the target a pnpm
// shim records. A missing target means a stale install.
function shimTarget(file) {
  const real = realpathSync(file);
  const text = readFileSync(real, 'utf8').slice(-4096);
  const recorded = /^# cmd-shim-target=(.+)$/m.exec(text)?.[1];
  return recorded ?? real;
}

function hookCommands(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const found = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'command' && typeof value === 'string') {
          // Command-position words only, so a path such as .../repo-tools/...
          // is not a command. Names the current package no longer ships are
          // kept: a hook calling a removed command is exactly what must fail.
          for (const [, name] of value.matchAll(/(?:^|[\s|;&(`])(repo-[a-z0-9-]+)(?=$|[\s|;&)`])/g)) found.add(name);
        } else visit(value);
      }
    }
  };
  visit(config.hooks);
  return [...found].sort();
}

function pluginScriptPaths(file) {
  let config;
  try {
    config = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const found = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if (key === 'command' && typeof value === 'string') {
          for (const [, rel] of value.matchAll(/(?:^|[\s"'])(\.\/scripts\/[^\s"';&|)`]+)(?=$|[\s"';&|)`])/g)) found.add(rel);
        } else visit(value);
      }
    }
  };
  visit(config.hooks);
  return [...found].sort();
}

// Pi records local package paths relative to its settings file. Never import
// an extension or print configuration values while inspecting the install.
function piPlugin(home, env, add) {
  const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const settings = path.join(dir, 'settings.json');
  if (!existsSync(settings)) return null;
  let packages;
  try {
    packages = JSON.parse(readFileSync(settings, 'utf8')).packages;
  } catch {
    add('plugin:pi', 'warn', 'Cannot parse Pi settings.json');
    return null;
  }
  for (const entry of Array.isArray(packages) ? packages : []) {
    const source = typeof entry === 'string' ? entry : entry?.source;
    if (typeof source !== 'string') continue;
    const npm = /^npm:@jlapenna\/repo-tools(?:@|$)/.test(source);
    if (!npm && /^[a-z]+:/i.test(source)) continue;
    const root = npm ? path.join(dir, 'npm/node_modules', manifest.name)
      : source.startsWith('~/') ? path.resolve(home, source.slice(2)) : path.resolve(dir, source);
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    } catch {
      if (!npm && path.basename(root) !== 'repo-tools') continue;
      add('plugin:pi', 'fail', `stale: missing or invalid ${root}/package.json`);
      return null;
    }
    if (pkg?.name !== manifest.name) continue;
    const plugin = './plugins/repo-tools';
    const extension = `${plugin}/pi/autonomous-work.mjs`;
    const skills = `${plugin}/skills`;
    const required = [extension, `${plugin}/scripts/repo-autonomous-work-hook.mjs`, `${skills}/autonomous-work/SKILL.md`];
    const missing = required.find(file => !statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile());
    if (missing || !pkg.pi?.skills?.includes?.(skills) || !pkg.pi?.extensions?.includes?.(extension)) {
      add('plugin:pi', 'fail', `stale: ${root} missing ${missing ?? 'Pi package resources'}`);
      return null;
    }
    const filtered = entry.skills || entry.extensions;
    const version = typeof pkg.version === 'string' ? pkg.version : null;
    add('plugin:pi', filtered || !version ? 'warn' : 'ok',
      `${version ?? 'unknown version'} at ${root}${filtered ? ' (check Pi resource filters)' : ''}`);
    return version;
  }
  return null;
}

function readPluginVersion(pluginDir) {
  for (const rel of ['plugin.json', '.claude-plugin/plugin.json', '../../package.json']) {
    const candidate = path.join(pluginDir, rel);
    if (!existsSync(candidate)) continue;
    try {
      const version = JSON.parse(readFileSync(candidate, 'utf8')).version;
      if (typeof version === 'string' && version.length > 0) return version;
    } catch {
      // try the next manifest
    }
  }
  return null;
}

function versions(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

const newest = (list) =>
  [...list].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) ?? null;

function resolveClaudePluginCachePath(claudeHome, recordedPath) {
  if (typeof recordedPath !== 'string' || !recordedPath) return null;
  const marker = '/plugins/cache/';
  const idx = recordedPath.indexOf(marker);
  if (idx === -1) return null;
  const remapped = path.join(claudeHome, 'plugins', 'cache', recordedPath.slice(idx + marker.length));
  return existsSync(remapped) ? remapped : null;
}

// This package declares one stable major with an explicit patch floor.
function nodeMeetsEngines(version, range) {
  const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!actual) return false;
  const [major, minor, patch] = actual.slice(1).map(Number);
  return range.split('||').some((alternative) => {
    const required = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(alternative.trim());
    if (!required) return false;
    const [floorMajor, floorMinor, floorPatch, ceiling] = required.slice(1).map(Number);
    return major < ceiling && (major - floorMajor || minor - floorMinor || patch - floorPatch) >= 0;
  });
}

export function diagnose({ env = process.env, cwd = process.cwd() } = {}) {
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  const home = env.HOME ?? homedir();
  const codexHome = env.CODEX_HOME ?? path.join(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude');
  const geminiHome = env.GEMINI_CONFIG_DIR ?? path.join(home, '.gemini');
  const opencodeHome = path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'opencode');

  let packageCommit = null;
  try {
    packageCommit = execFileSync('git', ['-C', packageRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // an installed package is not a git checkout
  }

  const nodeSupported = nodeMeetsEngines(process.versions.node, manifest.engines.node);
  add('runtime:node', nodeSupported ? 'ok' : 'warn', `${process.execPath} v${process.versions.node}${nodeSupported ? '' : ` (package engines require ${manifest.engines.node})`}`);
  for (const [name, required] of Object.entries(RUNTIME)) {
    const found = which(name, env);
    add(`runtime:${name}`, found ? 'ok' : required ? 'fail' : 'warn', found ?? `missing ${name} on PATH`);
  }

  const hooks = [
    ['codex', path.join(codexHome, 'hooks.json')],
    ['claude', path.join(claudeHome, 'settings.json')],
    ['antigravity', path.join(geminiHome, 'antigravity-cli', 'hooks.json')],
  ];
  const hooked = new Map();
  for (const [runtime, file] of hooks) {
    if (!existsSync(file)) continue;
    const names = hookCommands(file);
    if (names === null) {
      add(`hooks:${runtime}`, 'warn', `${file} is not valid JSON; hook commands not checked`);
      continue;
    }
    add(`hooks:${runtime}`, 'ok', `${file} calls ${names.length ? names.join(', ') : 'no repo-tools commands'}`);
    for (const name of names) hooked.set(name, [...(hooked.get(name) ?? []), runtime]);
  }

  const roots = new Set();
  for (const name of [...new Set([...commands, ...hooked.keys()])]) {
    const found = which(name, env);
    const by = hooked.get(name);
    const needed = by ? ` (required by ${by.join(' and ')} hooks)` : '';
    if (!found) {
      add(`command:${name}`, by ? 'fail' : 'warn', `missing ${name} on PATH${needed}`);
      continue;
    }
    let target;
    try {
      target = shimTarget(found);
    } catch {
      target = null;
    }
    if (!target || !existsSync(target)) {
      add(`command:${name}`, 'fail', `stale: ${found} points at missing ${target ?? 'target'}${needed}`);
      continue;
    }
    roots.add(path.dirname(path.dirname(realpathSync(target))));
    add(`command:${name}`, 'ok', `${found} -> ${target}`);
  }
  if (roots.size > 1) add('commands:install', 'warn', `commands resolve from ${roots.size} installs: ${[...roots].join(', ')}`);

  const claudePlugins = path.join(claudeHome, 'plugins', 'installed_plugins.json');
  const claudeVersions = [];
  if (existsSync(claudePlugins)) {
    try {
      const installed = JSON.parse(readFileSync(claudePlugins, 'utf8')).plugins ?? {};
      for (const [key, entries] of Object.entries(installed)) {
        if (!key.startsWith('repo-tools@')) continue;
        for (const entry of entries) {
          claudeVersions.push(entry.version);
          if (existsSync(entry.installPath)) {
            add(`plugin:claude:${key}`, 'ok', `${entry.version} at ${entry.installPath}`);
          } else {
            const remapped = resolveClaudePluginCachePath(claudeHome, entry.installPath);
            if (remapped) {
              add(`plugin:claude:${key}`, 'warn', `${entry.version} at ${remapped} (installed_plugins.json records foreign root ${entry.installPath})`);
            } else {
              add(`plugin:claude:${key}`, 'fail', `stale: ${entry.version} install path ${entry.installPath} is missing`);
            }
          }
        }
      }
    } catch {
      add('plugin:claude', 'warn', `${claudePlugins} is not valid JSON`);
    }
  }
  const codexConfig = path.join(codexHome, 'config.toml');
  let codexLatest = null;
  // Enabled unless its own section says `enabled = false`.
  const codexSection = existsSync(codexConfig)
    ? /^\[plugins\."repo-tools@[^"]+"\]\s*\n((?:(?!\[).*\n?)*)/m.exec(readFileSync(codexConfig, 'utf8'))
    : null;
  if (codexSection && !/^\s*enabled\s*=\s*false\b/m.test(codexSection[1])) {
    const cache = path.join(codexHome, 'plugins', 'cache', 'repo-tools', 'repo-tools');
    codexLatest = newest(versions(cache));
    if (codexLatest) add('plugin:codex', 'ok', `${codexLatest} at ${path.join(cache, codexLatest)}`);
    else add('plugin:codex', 'fail', `stale: repo-tools is enabled in ${codexConfig} but ${cache} has no installed version`);
  }

  const agyPluginDir = path.join(geminiHome, 'config', 'plugins', 'repo-tools');
  let agyVersion = null;
  if (existsSync(agyPluginDir)) {
    const agyManifest = path.join(agyPluginDir, 'plugin.json');
    let parsedVersion = null;
    try {
      const parsed = JSON.parse(readFileSync(agyManifest, 'utf8'));
      if (typeof parsed.version === 'string' && parsed.version.length > 0) parsedVersion = parsed.version;
    } catch {
      // handled below
    }
    if (!parsedVersion) {
      add('plugin:antigravity', 'warn', `${agyManifest} is missing or not valid JSON`);
    } else {
      const agyHooks = path.join(agyPluginDir, 'hooks.json');
      const rawScripts = existsSync(agyHooks) ? pluginScriptPaths(agyHooks) : [];
      const scripts = Array.isArray(rawScripts) && rawScripts.includes('./scripts/run-autonomous-work-hook.sh')
        ? [...new Set([...rawScripts, './scripts/repo-autonomous-work-hook.mjs'])]
        : rawScripts;
      const missingScript = Array.isArray(scripts) ? scripts.find((rel) => !existsSync(path.join(agyPluginDir, rel))) : null;
      if (scripts === null) {
        add('plugin:antigravity', 'warn', `${agyHooks} is not valid JSON`);
      } else if (missingScript) {
        add('plugin:antigravity', 'fail', `stale: ${agyHooks} points at missing ${missingScript} in ${agyPluginDir}`);
      } else {
        agyVersion = parsedVersion;
        add('plugin:antigravity', 'ok', `${agyVersion} at ${agyPluginDir}`);
      }
    }
  }

  let opencodeVersion = null;
  const opencodeLoader = ['js', 'mjs', 'ts']
    .map((ext) => path.join(opencodeHome, 'plugins', `repo-tools-autonomous-work.${ext}`))
    .find((candidate) => existsSync(candidate));
  if (opencodeLoader) {
    const candidates = [
      path.join(claudeHome, 'plugins', 'marketplaces', 'repo-tools', 'plugins', 'repo-tools', 'opencode', 'autonomous-work.mjs'),
      path.join(packageRoot, 'plugins', 'repo-tools', 'opencode', 'autonomous-work.mjs'),
    ];
    const resolved = candidates.find((candidate) => existsSync(candidate));
    if (resolved) {
      opencodeVersion = readPluginVersion(path.dirname(path.dirname(resolved)));
      add('plugin:opencode', 'ok', `${opencodeVersion ? `${opencodeVersion} via ` : ''}${opencodeLoader} -> ${resolved}`);
    } else {
      add('plugin:opencode', 'warn', `${opencodeLoader} has no resolved opencode/autonomous-work.mjs target`);
    }
  } else {
    for (const name of ['opencode.json', 'opencode.jsonc']) {
      const cfgFile = path.join(opencodeHome, name);
      if (!existsSync(cfgFile)) continue;
      const text = readFileSync(cfgFile, 'utf8');
      const match = /file:\/\/([^\s"',]+\/opencode\/autonomous-work\.mjs)/.exec(text);
      if (!match) continue;
      let targetPath;
      try {
        targetPath = fileURLToPath(`file://${match[1]}`);
      } catch {
        targetPath = match[1];
      }
      if (!existsSync(targetPath)) {
        add('plugin:opencode', 'fail', `stale: ${cfgFile} points at missing ${targetPath}`);
      } else {
        opencodeVersion = readPluginVersion(path.dirname(path.dirname(targetPath)));
        add('plugin:opencode', 'ok', `${opencodeVersion ? `${opencodeVersion} at ` : ''}${targetPath}`);
      }
      break;
    }
  }

  const installedVersions = [
    ['codex', codexLatest],
    ['claude', newest(claudeVersions)],
    ['antigravity', agyVersion],
    ['opencode', opencodeVersion],
    ['pi', piPlugin(home, env, add)],
  ].filter(([, version]) => Boolean(version));
  if (new Set(installedVersions.map(([, version]) => version)).size > 1) {
    add('plugin:versions', 'warn', installedVersions.map(([name, version]) => `${name} has ${version}`).join(', '));
  }

  let repository = null;
  try {
    repository = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // not inside a repository, or git is missing (reported above)
  }

  return {
    ok: checks.every((c) => c.status !== 'fail'),
    package: { root: packageRoot, commit: packageCommit },
    repository,
    checks,
  };
}

function main(argv) {
  if (argv.some((arg) => arg !== '--json')) {
    process.stderr.write('usage: repo-doctor [--json]\n');
    return 64;
  }
  const report = diagnose();
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    // Healthy commands collapse to one line; anything else is listed.
    const healthy = report.checks.filter((c) => commands.includes(c.name.slice('command:'.length)) && c.status === 'ok');
    const lines = [
      `repo-tools ${report.package.root}${report.package.commit ? ` @ ${report.package.commit.slice(0, 12)}` : ''}`,
      `repository: ${report.repository ?? 'none (not a git repository)'}`,
      ...report.checks
        .filter((c) => !healthy.includes(c))
        .map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`),
      `OK   commands: ${healthy.length}/${commands.length} resolve on PATH`,
      report.ok ? 'OK' : `FAIL ${report.checks.filter((c) => c.status === 'fail').map((c) => c.name).join(' ')}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return report.ok ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
