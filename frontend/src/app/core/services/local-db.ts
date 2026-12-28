/**
 * Device-local storage for the offline-first data layer (see docs/data-loading.md).
 *
 * IndexedDB, through a small promise wrapper and no library: it is the one
 * persistent store every target browser has (Safari on iOS included, also in a
 * home-screen web app), it holds structured data without JSON round trips, and
 * its quota is far above localStorage's 5 MB (one account's questions alone are
 * ~6.7 MB of JSON).
 *
 * Stores, every key prefixed with the Cognito `sub` so two accounts on one
 * device never see each other's data:
 * - `kv`: the last dataset snapshot, one record per collection, plus its meta.
 * - `outbox`: writes not yet accepted by the API (the durable journal).
 * - `noteBodies`: Markdown bodies of study notes, for reading offline.
 * - `attempts`: mock-exam attempts, so answers survive a closed tab.
 * - `log`: the diagnostic log (no user content).
 *
 * When IndexedDB cannot be opened (blocked, private mode in old Safari, a
 * hung open request) the same interface falls back to memory, so the app still
 * runs; the sync log records `storage_unavailable` and nothing survives a reload.
 */
export type LocalStoreName = 'kv' | 'outbox' | 'noteBodies' | 'attempts' | 'log';

const DB_NAME = 'studium';
const DB_VERSION = 1;
const STORES: LocalStoreName[] = ['kv', 'outbox', 'noteBodies', 'attempts', 'log'];
// Safari has been seen leaving an open request pending forever after a
// resume; never let the boot wait on it.
const OPEN_TIMEOUT_MS = 4000;

export interface LocalDb {
  readonly kind: 'indexeddb' | 'memory';
  get<T>(store: LocalStoreName, key: string): Promise<T | undefined>;
  put(store: LocalStoreName, key: string, value: unknown): Promise<void>;
  delete(store: LocalStoreName, key: string): Promise<void>;
  /** Every [key, value] whose key starts with `prefix`, in key order. */
  entries<T>(store: LocalStoreName, prefix: string): Promise<[string, T][]>;
  /** Deletes every key starting with `prefix`. */
  clear(store: LocalStoreName, prefix: string): Promise<void>;
}

export class MemoryDb implements LocalDb {
  readonly kind = 'memory' as const;
  private readonly data = new Map<LocalStoreName, Map<string, unknown>>(STORES.map((s) => [s, new Map()]));

  async get<T>(store: LocalStoreName, key: string): Promise<T | undefined> {
    return structuredClone(this.data.get(store)!.get(key)) as T | undefined;
  }
  async put(store: LocalStoreName, key: string, value: unknown): Promise<void> {
    this.data.get(store)!.set(key, structuredClone(value));
  }
  async delete(store: LocalStoreName, key: string): Promise<void> {
    this.data.get(store)!.delete(key);
  }
  async entries<T>(store: LocalStoreName, prefix: string): Promise<[string, T][]> {
    return [...this.data.get(store)!.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, structuredClone(v) as T]);
  }
  async clear(store: LocalStoreName, prefix: string): Promise<void> {
    const map = this.data.get(store)!;
    for (const k of [...map.keys()]) if (k.startsWith(prefix)) map.delete(k);
  }
}

class IndexedDb implements LocalDb {
  readonly kind = 'indexeddb' as const;
  constructor(private db: IDBDatabase, private readonly reopen: () => Promise<IDBDatabase>) {
    this.watch(db);
  }

  // iOS can close the connection while the app is suspended; the next
  // transaction then throws InvalidStateError. Reopen once and retry.
  private watch(db: IDBDatabase): void {
    db.onclose = () => (this.closed = true);
    db.onversionchange = () => db.close();
  }
  private closed = false;

  private async tx<T>(store: LocalStoreName, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
    const attempt = () =>
      new Promise<T>((resolve, reject) => {
        const t = this.db.transaction(store, mode);
        const req = run(t.objectStore(store));
        t.oncomplete = () => resolve((req ? req.result : undefined) as T);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
      });
    try {
      if (this.closed) throw new DOMException('closed', 'InvalidStateError');
      return await attempt();
    } catch (err) {
      if (!(err instanceof DOMException) || err.name !== 'InvalidStateError') throw err;
      this.db = await this.reopen();
      this.closed = false;
      this.watch(this.db);
      return attempt();
    }
  }

  get<T>(store: LocalStoreName, key: string): Promise<T | undefined> {
    return this.tx<T | undefined>(store, 'readonly', (s) => s.get(key));
  }
  put(store: LocalStoreName, key: string, value: unknown): Promise<void> {
    return this.tx<void>(store, 'readwrite', (s) => {
      s.put(value, key);
    });
  }
  delete(store: LocalStoreName, key: string): Promise<void> {
    return this.tx<void>(store, 'readwrite', (s) => {
      s.delete(key);
    });
  }
  async entries<T>(store: LocalStoreName, prefix: string): Promise<[string, T][]> {
    const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
    const [keys, values] = await Promise.all([
      this.tx<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys(range)),
      this.tx<T[]>(store, 'readonly', (s) => s.getAll(range)),
    ]);
    return keys.map((k, i) => [String(k), values[i]]);
  }
  clear(store: LocalStoreName, prefix: string): Promise<void> {
    return this.tx<void>(store, 'readwrite', (s) => {
      s.delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    });
  }
}

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IndexedDB open timed out')), OPEN_TIMEOUT_MS);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error ?? new Error('IndexedDB open failed'));
    };
    req.onblocked = () => {
      clearTimeout(timer);
      reject(new Error('IndexedDB open blocked by another tab'));
    };
  });
}

let override: (() => Promise<{ db: LocalDb; error: string | null }>) | null = null;

/** Tests only: hand StorageService a given store, to simulate closing and reopening the app on one device. */
export function overrideLocalDbForTests(factory: (() => Promise<{ db: LocalDb; error: string | null }>) | null): void {
  override = factory;
}

/** Opens the device store, or a memory store (with the reason) when IndexedDB is unusable. */
export async function openLocalDb(): Promise<{ db: LocalDb; error: string | null }> {
  if (override) return override();
  if (typeof indexedDB === 'undefined') return { db: new MemoryDb(), error: 'IndexedDB not available' };
  try {
    const db = await openIndexedDb();
    return { db: new IndexedDb(db, openIndexedDb), error: null };
  } catch (err) {
    return { db: new MemoryDb(), error: err instanceof Error ? err.message : String(err) };
  }
}
