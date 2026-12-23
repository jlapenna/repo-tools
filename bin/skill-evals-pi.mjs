// Pi's native RPC protocol uses LF-delimited JSON. Each case and each judge
// get a separate process with no inherited agent state or project resources.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBinary, parseOptions, providerLimited } from './skill-evals-acp.mjs';
import { evaluateCases } from './skill-evals-engine.mjs';

const extension = fileURLToPath(new URL('./skill-evals-pi-extension.mjs', import.meta.url));

function modelParts(model) {
  const match = /^([^/\s]+)\/(\S+)$/.exec(model);
  if (!match) throw Error('Pi requires provider/model-id');
  return { provider: match[1], modelId: match[2] };
}

export function piOptions(args) {
  const options = parseOptions(args);
  modelParts(options.model);
  modelParts(options.judgeModel);
  return options;
}

function prepare(root, env, { plugin, cwd, allowed, tools, maxCalls }) {
  const agent = path.join(root, 'agent');
  mkdirSync(agent);
  const childEnv = { HOME: root, PI_CODING_AGENT_DIR: agent, REPO_SKILL_EVALS_ACTIVE: '1' };
  for (const name of ['PATH', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS']) {
    if (env[name]) childEnv[name] = env[name];
  }
  for (const name of (env.REPO_EVAL_PI_ENV || '').split(',').filter(Boolean)) {
    if (!/^[A-Z][A-Z0-9_]*(?:KEY|TOKEN)$/.test(name) || !env[name]) throw Error('Invalid or missing Pi credential variable');
    childEnv[name] = env[name];
  }
  if (env.REPO_EVAL_PI_MODELS) copyFileSync(env.REPO_EVAL_PI_MODELS, path.join(agent, 'models.json'));
  writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }));
  const args = ['--mode', 'rpc', '--offline', '--no-session', '--no-approve', '--no-context-files',
    '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-extensions', '--no-builtin-tools'];
  if (allowed?.length) {
    writeFileSync(path.join(root, 'tools.json'), JSON.stringify({ plugin, cwd, allowed, skills: tools?.withSkills, maxCalls }));
    args.push('--extension', extension);
  } else args.push('--no-tools');
  return { args, childEnv };
}

async function* records(stdout) {
  let buffer = '';
  for await (const chunk of stdout.setEncoding('utf8')) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim()) yield JSON.parse(line);
    }
    if (buffer.length > 16 * 1024 * 1024) throw Error('Oversized Pi event');
  }
}

function failure(detail) {
  const providerLimit = providerLimited({ message: detail }) || /\b429\b/.test(detail);
  return Object.assign(Error(providerLimit ? 'Pi provider limit' : 'Pi request failed'), { providerLimit });
}
const text = content => content.filter(part => part.type === 'text').map(part => part.text).join('\n');

export class PiClient {
  constructor(env = process.env) { this.env = env; }
  async initialize() {}
  async close() {}
  async run(request) {
    const { allowed = [], model, instructions, prompt, outputSchema, timeout, maxCalls, evidenceFile } = request;
    const { provider, modelId } = modelParts(model);
    const root = mkdtempSync(path.join(tmpdir(), 'repo-eval-pi-'));
    const trace = [], usage = [], pending = new Map();
    const record = event => {
      trace.push(event);
      if (evidenceFile) appendFileSync(evidenceFile, JSON.stringify(event) + '\n');
    };
    let child, timer, expired = false, selected = false, last, calls = 0;
    const stop = () => {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    };
    try {
      if (evidenceFile) writeFileSync(evidenceFile, '', { mode: 0o600 });
      const { args, childEnv } = prepare(root, this.env, request);
      child = spawn(nativeBinary('pi', this.env), args, {
        cwd: root, env: childEnv, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
      child.stdin.on('error', stop);
      await once(child, 'spawn');
      timer = setTimeout(() => { expired = true; stop(); }, timeout * 1000);
      const send = command => child.stdin.write(JSON.stringify(command) + '\n');
      send({ type: 'set_model', provider, modelId });
      for await (const event of records(child.stdout)) {
        if (event.type === 'response') {
          if (!event.success) throw failure(event.error);
          if (event.command !== 'set_model' || selected) continue;
          if (event.data?.provider !== provider || event.data?.id !== modelId) throw Error('Pi did not select the requested model');
          if (allowed.length) {
            const active = JSON.parse(readFileSync(path.join(root, 'active.json'), 'utf8'));
            if (active.sort().join() !== [...allowed].sort().join()) throw Error('Unexpected Pi eval tools');
          }
          selected = true;
          record({ event: 'native.session', harness: 'pi', model });
          const schema = outputSchema ? 'Return JSON matching this schema: ' + JSON.stringify(outputSchema) + '\n' : '';
          send({ type: 'prompt', message: instructions + '\n' + schema + prompt });
        } else if (event.type === 'tool_execution_start') {
          if (++calls > maxCalls) throw Error('Eval tool-call limit exceeded');
          if (!allowed.includes(event.toolName)) throw Error('Unexpected Pi tool call');
          pending.set(event.toolCallId, { tool: event.toolName, arguments: event.args });
        } else if (event.type === 'tool_execution_end') {
          const call = pending.get(event.toolCallId);
          if (!call || call.tool !== event.toolName) throw Error('Unexpected Pi tool result');
          pending.delete(event.toolCallId);
          record({ ...call, ...(event.isError ? { error: 'Tool failed' } : { output: text(event.result.content) }) });
        } else if (event.type === 'message_end' && event.message.role === 'assistant') {
          last = event.message;
          if (last.stopReason === 'error') throw failure(last.errorMessage);
          usage.push(last.usage ?? null);
        } else if (event.type === 'agent_settled') {
          if (!selected || event.aborted || pending.size || last?.stopReason !== 'stop' || !text(last.content).trim()) {
            throw Error('Pi stopped without a final response');
          }
          return { answer: text(last.content), trace, usage, native: { harness: 'pi', model } };
        }
      }
      throw Error(expired ? 'Pi eval timed out' : 'Pi exited before settling');
    } catch (error) {
      // JSON parse errors can contain provider diagnostics.
      const safe = error instanceof SyntaxError ? Error('Invalid Pi RPC output') : error;
      throw Object.assign(safe, { trace, usage });
    } finally {
      clearTimeout(timer);
      stop();
      if (child?.pid && child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      rmSync(root, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [plugin, file, ...args] = process.argv.slice(2);
  try {
    process.exitCode = await evaluateCases(plugin, file, piOptions(args), {
      provider: 'pi', createClient: () => new PiClient(), cost: () => null,
    });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
