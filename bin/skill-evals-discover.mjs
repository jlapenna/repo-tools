// Read conversation JSONL locally. The scheduled caller sees no transcript text.
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { conversationClient, daysBefore, eventTime, recentConversations } from './conversations.mjs';
import { corrections } from './skill-evals-author.mjs';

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
    messages.push({ role: event.role, text: event.content, time: eventTime(ts) });
  }
  // A correction can refer to an answer from just before the scan window.
  return corrections({ messages }, undefined, cutoff);
}

export async function discover(args, { client, log = console.log, now = Date.now() } = {}) {
  const { values } = parseArgs({ args, options: {
    days: { type: 'string', default: '7' }, out: { type: 'string' }, 'expect-bank': { type: 'string' },
  } });
  const cutoff = daysBefore(values.days, now);
  client ??= conversationClient(values['expect-bank']);
  const candidates = new Map(), problems = { oversized: 0, unreadable: 0 };
  let scanned = 0;
  try {
    const interactive = item => !item.document_metadata?.lcars_run_id;
    for await (const { text, problem } of recentConversations(client, cutoff, interactive)) {
      if (problem) { problems[problem]++; continue; }
      try {
        for (const entry of fromDocument(text, cutoff)) candidates.set(entry.name, entry);
        scanned++;
      } catch { problems.unreadable++; }
    }
  } catch {
    throw Error('Incomplete conversation retrieval. No drafts published.');
  }
  const { oversized, unreadable } = problems;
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
