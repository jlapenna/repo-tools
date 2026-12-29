#!/usr/bin/env node
// Export a repository's recent agent sessions as readable transcripts, so a
// retrospective can study what agents did instead of guessing.
//
// Usage: repo-session-history --out <new directory> [--days 7] [--expect-bank <bank>]
//
// Reads the conversations Hindsight retained for this repository, interactive
// and LCARS-dispatched, and writes one text file per session plus index.tsv.
// Transcripts are private: the directory is 0700 and must stay outside Git.
// Only counts are printed. Exit 1 means the listing failed and nothing complete
// was written; sessions that could not be read are counted, not hidden.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { conversationClient, daysBefore, eventTime, recentConversations } from './conversations.mjs';
import { corrections } from './skill-evals-author.mjs';

const columns = ['file', 'kind', 'mode', 'pipeline', 'started', 'minutes', 'user_turns', 'actions', 'corrections', 'longest_gap_minutes', 'chars', 'run'];

// Subscription deliveries can arrive in the user role, directly or via the
// notices plugin. Require the subscription line too so mentions still count.
function isNotice(text) {
  return /^(?:The lcars-notices plugin sent a message:\r?\n)?\[lcars-event\] /.test(text) &&
    /^Subscription [a-f0-9]{32}(?:;| has ended\.)/m.test(text);
}

/** One session's in-window events as text, with the index facts about it. */
export function renderSession(text, cutoff) {
  const events = [], conversation = [];
  let userTurns = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (typeof event?.role !== 'string' || typeof event.content !== 'string') throw Error('Unsupported transcript');
    if (['system', 'developer'].includes(event.role)) continue;
    // Legacy transcripts carry no event times; the caller checked their update time.
    const time = event.timestamp === undefined ? undefined : eventTime(event.timestamp);
    const entry = { role: event.role, text: event.content, time };
    const inWindow = time === undefined || time >= cutoff;
    if (inWindow) events.push(entry);
    if (entry.role === 'user' && isNotice(entry.text)) continue;
    // A correction can answer something said just before the window.
    conversation.push({ ...entry, time: time ?? cutoff });
    if (inWindow && entry.role === 'user') userTurns++;
  }
  const times = events.map(e => e.time).filter(t => t !== undefined);
  const start = times[0];
  let gap = 0;
  for (let i = 1; i < times.length; i++) gap = Math.max(gap, times[i] - times[i - 1]);
  const minutes = ms => Math.round(ms / 60000);
  return {
    events: events.length,
    body: events.map(e => `[${e.time === undefined ? '?' : '+' + minutes(e.time - start) + 'm'}] ${e.role}: ${e.text}`).join('\n') + '\n',
    started: start === undefined ? '' : new Date(start).toISOString(),
    minutes: start === undefined ? '' : minutes(times.at(-1) - start),
    user_turns: userTurns,
    actions: events.filter(e => e.role === 'action').length,
    corrections: corrections({ messages: conversation }, undefined, cutoff).length,
    longest_gap_minutes: minutes(gap),
  };
}

export async function exportHistory(args, { client, log = console.log, now = Date.now() } = {}) {
  const { values } = parseArgs({ args, options: {
    days: { type: 'string', default: '7' }, out: { type: 'string' }, 'expect-bank': { type: 'string' },
  } });
  if (!values.out) throw Error('--out <new directory> is required');
  const cutoff = daysBefore(values.days, now);
  client ??= conversationClient(values['expect-bank']);
  mkdirSync(values.out, { mode: 0o700 });
  // path.join would resolve `link/..` differently from the directory just made.
  const out = realpathSync.native(values.out);
  const rows = [], problems = { oversized: 0, unreadable: 0 };
  try {
    for await (const { item, text, problem } of recentConversations(client, cutoff)) {
      if (problem) { problems[problem]++; continue; }
      let session;
      try { session = renderSession(text, cutoff); } catch { problems.unreadable++; continue; }
      if (!session.events) continue;
      const meta = item.document_metadata ?? {};
      const file = String(rows.length + 1).padStart(4, '0') + '.txt';
      writeFileSync(path.join(out, file), session.body, { flag: 'wx', mode: 0o600 });
      const { body, ...facts } = session;
      rows.push({ ...facts, file, chars: body.length, kind: meta.lcars_run_id ? 'fleet' : 'interactive',
        mode: meta.lcars_mode ?? '', pipeline: meta.lcars_pipeline ?? '', run: meta.lcars_run_id ?? '' });
    }
  } catch (error) {
    if (error.code) throw error;
    // A client error quotes the document's ID and the response.
    const status = /\(HTTP (\d{3})\)/.exec(error.message)?.[1];
    throw Error(`Hindsight retrieval failed${status ? ` (HTTP ${status})` : ''}. The export is incomplete.`);
  }
  const cell = value => String(value).replace(/\s+/g, ' ');
  writeFileSync(path.join(out, 'index.tsv'),
    [columns, ...rows.map(row => columns.map(c => cell(row[c])))].map(r => r.join('\t')).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  const groups = Map.groupBy(rows, row => [row.kind, row.mode, row.pipeline].filter(Boolean).join(' '));
  const sum = (list, key) => list.reduce((total, row) => total + Number(row[key] || 0), 0);
  log([
    `Sessions exported ${rows.length}, unreadable ${problems.unreadable}, oversized ${problems.oversized}`,
    ...[...groups].sort((a, b) => b[1].length - a[1].length).map(([name, list]) =>
      `- ${name}: ${list.length} sessions, ${sum(list, 'minutes')} minutes, ${sum(list, 'actions')} actions, ${sum(list, 'corrections')} corrections`),
  ].join('\n'));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await exportHistory(process.argv.slice(2)); }
  catch (error) { console.error(`repo-session-history: ${error.message}`); process.exitCode = 1; }
}
