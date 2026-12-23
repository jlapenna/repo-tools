import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readTools } from './skill-evals-tools.mjs';
import { PiClient } from './skill-evals-pi.mjs';
import { parseArgs } from './skill-evals.mjs';
import { evaluateCases } from './skill-evals-engine.mjs';

// A real subprocess loads the actual Pi extension against the copied fixture.
// This exercises the RPC wire without requiring Pi or a provider in CI.
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'pi-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plugin = path.join(root, 'plugin'), cwd = path.join(plugin, 'evals/test');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(path.join(plugin, 'skills/example'), { recursive: true });
  writeFileSync(path.join(plugin, 'skills/example/SKILL.md'), 'Use the fixture');
  writeFileSync(path.join(cwd, 'case.yaml'), JSON.stringify({
    name: 'test', runs: 1,
    execution: { prompt: 'Do it', allowed_tools: ['Skill', 'Read'], max_turns: 1, timeout_seconds: 10 },
    graders: [{ name: 'skill-fired', input_match: 'example' }, { name: 'rubric', type: 'llm', criteria: 'Use fixture' }],
  }));
  const binary = path.join(root, 'pi.mjs');
  writeFileSync(binary, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
assert.equal(process.env.HOME, process.cwd());
assert.equal(process.env.UNRELATED_KEY, undefined);
assert.equal(process.env.FIXTURE_KEY, 'ok');
for (const flag of ['--no-approve', '--no-session', '--no-extensions', '--no-mcp', '--no-builtin-tools', '--no-context-files', '--no-skills']) assert.ok(args.includes(flag));
const tools = {};
if (args.includes('--extension')) {
  const extension = await import(args[args.indexOf('--extension') + 1]);
  extension.default({ registerTool: def => tools[def.name] = def, getActiveTools: () => Object.keys(tools), on: (_, fn) => fn() });
} else assert.ok(args.includes('--no-tools'));
const send = obj => console.log(JSON.stringify(obj));
let model;
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === 'set_model') {
    model = msg.modelId;
    send({ type: 'response', command: msg.type, success: true, data: { provider: msg.provider, id: model === 'wrong' ? 'other' : model } });
    continue;
  }
  assert.equal(msg.type, 'prompt');
  appendFileSync(import.meta.dirname + '/runs', JSON.stringify([process.cwd(), model, Object.keys(tools)]) + '\\n');
  if (model === 'timeout') continue;
  if (model === 'limit') send({ type: 'response', success: false, error: 'quota reached SECRET' });
  if (tools.Skill) {
    const args = { skill: 'example' };
    send({ type: 'tool_execution_start', toolName: 'Skill', toolCallId: 'a', args });
    const result = await tools.Skill.execute('a', args);
    send({ type: 'tool_execution_end', toolName: 'Skill', toolCallId: 'a', result, isError: false });
    await assert.rejects(tools.Read.execute('b', { path: '/etc/passwd' }), /limit exceeded|outside/);
  }
  if (model === 'visibility') {
    assert.deepEqual(Object.keys(tools), ['Read']);
    const fixture = await tools.Read.execute('a', { path: 'resources/probe.log' });
    assert.equal(fixture.content[0].text, 'fixture');
    const skill = tools.Read.execute('b', { path: 'skills/example/SKILL.md' });
    if (msg.message.includes('No skills are available')) await assert.rejects(skill, /not supplied|outside/);
    else assert.equal((await skill).content[0].text, 'Use the fixture');
  }
  const text = model === 'judge' ? JSON.stringify({ passed: true, explanation: 'ok' }) : 'done';
  send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } });
  send({ type: 'agent_settled', aborted: false });
}`, { mode: 0o700 });
  const env = { PATH: process.env.PATH, REPO_EVAL_PI_BINARY: binary, REPO_EVAL_PI_ENV: 'FIXTURE_KEY', FIXTURE_KEY: 'ok', UNRELATED_KEY: 'secret' };
  const client = new PiClient(env);
  const results = path.join(root, 'results.json');
  const run = options => evaluateCases(plugin, results, { model: 'local/case', judgeModel: 'local/judge', threshold: 1, ...options },
    { client, provider: 'pi', cost: () => null });
  const runs = () => readFileSync(path.join(root, 'runs'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { run, runs, results: () => JSON.parse(readFileSync(results)), client, plugin, cwd };
}

test('Pi runs shared cases, ablation and independent judges in separate disposable homes', async t => {
  assert.equal(parseArgs(['--runner', 'pi']).runner, 'pi');
  const f = fixture(t);
  assert.equal(await f.run({ ablation: 'with-without' }), 0);
  assert.equal(f.results().cases[0].aggregates.withoutScore, 1);
  assert.equal(f.results().costUsd, null);
  const runs = f.runs();
  assert.deepEqual(runs.map(([, model, tools]) => [model, tools]), [
    ['case', ['Skill', 'Read']], ['judge', []], ['case', ['Read']], ['judge', []],
  ]);
  assert.equal(new Set(runs.map(([dir]) => dir)).size, 4);
  for (const [dir] of runs) assert.equal(existsSync(dir), false);
});

test('Pi exposes skill files only on the with arm when both arms allow just Read', async t => {
  const f = fixture(t);
  mkdirSync(path.join(f.cwd, 'resources'));
  writeFileSync(path.join(f.cwd, 'resources/probe.log'), 'fixture');
  const file = path.join(f.cwd, 'case.yaml'), spec = JSON.parse(readFileSync(file));
  spec.execution.allowed_tools = ['Read'];
  spec.execution.max_turns = 2;
  spec.graders = spec.graders.filter(g => g.name !== 'skill-fired');
  writeFileSync(file, JSON.stringify(spec));
  assert.equal(await f.run({ model: 'local/visibility', ablation: 'with-without' }), 0, JSON.stringify(f.results()));
  assert.equal(f.runs().length, 4);
});

test('Pi returns partial before grading unknown costs and suppresses provider diagnostics', async t => {
  const f = fixture(t);
  assert.equal(await f.run({ maxCostUsd: 1 }), 2);
  assert.equal(f.runs().length, 1);
  assert.equal(await f.run({ model: 'local/limit' }), 2);
  assert.equal(f.results().partialReason, 'provider-limit');
  assert.doesNotMatch(JSON.stringify(f.results()), /SECRET/);
});

test('Pi refuses model mismatch, excessive calls and timed-out turns', async t => {
  const { client, plugin, cwd } = fixture(t);
  const req = { plugin, cwd, tools: readTools(plugin, cwd), allowed: ['Skill'], timeout: 10, maxCalls: 0, model: 'local/case' };
  await assert.rejects(client.run({ ...req, model: 'local/wrong' }), /requested model/);
  await assert.rejects(client.run(req), /tool-call limit/);
  await assert.rejects(client.run({ ...req, model: 'local/timeout', timeout: 0.3 }), /timed out/);
});
