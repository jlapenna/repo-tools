import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportHistory } from './session-history.mjs';

const now = Date.parse('2026-12-20T12:00:00Z');
const lines = events => events.map(e => JSON.stringify(e)).join('\n');
const item = (id, extra) => ({ id: 'conversation:' + id, updated_at: new Date(now).toISOString(), ...extra });

test('exports in-window sessions with an index and prints counts only', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'session-history-'));
  t.after(() => rmSync(root, { recursive: true }));
  const docs = {
    a: lines([
      { role: 'user', content: 'too old', timestamp: '2026-12-01T00:00:00Z' },
      { role: 'system', content: 'hidden prompt', timestamp: '2026-12-20T10:00:00Z' },
      { role: 'user', content: 'private request', timestamp: '2026-12-20T10:00:00Z' },
      { role: 'action', content: 'Bash ls', timestamp: '2026-12-20T10:05:00Z' },
      { role: 'assistant', content: 'done', timestamp: '2026-12-20T10:06:00Z' },
      { role: 'user', content: 'No, keep the file', timestamp: '2026-12-20T10:30:00Z' },
    ]),
    b: lines([{ role: 'user', content: 'review', timestamp: '2026-12-20T11:00:00' }]),
    bad: 'not json',
  };
  const client = { async get(url) {
    if (url !== '/documents') return { original_text: docs[decodeURIComponent(url).split(':')[1]] };
    return { next_cursor: null, items: [item('a'), item('bad'), item('big', { text_length: 3e6 }),
      item('b', { document_metadata: { lcars_run_id: 'work:1/r1', lcars_mode: 'review', lcars_pipeline: 'codex' } })] };
  } };
  const out = path.join(root, 'history'), output = [];
  await exportHistory(['--out', out], { client, now, log: line => output.push(line) });
  assert.equal(statSync(out).mode & 0o777, 0o700);
  const [head, ...rows] = readFileSync(path.join(out, 'index.tsv'), 'utf8').trimEnd().split('\n').map(r => r.split('\t'));
  const [first, second] = rows.map(r => Object.fromEntries(head.map((key, i) => [key, r[i]])));
  assert.equal(rows.length, 2);
  assert.deepEqual([first.kind, first.minutes, first.actions, first.corrections, first.longest_gap_minutes], ['interactive', '30', '1', '1', '24']);
  assert.deepEqual([second.kind, second.mode, second.pipeline, second.run], ['fleet', 'review', 'codex', 'work:1/r1']);
  const body = readFileSync(path.join(out, first.file), 'utf8');
  assert.match(body, /^\[\+0m\] user: private request\n\[\+5m\] action: Bash ls\n/);
  assert.doesNotMatch(body, /too old|hidden prompt/);
  assert.match(output.join('\n'), /exported 2, unreadable 1, oversized 1/);
  assert.doesNotMatch(output.join('\n'), /private/);
  await assert.rejects(exportHistory(['--out', out], { client, now, log() {} }), /EEXIST/);
});

test('a failed listing is an error, never an empty history', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'session-history-'));
  t.after(() => rmSync(root, { recursive: true }));
  const client = { async get() { throw Error('HTTP 500'); } };
  await assert.rejects(exportHistory(['--out', path.join(root, 'x')], { client, now, log() {} }), /HTTP 500/);
  await assert.rejects(exportHistory(['--out', path.join(root, 'y'), '--days', '31'], { client, now }), /1 to 30/);
});
