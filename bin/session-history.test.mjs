import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportHistory, renderSession } from './session-history.mjs';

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

test('a retrieval failure is an error that names no session or response', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'session-history-'));
  t.after(() => rmSync(root, { recursive: true }));
  const failing = { async get(url) {
    if (url === '/documents') return { items: [item('secret-id')], next_cursor: null };
    throw Error(`Hindsight GET ${url} failed (HTTP 404): private response`);
  } };
  await assert.rejects(exportHistory(['--out', path.join(root, 'x')], { client: failing, now, log() {} }),
    { message: 'Hindsight retrieval failed (HTTP 404). The export is incomplete.' });
  await assert.rejects(exportHistory(['--out', path.join(root, 'y'), '--days', '31'], { client: failing, now }), /1 to 30/);
});

test('counts a correction whose request came before the window, and writes only to the new directory', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'session-history-'));
  t.after(() => rmSync(root, { recursive: true }));
  const client = { async get(url) {
    if (url === '/documents') return { items: [item('a')], next_cursor: null };
    return { original_text: lines([
      { role: 'user', content: 'request', timestamp: '2026-12-13T11:59:58Z' },
      { role: 'assistant', content: 'answer', timestamp: '2026-12-13T11:59:59Z' },
      { role: 'user', content: 'No, keep the staged files', timestamp: '2026-12-13T12:00:00Z' },
    ]) };
  } };
  // link/../history is real/history, not the history directory beside the link.
  mkdirSync(path.join(root, 'real/repo'), { recursive: true });
  mkdirSync(path.join(root, 'history'));
  symlinkSync(path.join(root, 'real/repo'), path.join(root, 'link'));
  await exportHistory(['--out', `${root}/link/../history`], { client, now, log() {} });
  assert.deepEqual(readdirSync(path.join(root, 'history')), []);
  const [head, row] = readFileSync(path.join(root, 'real/history/index.tsv'), 'utf8').trimEnd().split('\n').map(r => r.split('\t'));
  const transcript = readFileSync(path.join(root, 'real/history', row[head.indexOf('file')]), 'utf8');
  assert.equal(transcript, '[+0m] user: No, keep the staged files\n');
  assert.equal(row[head.indexOf('corrections')], '1');
  assert.equal(row[head.indexOf('user_turns')], '1');
});

test('subscription notices stay in the transcript without counting as user turns or correction prompts', () => {
  const notice = '[lcars-event] github:pr:example/project#1 merged\nSubscription ' + 'a'.repeat(32) + ' has ended.';
  const wrapped = 'The lcars-notices plugin sent a message:\n' + notice.replace(' has ended.', '; active');
  const session = renderSession(lines([
    { role: 'user', content: wrapped },
    { role: 'assistant', content: 'Checking the merge.' },
    { role: 'user', content: 'No, please check the tests.' },
    { role: 'assistant', content: 'Tests passed.' },
    { role: 'user', content: notice },
    { role: 'user', content: 'No, check the other branch.' },
    { role: 'user', content: '[lcars-event] is a marker. What does it mean?' },
  ]), now);
  assert.equal(session.user_turns, 3);
  assert.equal(session.corrections, 1);
  assert.equal(session.events, 7);
  assert.ok(session.body.startsWith('[?] user: ' + wrapped + '\n'));
  assert.ok(session.body.includes('\n[?] user: ' + notice + '\n'));
});
