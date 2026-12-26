// Read a repository's recent Hindsight conversation documents.
import { createHindsightClient, resolveHindsightConnection } from '../plugins/repo-tools/scripts/repo-hindsight-dream.mjs';

const maxBytes = 2 * 1024 * 1024;

/** Window start for a `--days` value. */
export function daysBefore(days, now) {
  if (!/^(?:[1-9]|[12]\d|30)$/.test(days)) throw Error('--days must be 1 to 30');
  return now - Number(days) * 86400000;
}

/** The configured bank's client, refusing a bank other than `expected`. */
export function conversationClient(expected) {
  const conn = resolveHindsightConnection();
  if (expected && expected !== conn.bankId) throw Error('Unexpected Hindsight bank');
  return createHindsightClient(conn);
}

/** Yield `{ item, text }` for each conversation updated since `cutoff`, or
 *  `{ item, problem }` when a document is `oversized` or `unreadable`. A failed
 *  or inconsistent listing throws, so a partial scan never looks complete. */
export async function* recentConversations(client, cutoff, accept = () => true) {
  const seen = new Set(), cursors = new Set();
  let cursor;
  do {
    if (cursors.has(cursor) || cursors.size >= 100) throw Error('Conversation listing did not end');
    cursors.add(cursor);
    const page = await client.get('/documents', { query: { q: 'conversation:', limit: 100, cursor } });
    if (!Array.isArray(page.items) || !Object.hasOwn(page, 'next_cursor')) throw Error('Unexpected conversation listing');
    const pending = [];
    let older = false;
    for (const item of page.items) {
      if (!item.id.startsWith('conversation:') || seen.has(item.id)) continue;
      seen.add(item.id);
      const time = Date.parse(item.updated_at);
      if (!Number.isFinite(time)) throw Error('Conversation without an update time');
      if (time < cutoff) { older = true; continue; }
      if (!accept(item)) continue;
      if (item.text_length > maxBytes) { yield { item, problem: 'oversized' }; continue; }
      pending.push(item);
    }
    for (let i = 0; i < pending.length; i += 3) {
      const batch = pending.slice(i, i + 3);
      const docs = await Promise.all(batch.map(item => client.get('/documents/' + encodeURIComponent(item.id))));
      for (const [n, doc] of docs.entries()) {
        const item = batch[n], text = doc?.original_text;
        if (typeof text !== 'string' || !text.trim()) yield { item, problem: 'unreadable' };
        else if (Buffer.byteLength(text) > maxBytes) yield { item, problem: 'oversized' };
        else yield { item, text };
      }
    }
    cursor = older ? null : page.next_cursor;
  } while (cursor);
}

/** Milliseconds of an event timestamp; one without a zone is UTC. */
export function eventTime(ts) {
  if (typeof ts !== 'string' || !ts) throw Error('Invalid event timestamp');
  const time = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(ts) ? ts : ts + 'Z');
  if (!Number.isFinite(time)) throw Error('Invalid event timestamp');
  return time;
}
