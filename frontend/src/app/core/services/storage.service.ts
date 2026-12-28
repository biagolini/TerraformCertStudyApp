import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Question } from '../models/question.model';
import { Pack } from '../models/pack.model';
import { QuestionBank } from '../models/bank.model';
import { BankAuthor } from '../models/author.model';
import { Note } from '../models/note.model';
import { StudentProfile } from '../models/profile.model';
import { Script } from '../models/script.model';
import { ChatSession } from '../models/chat.model';
import { QuizAttempt } from '../models/quiz-attempt.model';
import { AppSettings, DEFAULT_SETTINGS, resolveNoteDeletion } from '../models/settings.model';
import { planPackDeletion, withoutPack } from '../utils/note-scope.util';
import {
  ITEM_KINDS,
  OutboxEntry,
  OutboxKind,
  classifyPushStatus,
  coalesce,
  inSendOrder,
  outboxKey,
  overlayOutbox,
} from '../utils/offline-sync.util';
import { LocalDb, MemoryDb, openLocalDb } from './local-db';
import { SyncLogService } from './sync-log.service';
import { environment } from '../../../environments/environment';

/** `code` of the 409 the data Lambda answers when a write targets an archived certification. */
export const PACK_ARCHIVED_CODE = 'PACK_ARCHIVED';

/** True when the response is the data Lambda refusing a write to an archived certification. Reads a clone, so the caller can still read the body. */
export async function isArchivedResponse(res: Response): Promise<boolean> {
  if (res.status !== 409) return false;
  const body = await res.clone().json().catch(() => null) as { code?: string } | null;
  return body?.code === PACK_ARCHIVED_CODE;
}

interface ApiData {
  packs: Pack[];
  banks?: QuestionBank[];
  authors?: BankAuthor[];
  questions: Question[];
  scripts: Script[];
  chats?: ChatSession[];
  notes?: Note[];
  settings: AppSettings | null;
  profile?: StudentProfile | null;
  /** Questions per archived certification; their questions are not in this payload. */
  archivedQuestionCounts?: Record<string, number>;
  /** Notes that show only in archived certifications are not in this payload
   * either: their count per certification, and how many there are in total. */
  archivedNoteCounts?: Record<string, number>;
  archivedNoteTotal?: number;
}

/** What GET /data leaves out for archived certifications (see docs/data-loading.md). */
export interface ArchivedContent {
  questions: Question[];
  notes: Note[];
}

/** Who the data belongs to. `token` is null when the app boots offline from a
 * stored Cognito session: data is read and written locally, and the API is
 * reached once a token can be refreshed. */
export interface StorageIdentity {
  sub: string;
  token: string | null;
}

/** Which collections of the dataset are stored on the device, one record each. */
const SNAPSHOT_PARTS = [...ITEM_KINDS, 'settings', 'profile'] as const;
type SnapshotPart = (typeof SNAPSHOT_PARTS)[number];
interface SnapshotMeta {
  schema: 1;
  etag: string | null;
  savedAt: number;
  archivedQuestionCounts: Record<string, number>;
  archivedNoteCounts: Record<string, number>;
  archivedNoteTotal: number;
}

export type SyncState = 'idle' | 'syncing' | 'error' | 'offline';

/** Minimum time between visibility-triggered refreshes, to avoid spamming the API on quick tab switches. */
const AUTO_REFRESH_MIN_INTERVAL_MS = 20_000;
/** Keystroke coalescing before pushing an edit. */
const PUSH_DEBOUNCE_MS = 500;
/** Snapshot write coalescing; the outbox entry is already durable meanwhile. */
const PERSIST_DEBOUNCE_MS = 800;
/** Retry schedule for pending writes when a drain stopped (offline, server error). */
const RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
/** A first boot without any local copy waits this long for the download before showing the (empty) app. */
const FIRST_LOAD_WAIT_MS = 20_000;

/** No sync request may hang forever: a stalled one (captive portal, in-flight
 * Wi-Fi, a request left pending across an iOS suspension) would hold the
 * single-flight sync and block every later attempt. */
const API_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

function fetchWithTimeout(input: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

class SyncError extends Error {
  constructor(message: string, readonly stage: 'download' | 'decode' | 'auth') {
    super(message);
  }
}

/**
 * The app's data layer, offline-first (see docs/data-loading.md):
 * - Reads come from signals filled from the device copy (IndexedDB) at boot,
 *   before any network call, so the app opens with no connection.
 * - Every write lands in the signals, in a durable outbox and, debounced, in
 *   the device snapshot; the outbox is pushed to the API whenever it can be.
 * - A sync pushes the whole outbox first and only then pulls GET /data, so a
 *   pull never overwrites an edit the server has not seen yet.
 */
@Injectable({ providedIn: 'root' })
export class StorageService {
  private readonly log = inject(SyncLogService);

  constructor() {
    // Any change to the dataset (edits, local purges, pulls) is stored on the
    // device, debounced. Edits are also in the outbox, which is durable at once.
    effect(() => {
      this.currentRefs();
      untracked(() => {
        if (this.ready()) this.schedulePersist();
      });
    });
  }

  /** True once data can be shown: the device copy loaded, or the first sync
   * finished (or gave up). Never left false by a failed download. */
  readonly ready = signal(false);

  /** Sync health, surfaced by SyncStatusComponent and the Settings drawer.
   * `idle` is set only after the outbox is empty and the pull was applied and stored. */
  readonly syncStatus = signal<SyncState>('idle');
  readonly lastError = signal<string | null>(null);
  /** Writes waiting for the API (offline edits, answers, deletes). */
  readonly pendingCount = signal(0);
  /** Where the data on screen came from at boot. */
  readonly bootSource = signal<'local' | 'remote' | 'empty' | null>(null);
  /** `indexeddb`, or `memory` when the device store could not be opened. */
  readonly storageKind = signal<'indexeddb' | 'memory' | null>(null);
  readonly storagePersisted = signal<boolean | null>(null);
  /** Bumped after every applied pull; NotesService uses it to refresh offline note bodies. */
  readonly syncedRevision = signal(0);
  /** Epoch ms of the last write the server refused because its certification
   * is archived; 0 = none. Drives the global "action blocked" notice. */
  readonly archivedBlockedAt = signal(0);
  private archivedRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  /** Checks a response for the archived-certification refusal. When it is one,
   * shows the notice and pulls the server copy again, so the local edit that
   * was refused does not stay on screen as if it had been saved. */
  async checkArchived(res: Response): Promise<boolean> {
    if (!(await isArchivedResponse(res))) return false;
    this.archivedBlockedAt.set(Date.now());
    if (!this.archivedRefreshTimer) {
      this.archivedRefreshTimer = setTimeout(() => {
        this.archivedRefreshTimer = null;
        void this.refresh();
      }, 300);
    }
    return true;
  }

  dismissArchivedNotice(): void {
    this.archivedBlockedAt.set(0);
  }
  readonly lastSyncedAt = signal<number | null>(null);

  private _packs = signal<Pack[]>([]);
  private _banks = signal<QuestionBank[]>([]);
  private _authors = signal<BankAuthor[]>([]);
  private _notes = signal<Note[]>([]);
  private _profile = signal<StudentProfile | null>(null);
  private _questions = signal<Question[]>([]);
  private _scripts = signal<Script[]>([]);
  private _chats = signal<ChatSession[]>([]);
  private _settings = signal<AppSettings>({ ...DEFAULT_SETTINGS });
  private _archivedQuestionCounts = signal<Record<string, number>>({});
  /** How many questions each archived certification holds. GET /data leaves
   * those questions out (see the data Lambda's get_all), so Home reads its
   * counts here; fetchArchived() loads them when really needed. */
  readonly archivedQuestionCounts = this._archivedQuestionCounts.asReadonly();
  private _archivedNoteCounts = signal<Record<string, number>>({});
  private _archivedNoteTotal = signal(0);
  /** Notes that show only in archived certifications, which GET /data leaves out. */
  readonly archivedNoteCounts = this._archivedNoteCounts.asReadonly();
  readonly archivedNoteTotal = this._archivedNoteTotal.asReadonly();

  private token: string | null = null;
  private sub: string | null = null;
  private apiUrl = environment.apiUrl;
  private listenersAttached = false;
  private db: LocalDb = new MemoryDb();
  private dbOpened: Promise<void> | null = null;

  /** Supplied by AuthService: returns a fresh id token, or rejects when offline / signed out. */
  private tokenProvider: (() => Promise<string>) | null = null;

  setTokenProvider(provider: () => Promise<string>): void {
    this.tokenProvider = provider;
  }

  /** Resolves a valid token for an authenticated request, refreshing it first if a provider is registered. */
  private async getAuthToken(): Promise<string> {
    if (this.tokenProvider) {
      this.token = await this.tokenProvider();
      return this.token;
    }
    if (!this.token) throw new SyncError('Not authenticated.', 'auth');
    return this.token;
  }

  /** Update token when refreshed */
  updateToken(token: string): void {
    this.token = token;
  }

  // ==========================================================================
  // Boot
  // ==========================================================================

  /**
   * Called by AuthService once it knows who is signed in (from a fresh login,
   * or from the stored session with no network). Deterministic order:
   * device store -> stored snapshot + pending writes -> signals and `ready`
   * -> background sync. With a local copy nothing here waits on the network.
   */
  async initialize(identity: StorageIdentity | string): Promise<void> {
    const { sub, token } = typeof identity === 'string' ? { sub: subOf(identity), token: identity } : identity;
    if (token) this.token = token;
    if (this.sub === sub && this.ready()) {
      void this.refresh();
      return;
    }
    this.sub = sub;
    await this.openDb();
    this.attachListeners();

    let hasLocal = false;
    try {
      await this.loadOutbox();
      const local = await this.loadSnapshot();
      if (local) {
        this.applyRemote(overlayOutbox(local.data, this.outbox.values()) as ApiData, local.meta);
        this.lastEtag = local.meta.etag;
        // Parts the outbox did not touch are already on disk as they are.
        for (const part of SNAPSHOT_PARTS) {
          if (this.partValue(part) === (local.data as unknown as Record<string, unknown>)[part]) this.persistedRefs.set(part, this.partValue(part));
        }
        hasLocal = true;
        this.bootSource.set('local');
        this.ready.set(true);
        this.log.log('boot_local_data', {
          questions: this._questions().length,
          notes: this._notes().length,
          packs: this._packs().length,
          pending: this.outbox.size,
          savedAgoMin: Math.round((Date.now() - local.meta.savedAt) / 60000),
        });
      } else {
        this.log.log('boot_no_local_data', { pending: this.outbox.size });
      }
    } catch (err) {
      this.log.log('state_apply_error', { stage: 'boot', message: errorMessage(err) });
    }

    const sync = this.refresh();
    if (!hasLocal) {
      // First run on this device: show the data as soon as the first download
      // lands, but never leave the app blank waiting for it.
      await Promise.race([sync, new Promise((r) => setTimeout(r, FIRST_LOAD_WAIT_MS))]);
      if (!this.ready()) {
        this.bootSource.set('empty');
        this.ready.set(true);
      }
    }
  }

  private openDb(): Promise<void> {
    this.dbOpened ??= (async () => {
      const { db, error } = await openLocalDb();
      this.db = db;
      this.storageKind.set(db.kind);
      await this.log.attach(db);
      if (error) this.log.log('storage_unavailable', { reason: error });
      // Asks the browser not to evict this origin's storage under pressure.
      // Safari answers per its own policy; home-screen web apps are already
      // exempt from its 7-day cleanup of script-written storage.
      try {
        if (navigator.storage?.persist) {
          const persisted = (await navigator.storage.persisted?.()) || (await navigator.storage.persist());
          this.storagePersisted.set(persisted);
          this.log.log('storage_persisted', { granted: persisted });
        }
      } catch {
        this.storagePersisted.set(null);
      }
    })();
    return this.dbOpened;
  }

  /** Called by AuthService.logout: forgets this user's device copy, unless
   * writes are still waiting (then they are kept for the next sign-in of the
   * same account, so an offline edit is never thrown away). */
  async signOut(): Promise<void> {
    const sub = this.sub;
    await this.drainOutbox().catch(() => false);
    if (sub && this.outbox.size === 0) {
      await Promise.all([
        this.db.clear('kv', `${sub}:`),
        this.db.clear('noteBodies', `${sub}:`),
        this.db.clear('attempts', `${sub}:`),
      ]).catch(() => {});
    }
    this.sub = null;
    this.token = null;
    this.outbox.clear();
    this.pendingCount.set(0);
    this.persistedRefs.clear();
    this.applyRemote({ packs: [], questions: [], scripts: [], settings: null });
    this.ready.set(false);
    this.bootSource.set(null);
  }

  /** Hash of the dataset last applied from the server (see the data Lambda's
   * _snapshot_response). Sent back on refresh so an unchanged dataset costs no
   * download. */
  private lastEtag: string | null = null;
  /** The signal values applyRemote set. Every local mutation replaces one of
   * them with a new array or object, so reference equality tells whether the
   * local copy still matches what the server sent. */
  private appliedRefs: readonly unknown[] | null = null;

  private currentRefs(): unknown[] {
    return [
      this._packs(), this._banks(), this._authors(), this._questions(), this._scripts(),
      this._chats(), this._notes(), this._profile(), this._settings(),
    ];
  }

  /** True when no local change happened since the last applied pull. Only then
   * may a refresh skip the download on "unchanged": otherwise a local edit the
   * server refused (archived certification, failed save) would stay on screen
   * instead of being replaced by the server copy. */
  private localMatchesApplied(): boolean {
    const applied = this.appliedRefs;
    if (!applied) return false;
    return this.currentRefs().every((ref, i) => ref === applied[i]);
  }

  private applyRemote(remote: ApiData, meta?: Pick<SnapshotMeta, 'archivedQuestionCounts' | 'archivedNoteCounts' | 'archivedNoteTotal'>): void {
    this._packs.set(remote.packs ?? []);
    this._banks.set(remote.banks ?? []);
    this._authors.set(remote.authors ?? []);
    this._questions.set(remote.questions ?? []);
    this._scripts.set(remote.scripts ?? []);
    this._chats.set(remote.chats ?? []);
    this._notes.set(remote.notes ?? []);
    this._profile.set(remote.profile ?? null);
    this._archivedQuestionCounts.set(meta?.archivedQuestionCounts ?? remote.archivedQuestionCounts ?? {});
    this._archivedNoteCounts.set(meta?.archivedNoteCounts ?? remote.archivedNoteCounts ?? {});
    this._archivedNoteTotal.set(meta?.archivedNoteTotal ?? remote.archivedNoteTotal ?? 0);
    const merged = remote.settings ? { ...DEFAULT_SETTINGS, ...remote.settings } : { ...DEFAULT_SETTINGS };
    this._settings.set(merged);
    this.appliedRefs = this.currentRefs();
  }

  // ==========================================================================
  // Sync
  // ==========================================================================

  private refreshing: Promise<void> | null = null;

  /**
   * Pushes every pending write, then pulls GET /data and applies and stores
   * it. Runs at boot, when the tab comes back, when the connection returns,
   * and from "Sync now". Single-flight: a call during a sync waits for that
   * sync instead of being dropped. Reads never wait on it.
   */
  refresh(): Promise<void> {
    if (!this.sub) return Promise.resolve();
    this.refreshing ??= this.runSync().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async runSync(): Promise<void> {
    this.syncStatus.set('syncing');
    this.log.log('sync_start', { pending: this.outbox.size, online: navigator.onLine });
    const drained = await this.drainOutbox();
    if (!drained) {
      this.markInterrupted('push');
      return;
    }
    let remote: ApiData | null;
    try {
      remote = await this.fetchAll(this.localMatchesApplied() ? this.lastEtag : null);
    } catch (err) {
      this.log.log(err instanceof SyncError && err.stage === 'decode' ? 'decode_error' : 'download_error', {
        message: errorMessage(err),
      });
      this.markInterrupted('pull', err);
      return;
    }
    try {
      if (remote) {
        // Edits made while the download was in flight are laid over it.
        this.applyRemote(overlayOutbox(remote, this.outbox.values()) as ApiData);
        this.ready.set(true);
        await this.persistSnapshotNow();
        this.log.log('sync_ok', { questions: this._questions().length, notes: this._notes().length, pending: this.outbox.size });
      } else {
        this.log.log('sync_unchanged');
      }
    } catch (err) {
      this.log.log('state_apply_error', { stage: 'sync', message: errorMessage(err) });
      this.syncStatus.set('error');
      this.lastError.set(errorMessage(err));
      return;
    }
    if (this.bootSource() === null || this.bootSource() === 'empty') this.bootSource.set('remote');
    this.ready.set(true);
    this.syncedRevision.update((n) => n + 1);
    this.syncStatus.set('idle');
    this.lastError.set(null);
    this.lastSyncedAt.set(Date.now());
    this.retryIndex = 0;
  }

  private markInterrupted(stage: 'push' | 'pull', err?: unknown): void {
    const offline = !navigator.onLine || (err instanceof SyncError && err.stage === 'auth') || isNetworkError(err) || this.lastPushStop === 'network';
    this.syncStatus.set(offline ? 'offline' : 'error');
    this.lastError.set(offline ? null : errorMessage(err) || this.lastPushError);
    this.log.log('sync_interrupted', { stage, pending: this.outbox.size, offline });
    this.scheduleRetry();
  }

  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryIndex = 0;

  /** iOS does not always fire `online`, and Background Sync is not available
   * there, so a stopped sync retries on a timer while the app is open. */
  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const delay = RETRY_DELAYS_MS[Math.min(this.retryIndex++, RETRY_DELAYS_MS.length - 1)];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (document.visibilityState === 'visible') void this.refresh();
    }, delay);
  }

  private attachListeners(): void {
    if (this.listenersAttached || typeof document === 'undefined') return;
    this.listenersAttached = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // iOS may kill a backgrounded tab without another event: store now.
        void this.persistSnapshotNow();
        return;
      }
      const last = this.lastSyncedAt();
      if (this.syncStatus() !== 'idle' || last === null || Date.now() - last >= AUTO_REFRESH_MIN_INTERVAL_MS) void this.refresh();
    });
    window.addEventListener('pagehide', () => void this.persistSnapshotNow());
    window.addEventListener('online', () => {
      this.log.log('online');
      this.retryIndex = 0;
      void this.refresh();
    });
    window.addEventListener('offline', () => {
      this.log.log('offline');
      if (this.syncStatus() !== 'syncing') this.syncStatus.set('offline');
    });
  }

  // ==========================================================================
  // Outbox: the durable journal of writes the API has not accepted yet
  // ==========================================================================

  private readonly outbox = new Map<string, OutboxEntry>();
  private outboxSeq = 0;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<boolean> | null = null;
  private lastPushStop: 'network' | 'server' | null = null;
  private lastPushError: string | null = null;

  private async loadOutbox(): Promise<void> {
    this.outbox.clear();
    const rows = await this.db.entries<OutboxEntry>('outbox', `${this.sub}|`);
    for (const [, entry] of rows) this.outbox.set(entry.key, entry);
    this.outboxSeq = Math.max(0, ...[...this.outbox.values()].map((e) => e.seq));
    this.pendingCount.set(this.outbox.size);
  }

  /** Records a write durably and schedules the push. Never throws, never waits on the network. */
  private enqueue(next: Omit<OutboxEntry, 'key' | 'seq' | 'rev' | 'queuedAt'>): void {
    const key = outboxKey(next.kind, next.id);
    const entry = coalesce(this.outbox.get(key), next, ++this.outboxSeq, Date.now());
    this.outbox.set(key, entry);
    this.pendingCount.set(this.outbox.size);
    if (this.sub) {
      void this.db.put('outbox', `${this.sub}|${key}`, entry).catch((err) =>
        this.log.log('persist_error', { store: 'outbox', message: errorMessage(err) }),
      );
    }
    this.schedulePersist();
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      void this.drainOutbox().then((ok) => {
        if (!ok) this.markInterrupted('push');
        else if (this.syncStatus() !== 'syncing') {
          this.syncStatus.set('idle');
          this.lastError.set(null);
          this.lastSyncedAt.set(Date.now());
        }
      });
    }, PUSH_DEBOUNCE_MS);
  }

  private removeEntry(entry: OutboxEntry): void {
    const current = this.outbox.get(entry.key);
    if (!current || current.rev !== entry.rev) return; // edited again meanwhile: keep the newer one
    this.outbox.delete(entry.key);
    this.pendingCount.set(this.outbox.size);
    if (this.sub) void this.db.delete('outbox', `${this.sub}|${entry.key}`).catch(() => {});
  }

  /** Sends every pending write, oldest first. True when the outbox is empty
   * afterwards; false when it stopped (offline, auth, server error) and the
   * remaining entries are kept for the next attempt. */
  drainOutbox(): Promise<boolean> {
    this.draining ??= this.runDrain().finally(() => (this.draining = null));
    return this.draining;
  }

  private async runDrain(): Promise<boolean> {
    if (!this.sub) return true;
    let sent = 0;
    this.lastPushStop = null;
    for (const entry of inSendOrder(this.outbox.values())) {
      if (!this.outbox.has(entry.key)) continue;
      let res: Response;
      try {
        const token = await this.getAuthToken();
        res = await fetchWithTimeout(`${this.apiUrl}${entry.path}`, {
          method: entry.method,
          headers: { Authorization: `Bearer ${token}`, ...(entry.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          body: entry.body !== undefined ? JSON.stringify(entry.body) : undefined,
        }, API_TIMEOUT_MS);
      } catch (err) {
        this.lastPushStop = 'network';
        if (sent) this.log.log('push_ok', { sent });
        return false;
      }
      if (await this.checkArchived(res)) {
        this.removeEntry(entry);
        continue;
      }
      const verdict = classifyPushStatus(res.status, entry.method);
      if (verdict === 'stop') {
        this.lastPushStop = 'server';
        this.lastPushError = `The server did not accept the changes yet (HTTP ${res.status}).`;
        if (sent) this.log.log('push_ok', { sent });
        return false;
      }
      if (verdict === 'drop') {
        this.log.log('push_rejected', { kind: entry.kind, method: entry.method, status: res.status });
        this.lastError.set(`A change was refused by the server (HTTP ${res.status}) and was discarded.`);
      } else {
        sent++;
      }
      this.removeEntry(entry);
    }
    if (sent) this.log.log('push_ok', { sent });
    return this.outbox.size === 0;
  }

  /** Pushes pending writes right away (kept for callers that need the server
   * to have a row before a dependent call, and before deliberate actions). */
  async flushPendingSync(): Promise<void> {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    await this.drainOutbox();
  }

  /** Pushes only the items that actually changed since the last local
   * snapshot, one PUT per item, instead of overwriting every pack/question/
   * script/chat on every edit, so an unrelated edit on device B never re-sends
   * B's stale copy of an item device A just changed. (Concurrent edits to the
   * exact same item are still last-write-wins.) */
  private diffAndSync<T extends { id: string }>(kind: (typeof ITEM_KINDS)[number], previous: readonly T[], next: readonly T[]): void {
    const prevById = new Map(previous.map((item) => [item.id, item]));
    for (const item of next) {
      const before = prevById.get(item.id);
      if (before && JSON.stringify(before) === JSON.stringify(item)) continue;
      this.enqueue({ kind, id: item.id, method: 'PUT', path: `/data/${kind}/${item.id}`, body: item });
    }
    this.schedulePersist();
  }

  private queueDelete(kind: OutboxKind, id: string, path = `/data/${kind}/${id}`): boolean {
    this.enqueue({ kind, id, method: 'DELETE', path });
    return true;
  }

  // ==========================================================================
  // Device snapshot
  // ==========================================================================

  private readonly persistedRefs = new Map<SnapshotPart, unknown>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  private partValue(part: SnapshotPart): unknown {
    switch (part) {
      case 'packs': return this._packs();
      case 'banks': return this._banks();
      case 'authors': return this._authors();
      case 'questions': return this._questions();
      case 'notes': return this._notes();
      case 'scripts': return this._scripts();
      case 'chats': return this._chats();
      case 'settings': return this._settings();
      case 'profile': return this._profile();
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => void this.persistSnapshotNow(), PERSIST_DEBOUNCE_MS);
  }

  /** Writes the collections that changed since the last write, then the meta. */
  async persistSnapshotNow(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const sub = this.sub;
    if (!sub || !this.ready()) return;
    try {
      for (const part of SNAPSHOT_PARTS) {
        const value = this.partValue(part);
        if (this.persistedRefs.get(part) === value) continue;
        await this.db.put('kv', `${sub}:snapshot:${part}`, value);
        this.persistedRefs.set(part, value);
      }
      const meta: SnapshotMeta = {
        schema: 1,
        etag: this.lastEtag,
        savedAt: Date.now(),
        archivedQuestionCounts: this._archivedQuestionCounts(),
        archivedNoteCounts: this._archivedNoteCounts(),
        archivedNoteTotal: this._archivedNoteTotal(),
      };
      await this.db.put('kv', `${sub}:snapshot:meta`, meta);
    } catch (err) {
      // Quota exceeded or the store went away: the data stays in memory and
      // in the outbox; the log says why the next boot may start empty.
      this.log.log('persist_error', { store: 'snapshot', message: errorMessage(err) });
    }
  }

  private async loadSnapshot(): Promise<{ data: ApiData; meta: SnapshotMeta } | null> {
    const meta = await this.db.get<SnapshotMeta>('kv', `${this.sub}:snapshot:meta`);
    if (!meta) return null;
    const data: Record<string, unknown> = {};
    for (const part of SNAPSHOT_PARTS) {
      const value = await this.db.get('kv', `${this.sub}:snapshot:${part}`);
      data[part] = value ?? (part === 'settings' || part === 'profile' ? null : []);
    }
    return { data: data as unknown as ApiData, meta };
  }

  // ==========================================================================
  // Note bodies on the device (read offline; written through the outbox)
  // ==========================================================================

  async cachedNoteBody(id: string): Promise<string | undefined> {
    if (!this.sub) return undefined;
    const row = await this.db.get<{ markdown: string }>('noteBodies', `${this.sub}:${id}`).catch(() => undefined);
    return row?.markdown;
  }

  async cacheNoteBody(id: string, markdown: string, updatedAt = Date.now()): Promise<void> {
    if (!this.sub) return;
    await this.db.put('noteBodies', `${this.sub}:${id}`, { markdown, updatedAt }).catch((err) =>
      this.log.log('persist_error', { store: 'noteBodies', message: errorMessage(err) }),
    );
  }

  async cachedNoteBodyTimes(): Promise<Map<string, number>> {
    if (!this.sub) return new Map();
    const prefix = `${this.sub}:`;
    const rows = await this.db.entries<{ updatedAt: number }>('noteBodies', prefix).catch(() => []);
    return new Map(rows.map(([k, v]) => [k.slice(prefix.length), v.updatedAt]));
  }

  /** Saves a note body on the device and queues it for the API. */
  saveNoteBody(id: string, markdown: string): void {
    void this.cacheNoteBody(id, markdown);
    this.enqueue({
      kind: 'noteContent',
      id,
      method: 'PUT',
      path: `/data/notes/${encodeURIComponent(id)}/content`,
      body: { markdown },
    });
  }

  hasPendingNoteBody(id: string): boolean {
    return this.outbox.has(outboxKey('noteContent', id));
  }

  // ==========================================================================
  // Public API: same interface as before
  // ==========================================================================

  getQuestions(): Question[] {
    return this._questions();
  }

  saveQuestions(questions: Question[]): void {
    const previous = this._questions();
    this._questions.set(questions);
    this.diffAndSync('questions', previous, questions);
  }

  /** Swaps one question in the local copy without pushing it: used after the
   * server already stored a correction, so the next diff sees it as unchanged
   * and does not write it a second time. */
  replaceQuestionLocal(question: Question): void {
    this._questions.set(this._questions().map((q) => (q.id === question.id ? question : q)));
  }

  clearQuestions(): void {
    const previous = this._questions();
    this._questions.set([]);
    this.diffAndSync('questions', previous, []);
  }

  getPacks(): Pack[] {
    return this._packs();
  }

  savePacks(packs: Pack[]): void {
    const previous = this._packs();
    this._packs.set(packs);
    this.diffAndSync('packs', previous, packs);
  }

  getBanks(): QuestionBank[] {
    return this._banks();
  }

  saveBanks(banks: QuestionBank[]): void {
    const previous = this._banks();
    this._banks.set(banks);
    this.diffAndSync('banks', previous, banks);
  }

  getAuthors(): BankAuthor[] {
    return this._authors();
  }

  saveAuthors(authors: BankAuthor[]): void {
    const previous = this._authors();
    this._authors.set(authors);
    this.diffAndSync('authors', previous, authors);
  }

  getNotes(): Note[] {
    return this._notes();
  }

  saveNotes(notes: Note[]): void {
    const previous = this._notes();
    this._notes.set(notes);
    this.diffAndSync('notes', previous, notes);
  }

  getProfile(): StudentProfile | null {
    return this._profile();
  }

  saveProfile(profile: StudentProfile): void {
    this._profile.set(profile);
    this.enqueue({ kind: 'profile', id: 'profile', method: 'PUT', path: '/data/profile', body: profile });
  }

  /** Drops everything that belongs to a deleted certification from the local
   * copy. The backend's DELETE /data/packs/{id} cascades on its own, so
   * nothing here is pushed. Must run while the certification is still in the
   * local list. Notes follow the user's deletion settings exactly as the
   * Lambda does (planPackDeletion): some are deleted, the rest only lose
   * their link to this certification. */
  purgePackLocal(packId: string): void {
    const plan = planPackDeletion(
      this._notes(),
      packId,
      new Set(this._packs().map((p) => p.id)),
      resolveNoteDeletion(this._settings().noteDeletion),
    );
    const deleted = new Set(plan.deleteIds);
    const unlinked = new Set(plan.unlinkIds);
    this._banks.set(this._banks().filter((b) => b.packId !== packId));
    this._questions.set(this._questions().filter((q) => q.packId !== packId));
    this._scripts.set(this._scripts().filter((s) => s.packId !== packId));
    this._chats.set(this._chats().filter((c) => c.packId !== packId));
    this._notes.set(
      this._notes()
        .filter((n) => !deleted.has(n.id))
        .map((n) => (unlinked.has(n.id) ? { ...n, scope: withoutPack(n.scope, packId) } : n)),
    );
  }

  /** Same idea as purgePackLocal, for DELETE /data/banks/{id}, which cascades to the bank's questions. */
  purgeBankLocal(bankId: string): void {
    this._questions.set(this._questions().filter((q) => q.bankId !== bankId));
  }

  getScripts(): Script[] {
    return this._scripts();
  }

  saveScripts(scripts: Script[]): void {
    const previous = this._scripts();
    this._scripts.set(scripts);
    this.diffAndSync('scripts', previous, scripts);
  }

  getChats(): ChatSession[] {
    return this._chats();
  }

  saveChats(chats: ChatSession[]): void {
    const previous = this._chats();
    this._chats.set(chats);
    this.diffAndSync('chats', previous, chats);
  }

  getSettings(): AppSettings {
    return this._settings();
  }

  saveSettings(settings: AppSettings): void {
    this._settings.set(settings);
    this.enqueue({ kind: 'settings', id: 'settings', method: 'PUT', path: '/data/settings', body: settings });
  }


  // ==========================================================================
  // Individual item API calls
  // ==========================================================================

  /** Authenticated request against the API (same token handling as the sync
   * layer) for endpoints that are not plain entity sync, e.g. note bodies. */
  async apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.getAuthToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const res = await fetch(`${this.apiUrl}${path}`, { ...init, headers });
    await this.checkArchived(res);
    return res;
  }

  // The deletes and updates below go through the outbox: they apply on the
  // device at once and reach the API when it is reachable, so they work
  // offline and always answer true (a refusal arrives later, through the
  // archived notice or the sync log).

  /** DELETE /data/{collection}/{id}. */
  async deleteItem(collection: 'banks' | 'notes' | 'authors', id: string): Promise<boolean> {
    if (collection === 'notes') this.dropPending('noteContent', id);
    return this.queueDelete(collection, id);
  }

  async deleteQuestion(id: string): Promise<boolean> {
    return this.queueDelete('questions', id);
  }

  async deletePack(id: string): Promise<boolean> {
    return this.queueDelete('packs', id);
  }

  async deleteScript(id: string): Promise<boolean> {
    return this.queueDelete('scripts', id);
  }

  async deleteChat(id: string): Promise<boolean> {
    return this.queueDelete('chats', id);
  }

  async updateQuestion(question: Question): Promise<boolean> {
    this.enqueue({ kind: 'questions', id: question.id, method: 'PUT', path: `/data/questions/${question.id}`, body: question });
    return true;
  }

  /** A pending body write for a note that is being deleted is pointless (and would 404). */
  private dropPending(kind: OutboxKind, id: string): void {
    const entry = this.outbox.get(outboxKey(kind, id));
    if (entry) this.removeEntry(entry);
  }

  /** Persists a quiz attempt, in progress or finished. Written to the device
   * first (so answers survive a closed tab and work offline), then queued for
   * PUT /data/attempts/{id}, which overwrites the same item every time (its
   * sort key is derived from examSlug+startedAt+id, fixed for the session). */
  async saveAttempt(attempt: QuizAttempt): Promise<boolean> {
    if (this.sub) {
      void this.db.put('attempts', `${this.sub}:${attempt.id}`, attempt).catch((err) =>
        this.log.log('persist_error', { store: 'attempts', message: errorMessage(err) }),
      );
    }
    this.enqueue({ kind: 'attempts', id: attempt.id, method: 'PUT', path: `/data/attempts/${attempt.id}`, body: attempt });
    return true;
  }

  /** Deletes an attempt. examSlug/startedAt are sent as query params so the
   * Lambda can rebuild the exact sort key. */
  async deleteAttempt(attempt: Pick<QuizAttempt, 'id' | 'examSlug' | 'startedAt'>): Promise<boolean> {
    if (this.sub) void this.db.delete('attempts', `${this.sub}:${attempt.id}`).catch(() => {});
    const params = new URLSearchParams({ examSlug: attempt.examSlug, startedAt: String(attempt.startedAt) });
    return this.queueDelete('attempts', attempt.id, `/data/attempts/${attempt.id}?${params}`);
  }

  /** Lists the user's quiz attempts (most recent first), optionally scoped to
   * one exam. Online: the server's list, with this device's not-yet-pushed
   * attempts laid over it, stored on the device. Offline: the device copy. */
  async listAttempts(examSlug?: string): Promise<QuizAttempt[]> {
    const local = await this.localAttempts();
    let remote: QuizAttempt[] | null = null;
    try {
      const token = await this.getAuthToken();
      const query = examSlug ? `?examSlug=${encodeURIComponent(examSlug)}` : '';
      const res = await fetchWithTimeout(`${this.apiUrl}/data/attempts${query}`, { headers: { Authorization: `Bearer ${token}` } }, API_TIMEOUT_MS);
      if (res.ok) remote = ((await res.json()) as { attempts?: QuizAttempt[] }).attempts ?? [];
    } catch {
      remote = null;
    }
    const pending = (a: QuizAttempt) => this.outbox.has(outboxKey('attempts', a.id));
    let list: QuizAttempt[];
    if (remote) {
      const byId = new Map(remote.map((a) => [a.id, a]));
      for (const a of local) if (pending(a)) byId.set(a.id, a);
      list = [...byId.values()];
      // Keep the device copy in step: what the server has, plus what is pending.
      if (this.sub) {
        const keep = new Set(list.map((a) => a.id));
        for (const a of list) void this.db.put('attempts', `${this.sub}:${a.id}`, a).catch(() => {});
        if (!examSlug) for (const a of local) if (!keep.has(a.id)) void this.db.delete('attempts', `${this.sub}:${a.id}`).catch(() => {});
      }
    } else {
      list = local;
    }
    const pendingDeletes = new Set(
      [...this.outbox.values()].filter((e) => e.kind === 'attempts' && e.method === 'DELETE').map((e) => e.id),
    );
    return list
      .filter((a) => !pendingDeletes.has(a.id) && (!examSlug || a.examSlug === examSlug))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  private async localAttempts(): Promise<QuizAttempt[]> {
    if (!this.sub) return [];
    return (await this.db.entries<QuizAttempt>('attempts', `${this.sub}:`).catch(() => [])).map(([, a]) => a);
  }

  // ==========================================================================
  // Remote API calls
  // ==========================================================================

  /**
   * GET /data answers with a presigned S3 URL to a gzip snapshot of the
   * dataset, not the dataset itself: a buffered Lambda response is capped at
   * 6 MB and the questions alone outgrew it. S3 serves the file with
   * Content-Encoding: gzip, so the browser decompresses it transparently.
   * With `since` (the last applied etag), the reply can be {unchanged: true},
   * in which case this returns null and the caller keeps its current state.
   */
  private async fetchAll(since: string | null = null): Promise<ApiData | null> {
    const query = since ? `?since=${encodeURIComponent(since)}` : '';
    const result = await this.fetchSnapshot<ApiData>(`/data${query}`);
    if (!result) return null;
    this.lastEtag = result.etag;
    return result.data;
  }

  /** GET a snapshot route ({url, etag} or {unchanged}) and download the gzip
   * JSON it points to. Null when the server answered "unchanged". */
  private async fetchSnapshot<T>(path: string): Promise<{ data: T; etag: string | null } | null> {
    let token: string;
    try {
      token = await this.getAuthToken();
    } catch (err) {
      throw new SyncError(errorMessage(err), 'auth');
    }
    const res = await fetchWithTimeout(`${this.apiUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } }, API_TIMEOUT_MS);
    if (!res.ok) throw new SyncError(`Failed to load data from the server (HTTP ${res.status}).`, 'download');
    const meta = (await res.json()) as { url?: string; etag?: string; unchanged?: boolean };
    if (meta.unchanged) return null;
    if (!meta.url) throw new SyncError('Failed to load data from the server (no snapshot URL).', 'download');
    const snap = await fetchWithTimeout(meta.url, { cache: 'no-store' }, DOWNLOAD_TIMEOUT_MS);
    if (!snap.ok) throw new SyncError(`Failed to download data from the server (HTTP ${snap.status}).`, 'download');
    let data: T;
    try {
      data = (await snap.json()) as T;
    } catch (err) {
      throw new SyncError(`The downloaded data could not be read: ${errorMessage(err)}`, 'decode');
    }
    return { data, etag: meta.etag ?? null };
  }

  /** Archived content (all archived certifications, or one with `packId`):
   * their questions and the notes that show only in them. Read straight from
   * the server and never kept in the app's state. Used by the backup. */
  async fetchArchived(packId?: string): Promise<ArchivedContent> {
    const query = packId ? `?packId=${encodeURIComponent(packId)}` : '';
    const result = await this.fetchSnapshot<ArchivedContent>(`/data/archived${query}`);
    return { questions: result?.data.questions ?? [], notes: result?.data.notes ?? [] };
  }

  /** Whether the scope (one certification, or all) holds archived content not loaded in memory. */
  hasArchivedContent(packId: string | null): boolean {
    const q = this._archivedQuestionCounts();
    const n = this._archivedNoteCounts();
    if (packId) return (q[packId] ?? 0) > 0 || (n[packId] ?? 0) > 0;
    return Object.values(q).some((c) => c > 0) || this._archivedNoteTotal() > 0;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : err ? String(err) : '';
}

/** A fetch that never got a response (offline, DNS, captive portal) rejects with a TypeError. */
function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof DOMException && err.name === 'AbortError');
}

/** The `sub` claim of a Cognito id token (signature not checked: that happens at API Gateway). */
function subOf(idToken: string): string {
  try {
    const payload = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return (JSON.parse(atob(payload)) as { sub?: string }).sub ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
