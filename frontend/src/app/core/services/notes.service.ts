import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Note, NoteScope, NoteVersion, countWords, noteExcerpt } from '../models/note.model';
import { hasAssociation, noteInPack, normalizeScope, planPackDeletion as planNoteDeletion } from '../utils/note-scope.util';
import { NoteDeletionSettings } from '../models/settings.model';
import { Pack } from '../models/pack.model';
import { PacksService } from './packs.service';
import { StorageService } from './storage.service';
import { newId } from '../utils/id.util';
import { safeUploadFilename } from '../utils/upload-filename.util';

/**
 * Notes: metadata syncs like every other entity (`NOTE#` rows through
 * StorageService), while the Markdown body is read/written separately
 * through /data/notes/{id}/content, which the Lambda keeps in S3. Bodies are
 * cached in memory for the session and on the device (StorageService), and
 * every body is fetched in the background after a sync, so notes can be read
 * and edited offline; an offline edit is pushed through the outbox.
 */
@Injectable({ providedIn: 'root' })
export class NotesService {
  private readonly storage = inject(StorageService);
  private readonly packs = inject(PacksService);

  private readonly state = signal<Note[]>([]);
  private readonly bodies = new Map<string, string>();
  /** The note's `updatedAt` each in-memory body corresponds to, so a body changed on another device is fetched again. */
  private readonly bodyTimes = new Map<string, number>();
  private prefetching = false;

  readonly all = computed(() => [...this.state()].sort((a, b) => b.updatedAt - a.updatedAt));

  /** Ids of the certifications that exist, for resolving note scopes (a link to a deleted one does not count). */
  readonly packIds = computed(() => new Set(this.packs.packs().map((p) => p.id)));

  /** Notes shown in the active certification (see note-scope.util.ts), most recently edited first. */
  readonly notes = computed(() => {
    const pack = this.packs.activePack();
    const existing = this.packIds();
    return this.all().filter((n) => noteInPack(n, pack, existing));
  });

  constructor() {
    effect(() => {
      if (this.storage.ready()) this.state.set(this.storage.getNotes());
    });
    // After each sync, bring every note body onto the device for offline reading.
    effect(() => {
      if (this.storage.syncedRevision() > 0) untracked(() => void this.prefetchBodies());
    });
  }

  private remember(id: string, body: string, updatedAt: number): void {
    this.bodies.set(id, body);
    this.bodyTimes.set(id, updatedAt);
  }

  /** Downloads the bodies missing from the device or older than their note, three at a time. Stops at the first failure (offline). */
  private async prefetchBodies(): Promise<void> {
    if (this.prefetching) return;
    this.prefetching = true;
    try {
      const times = await this.storage.cachedNoteBodyTimes();
      const stale = this.state().filter(
        (n) => !this.storage.hasPendingNoteBody(n.id) && (times.get(n.id) ?? -1) < n.updatedAt,
      );
      for (let i = 0; i < stale.length; i += 3) {
        const ok = await Promise.all(stale.slice(i, i + 3).map((n) => this.fetchBody(n).then(() => true, () => false)));
        if (ok.includes(false)) break;
      }
    } finally {
      this.prefetching = false;
    }
  }

  private async fetchBody(note: Pick<Note, 'id' | 'updatedAt'>): Promise<string> {
    const res = await this.storage.apiFetch(`/data/notes/${encodeURIComponent(note.id)}/content`);
    let body: string;
    if (res.status === 404) body = '';
    else if (!res.ok) throw new Error(`Failed to load the note (HTTP ${res.status}).`);
    else body = ((await res.json()) as { markdown?: string }).markdown ?? '';
    this.remember(note.id, body, note.updatedAt);
    await this.storage.cacheNoteBody(note.id, body, note.updatedAt);
    return body;
  }

  getById(id: string): Note | undefined {
    return this.state().find((n) => n.id === id);
  }

  /** Notes shown in one certification. */
  countFor(pack: Pick<Pack, 'id' | 'provider'>): number {
    const existing = this.packIds();
    return this.state().filter((n) => noteInPack(n, pack, existing)).length;
  }

  /** Creates the metadata row immediately and the body on the first save. A
   * note always starts with an association (the caller passes one). */
  async create(scope: NoteScope, title: string, body = '', tags: string[] = []): Promise<Note> {
    if (!hasAssociation(scope)) throw new Error('A note needs at least one association.');
    const now = Date.now();
    const note: Note = {
      id: newId(),
      scope: normalizeScope(scope)!,
      title: title.trim() || 'Untitled note',
      tags,
      excerpt: noteExcerpt(body),
      wordCount: countWords(body),
      createdAt: now,
      updatedAt: now,
    };
    this.persist([note, ...this.state()]);
    // The content PUT is validated against the metadata row, so that row
    // must be written first instead of waiting out the sync debounce.
    await this.storage.flushPendingSync();
    if (body) await this.saveBody(note.id, body);
    else {
      this.remember(note.id, '', now);
      void this.storage.cacheNoteBody(note.id, '', now);
    }
    return note;
  }

  updateMeta(id: string, patch: Partial<Pick<Note, 'title' | 'tags' | 'scope'>>): void {
    if (patch.scope !== undefined && !hasAssociation(patch.scope)) throw new Error('A note needs at least one association.');
    this.persist(
      this.state().map((n) => {
        if (n.id !== id) return n;
        const next: Note = {
          ...n,
          ...(patch.title !== undefined ? { title: patch.title.trim() || n.title } : {}),
          ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
          ...(patch.scope !== undefined ? { scope: normalizeScope(patch.scope)! } : {}),
          updatedAt: Date.now(),
        };
        // The legacy single-certification link goes once a scope is set, so there is one source of truth.
        if (patch.scope !== undefined) delete next.packId;
        return next;
      }),
    );
  }

  /** What deleting a certification would do to the notes, under the user's settings. */
  planPackDeletion(packId: string, settings: NoteDeletionSettings) {
    return planNoteDeletion(this.state(), packId, this.packIds(), settings);
  }

  /** The body: from memory, from the network, or (offline, or while a local
   * edit is still waiting to be pushed) from the device. Empty string for a
   * note that has none yet. Throws only when it is nowhere. */
  async loadBody(id: string): Promise<string> {
    const updatedAt = this.getById(id)?.updatedAt ?? 0;
    const cached = this.bodies.get(id);
    if (cached !== undefined && (this.bodyTimes.get(id) ?? 0) >= updatedAt) return cached;
    if (this.storage.hasPendingNoteBody(id)) {
      const local = await this.storage.cachedNoteBody(id);
      if (local !== undefined) return local;
    }
    try {
      return await this.fetchBody({ id, updatedAt });
    } catch (err) {
      const local = cached ?? (await this.storage.cachedNoteBody(id));
      if (local !== undefined) return local;
      throw err instanceof TypeError ? new Error('This note is not on this device yet. Open it once online to read it offline.') : err;
    }
  }

  /** Saves the body on the device at once and queues it for the API (works
   * offline), and refreshes excerpt/word count on the metadata. */
  async saveBody(id: string, markdown: string): Promise<void> {
    const now = Date.now();
    this.storage.saveNoteBody(id, markdown);
    this.remember(id, markdown, now);
    this.persist(
      this.state().map((n) =>
        n.id === id ? { ...n, excerpt: noteExcerpt(markdown), wordCount: countWords(markdown), updatedAt: now } : n,
      ),
    );
  }

  /** Saved versions of the body, newest first (the first one is the current body). */
  async listVersions(id: string): Promise<NoteVersion[]> {
    const res = await this.storage.apiFetch(`/data/notes/${encodeURIComponent(id)}/versions`);
    if (!res.ok) throw new Error(`Failed to load the version history (HTTP ${res.status}).`);
    const { versions } = (await res.json()) as { versions?: NoteVersion[] };
    return versions ?? [];
  }

  /** The body as it was in one saved version. */
  async loadVersion(id: string, versionId: string): Promise<string> {
    const res = await this.storage.apiFetch(
      `/data/notes/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
    );
    if (!res.ok) throw new Error(`Failed to load that version (HTTP ${res.status}).`);
    const { markdown } = (await res.json()) as { markdown?: string };
    return markdown ?? '';
  }

  /** Uploads an image for this note and returns the reference to embed as `![alt](ref)`. */
  async uploadImage(id: string, file: File): Promise<string> {
    const res = await this.storage.apiFetch(`/data/notes/${encodeURIComponent(id)}/images`, {
      method: 'POST',
      body: JSON.stringify({ filename: safeUploadFilename(file.name, file.type) }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || 'Failed to start the upload.');
    }
    const { ref, uploadUrl } = (await res.json()) as { ref: string; uploadUrl: string };
    const put = await fetch(uploadUrl, { method: 'PUT', body: file });
    if (!put.ok) throw new Error('Upload to storage failed.');
    return ref;
  }

  /** The API deletes the metadata row and the note's whole S3 prefix (body and images). */
  async remove(id: string): Promise<boolean> {
    const ok = await this.storage.deleteItem('notes', id);
    if (!ok) return false;
    this.bodies.delete(id);
    this.bodyTimes.delete(id);
    this.persist(this.state().filter((n) => n.id !== id));
    return true;
  }

  private persist(next: Note[]): void {
    this.state.set(next);
    this.storage.saveNotes(next);
  }
}

export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out.slice(0, 12);
}
