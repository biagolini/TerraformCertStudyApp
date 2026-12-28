/**
 * Pure helpers of the offline-first sync layer (StorageService), kept apart so
 * they can be unit-tested without IndexedDB or a network.
 *
 * The outbox is the durable journal of writes the API has not accepted yet.
 * One entry per item (`kind:id`): a later write to the same item replaces the
 * earlier one but keeps its place in line (`seq`), so a note's metadata row is
 * still sent before its body, a bank before its questions, and a create
 * before its delete. Every write is a full-object PUT or a DELETE by id, so
 * replaying an entry after an interrupted sync is idempotent and never
 * duplicates a record (ids are client-generated UUIDs).
 */
export type OutboxKind =
  | 'packs'
  | 'banks'
  | 'authors'
  | 'questions'
  | 'notes'
  | 'scripts'
  | 'chats'
  | 'settings'
  | 'profile'
  | 'attempts'
  | 'noteContent';

export interface OutboxEntry {
  key: string;
  kind: OutboxKind;
  id: string;
  method: 'PUT' | 'DELETE';
  /** API path, query string included. */
  path: string;
  body?: unknown;
  seq: number;
  /** Bumped on every write to the entry, so a send that raced with a newer
   * edit does not delete the newer one when it succeeds. */
  rev: number;
  queuedAt: number;
}

/** Collections of the GET /data dataset that are arrays of items with an id. */
export const ITEM_KINDS = ['packs', 'banks', 'authors', 'questions', 'notes', 'scripts', 'chats'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export function outboxKey(kind: OutboxKind, id: string): string {
  return `${kind}:${id}`;
}

/** A new entry, or the existing one updated in place (same seq, next rev). */
export function coalesce(
  existing: OutboxEntry | undefined,
  next: Omit<OutboxEntry, 'key' | 'seq' | 'rev' | 'queuedAt'>,
  seq: number,
  now: number,
): OutboxEntry {
  return {
    ...next,
    key: outboxKey(next.kind, next.id),
    seq: existing?.seq ?? seq,
    rev: (existing?.rev ?? 0) + 1,
    queuedAt: existing?.queuedAt ?? now,
  };
}

export function inSendOrder(entries: Iterable<OutboxEntry>): OutboxEntry[] {
  return [...entries].sort((a, b) => a.seq - b.seq);
}

type Dataset = Partial<Record<ItemKind, { id: string }[]>> & { settings?: unknown; profile?: unknown };

/** The dataset as the user last left it: `data` (a stored or downloaded
 * snapshot) with every pending write laid over it. Runs at boot, so edits
 * whose snapshot write was lost when the tab died are not lost, and after a
 * download, so edits made while it was in flight stay on screen. */
export function overlayOutbox<T extends Dataset>(data: T, entries: Iterable<OutboxEntry>): T {
  const out = { ...data };
  for (const e of inSendOrder(entries)) {
    if ((ITEM_KINDS as readonly string[]).includes(e.kind)) {
      const kind = e.kind as ItemKind;
      const list = (out[kind] ?? []).filter((item) => item.id !== e.id);
      if (e.method === 'PUT' && e.body) list.push(e.body as { id: string });
      (out as Dataset)[kind] = list;
    } else if (e.kind === 'settings' && e.method === 'PUT') {
      (out as Dataset).settings = e.body;
    } else if (e.kind === 'profile' && e.method === 'PUT') {
      (out as Dataset).profile = e.body;
    }
  }
  return out;
}

/** What to do with an entry after the API answered `status`:
 * - `done`: accepted (a DELETE of something already gone counts too);
 * - `stop`: keep it and stop the drain (offline, auth, server or rate limit), retry later;
 * - `drop`: the API refused the write itself (validation, too large); keeping
 *   it would block every later write forever, so it is logged and dropped. */
export function classifyPushStatus(status: number, method: 'PUT' | 'DELETE'): 'done' | 'stop' | 'drop' {
  if (status >= 200 && status < 300) return 'done';
  if (method === 'DELETE' && status === 404) return 'done';
  if (status === 401 || status === 403 || status === 408 || status === 429 || status >= 500) return 'stop';
  return 'drop';
}
