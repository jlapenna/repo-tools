// Offline authoring only. Never execute transcript text or task files.
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';

const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const correction = /^(?:no[,.!]|you (?:missed|forgot|ignored|should have)\b|(?:that|this) (?:failed|is wrong|didn't work|didn’t work)\b|that's wrong\b|instead,)/i;

export function corrections(session, selected, cutoff) {
  if (selected !== undefined && !/^[1-9]\d*$/.test(selected)) throw Error('--correction requires a positive user turn number');
  const messages = session?.events ?? session?.messages;
  if (!Array.isArray(messages)) throw Error('Expected a session with events or messages');
  const cases = new Map();
  let prompt, answered = false, turn = 0;
  for (const event of messages) {
    if (session.events && event?.kind !== 'text') {
      // Never pair user turns across a gap in the transcript.
      if (event?.kind === 'elision') prompt = undefined;
      continue;
    }
    if (typeof event?.text !== 'string' || !event.text.trim()) continue;
    if (event.role === 'assistant') answered = true;
    if (event.role !== 'user') continue;
    turn++;
    const text = event.text.trim();
    if (prompt && answered && (cutoff === undefined || event.time >= cutoff) &&
        (selected ? turn === Number(selected) : correction.test(text))) {
      const id = createHash('sha256').update(JSON.stringify([prompt, text])).digest('hex').slice(0, 12);
      cases.set(id, { name: 'correction-' + id, prompt, assertions: [text] });
    }
    prompt = text;
    answered = false;
  }
  return [...cases.values()];
}

const files = ['task.toml', 'environment/Dockerfile', 'tests/test.sh', 'solution/solve.sh'];

function exportTasks(file, suite, out) {
  if (!Array.isArray(suite?.harbor) || !suite.harbor.length) throw Error('Expected a nonempty harbor array');
  const names = new Set();
  const tasks = suite.harbor.map(task => {
    const { name, prompt } = task ?? {};
    if (typeof name !== 'string' || !namePattern.test(name) || names.has(name)) throw Error('Invalid or duplicate Harbor task name');
    names.add(name);
    if (typeof prompt !== 'string' || !prompt.trim()) throw Error('Missing Harbor prompt for ' + name);
    const sources = files.map(relative => {
      const source = path.join(path.dirname(file), 'harbor', name, relative);
      let current = path.dirname(file);
      for (const part of ['harbor', name, ...relative.split('/')]) {
        current = path.join(current, part);
        const stat = lstatSync(current);
        if (!(current === source ? stat.isFile() : stat.isDirectory())) throw Error('Invalid Harbor template path ' + source);
      }
      return [relative, readFileSync(source)];
    });
    return { name, prompt, sources };
  });
  mkdirSync(out, { mode: 0o700 });
  for (const { name, prompt, sources } of tasks) {
    const target = path.join(out, name);
    mkdirSync(target);
    writeFileSync(path.join(target, 'instruction.md'), prompt.trim() + '\n');
    for (const [relative, bytes] of sources) {
      const dest = path.join(target, relative);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, bytes, { mode: relative.endsWith('.sh') ? 0o755 : 0o644 });
    }
  }
  return tasks.length;
}

export function author(command, args, log) {
  const candidate = command === 'candidates';
  const required = candidate ? ['session', 'skill', 'out'] : ['evals', 'out'];
  const keys = candidate ? [...required, 'correction'] : required;
  const { values } = parseArgs({ args, options: Object.fromEntries(keys.map(k => [k, { type: 'string' }])) });
  for (const key of required) if (!values[key]) throw Error(command + ' requires --' + key);
  let data;
  try {
    data = JSON.parse(readFileSync(values.session ?? values.evals, 'utf8'));
  } catch {
    // JSON syntax errors can include a fragment of a private transcript.
    throw Error('Cannot read input JSON');
  }
  if (candidate) {
    if (!namePattern.test(values.skill)) throw Error('Invalid skill name');
    const result = { skill_name: values.skill, evals: corrections(data, values.correction) };
    if (!result.evals.length) throw Error('No matching user correction after an assistant answer');
    writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    log('Private candidates for review: ' + result.evals.length);
  } else {
    log('Exported Harbor tasks: ' + exportTasks(values.evals, data, values.out));
  }
  return 0;
}
