import { Injectable, signal } from '@angular/core';
import { LocalDb } from './local-db';

/** What happened during boot and sync, for telling apart "booted from local
 * data", "sync interrupted", "download failed" and the like, mainly on Safari
 * where there is no console at hand. Details are counts, statuses and error
 * messages only: never titles, note text, questions or emails. */
export type SyncEventType =
  | 'boot_local_data'
  | 'boot_no_local_data'
  | 'boot_offline_identity'
  | 'storage_unavailable'
  | 'storage_persisted'
  | 'sync_start'
  | 'sync_ok'
  | 'sync_unchanged'
  | 'sync_interrupted'
  | 'push_ok'
  | 'push_rejected'
  | 'download_error'
  | 'decode_error'
  | 'persist_error'
  | 'state_apply_error'
  | 'auth_offline'
  | 'auth_invalid'
  | 'sw_ready'
  | 'sw_update'
  | 'sw_unrecoverable'
  | 'online'
  | 'offline';

export interface SyncEvent {
  at: number;
  type: SyncEventType;
  detail?: Record<string, string | number | boolean | null>;
}

const MAX_ENTRIES = 300;

@Injectable({ providedIn: 'root' })
export class SyncLogService {
  private readonly state = signal<SyncEvent[]>([]);
  readonly entries = this.state.asReadonly();
  private db: LocalDb | null = null;
  private seq = 0;

  /** Loads the persisted log and keeps writing to it from now on. */
  async attach(db: LocalDb): Promise<void> {
    this.db = db;
    try {
      const saved = (await db.entries<SyncEvent>('log', '')).map(([, e]) => e);
      this.state.set([...saved, ...this.state()].slice(-MAX_ENTRIES));
      const keys = (await db.entries<SyncEvent>('log', '')).map(([k]) => k);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await db.delete('log', k);
    } catch {
      // The log must never break the app.
    }
  }

  log(type: SyncEventType, detail?: SyncEvent['detail']): void {
    const event: SyncEvent = { at: Date.now(), type, ...(detail ? { detail } : {}) };
    this.state.update((list) => [...list, event].slice(-MAX_ENTRIES));
    console.info(`[sync] ${type}`, detail ?? '');
    const key = `${String(event.at).padStart(15, '0')}-${String(this.seq++).padStart(4, '0')}`;
    void this.db?.put('log', key, event).catch(() => {});
  }

  /** The log as plain text, newest last, for "Copy diagnostic log". */
  asText(context: Record<string, string | number | boolean | null>): string {
    const head = Object.entries(context).map(([k, v]) => `${k}: ${v}`);
    const lines = this.state().map(
      (e) => `${new Date(e.at).toISOString()} ${e.type}${e.detail ? ' ' + JSON.stringify(e.detail) : ''}`,
    );
    return [...head, '', ...lines].join('\n');
  }
}
