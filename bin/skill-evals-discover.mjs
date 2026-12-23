// Read conversation JSONL locally. The scheduled caller sees no transcript text.
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHindsightClient, resolveHindsightConnection } from '../plugins/repo-tools/scripts/repo-hindsight-dream.mjs';
import { corrections } from './skill-evals-author.mjs';

const maxBytes = 2 * 1024 * 1024;
const topics = [
  ['checkout', /\b(worktree|checkout|git|branch)\b/i],
  ['ci-review', /\b(ci|pull request|pr|checks|merge)\b/i],
  ['tests', /\b(tests?|probe|assertions?|evals?)\b/i],
  ['automation', /\b(schedule|cron|timer|jobs?|mcp)\b/i],
];
function topic(entry) {
  const text = [entry.prompt, ...entry.assertions].join(' ');
  return topics.find(([, match]) => match.test(text))?.[0] ?? 'other';
}

function fromDocument(text, cutoff) {
  const messages = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (['system', 'developer', 'tool', 'action'].includes(event?.role)) continue;
    if (!['user', 'assistant'].includes(event?.role)) throw Error();
    if (typeof event.content !== 'string') throw Error();
    const ts = event.timestamp;
    // Legacy conversations have only a document update time, checked by the caller.
    if (ts === undefined) {
      messages.push({ role: event.role, text: event.content, time: cutoff });
      continue;
    }
    if (typeof ts !== 'string' || !ts) throw Error();
    const time = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(ts) ? ts : ts + 'Z');
    if (!Number.isFinite(time)) throw Error();
    messages.push({ role: event.role, text: event.content, time });
  }
  // A correction can refer to an answer from just before the scan window.
  return corrections({ messages }, undefined, cutoff);
}

export async function discover(args, { client, log = console.log, now = Date.now() } = {}) {
  const { values } = parseArgs({ args, options: {
    days: { type: 'string', default: '7' }, out: { type: 'string' }, 'expect-bank': { type: 'string' },
  } });
  if (!/^(?:[1-9]|[12]\d|30)$/.test(values.days)) throw Error('--days must be 1 to 30');
  if (!client) {
    const conn = resolveHindsightConnection();
    if (values['expect-bank'] && values['expect-bank'] !== conn.bankId) throw Error('Unexpected Hindsight bank');
    client = createHindsightClient(conn);
  }
  const cutoff = now - Number(values.days) * 86400000;
  const candidates = new Map(), seen = new Set(), cursors = new Set();
  let scanned = 0, oversized = 0, unreadable = 0, cursor;
  try {
    do {
      if (cursors.has(cursor) || cursors.size >= 100) throw Error();
      cursors.add(cursor);
      const page = await client.get('/documents', { query: { q: 'conversation:', limit: 100, cursor } });
      if (!Array.isArray(page.items) || !Object.hasOwn(page, 'next_cursor')) throw Error();
      const pending = [];
      let older = false;
      for (const item of page.items) {
        if (!item.id.startsWith('conversation:') || seen.has(item.id)) continue;
        seen.add(item.id);
        const time = Date.parse(item.updated_at);
        if (!Number.isFinite(time)) throw Error();
        if (time < cutoff) { older = true; continue; }
        if (item.document_metadata?.lcars_run_id) continue;
        if (item.text_length > maxBytes) { oversized++; continue; }
        pending.push(item.id);
      }
      for (let i = 0; i < pending.length; i += 3) {
        const docs = await Promise.all(pending.slice(i, i + 3).map(id =>
          client.get('/documents/' + encodeURIComponent(id))));
        for (const doc of docs) {
          const text = doc?.original_text;
          if (typeof text !== 'string' || !text.trim()) { unreadable++; continue; }
          if (Buffer.byteLength(text) > maxBytes) { oversized++; continue; }
          try {
            for (const entry of fromDocument(text, cutoff)) candidates.set(entry.name, entry);
            scanned++;
          } catch { unreadable++; }
        }
      }
      cursor = older ? null : page.next_cursor;
    } while (cursor);
  } catch {
    throw Error('Incomplete conversation retrieval. No drafts published.');
  }
  const summary = 'Conversations scanned ' + scanned + ', unreadable ' + unreadable + ', oversized ' + oversized;
  if (unreadable || oversized) throw Error(summary + '. Incomplete discovery.');
  const evals = [...candidates.values()].sort((a,b) => a.name.localeCompare(b.name));
  if (values.out) writeFileSync(values.out, JSON.stringify({ evals }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  log([summary, 'Candidates for human review ' + evals.length, ...evals.map(e => '- ' + e.name + ' (' + topic(e) + ')')].join('\n'));
}

// The repository job runs its reviewed checkout before package installation.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await discover(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
