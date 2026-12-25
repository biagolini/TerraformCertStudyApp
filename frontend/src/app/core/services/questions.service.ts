import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Question, withValidLetters, DisregardReason } from '../models/question.model';
import { DEFAULT_DOMAIN } from '../models/settings.model';
import { hasKeywords, searchQuestions } from '../utils/search.util';
import { SettingsService } from './settings.service';
import { PacksService } from './packs.service';
import { StorageService, isArchivedResponse } from './storage.service';

@Injectable({ providedIn: 'root' })
export class QuestionsService {
  private readonly storage = inject(StorageService);
  private readonly packs = inject(PacksService);
  private readonly settings = inject(SettingsService);

  private readonly state = signal<Question[]>([]);
  private readonly selectedIdsState = signal<ReadonlySet<string>>(new Set());
  private readonly searchQueryState = signal('');
  private readonly searchAllPacksState = signal(false);

  readonly allQuestions = computed(() =>
    [...this.state()].sort((a, b) => b.createdAt - a.createdAt),
  );

  readonly questions = computed(() => {
    const activeId = this.packs.activePack().id;
    return this.allQuestions().filter((q) => q.packId === activeId);
  });

  /** Bank shown by the question browser ('all' = every bank of the certification). */
  readonly bankFilter = signal<string>('all');
  /** Domain filter of the question browser ('' = every domain). */
  readonly domainFilter = signal<string>('');

  /** What the question browser lists: the active certification narrowed by bank and domain. */
  readonly visible = computed(() => {
    const bank = this.bankFilter();
    const domain = this.domainFilter();
    return this.questions().filter((q) => (bank === 'all' || q.bankId === bank) && (!domain || q.domain === domain));
  });

  readonly count = computed(() => this.visible().length);

  readonly selectedIds = this.selectedIdsState.asReadonly();
  readonly selectedCount = computed(() => this.selectedIdsState().size);

  readonly selectedQuestions = computed(() => {
    const ids = this.selectedIdsState();
    return this.questions().filter((q) => ids.has(q.id));
  });

  readonly domainBreakdown = computed(() => {
    const counts = new Map<string, number>();
    for (const q of this.selectedQuestions()) {
      counts.set(q.domain, (counts.get(q.domain) ?? 0) + 1);
    }
    return [...counts.entries()].map(([domain, total]) => ({ domain, total }));
  });

  readonly searchQuery = this.searchQueryState.asReadonly();
  readonly searchAllPacks = this.searchAllPacksState.asReadonly();

  /** The questions a search runs over (the bank view, or every certification). */
  readonly searchPool = computed(() => (this.searchAllPacksState() ? this.allQuestions() : this.visible()));

  readonly searchResults = computed(() => {
    const query = this.searchQueryState();
    if (!hasKeywords({ query })) return [];
    return searchQuestions(this.searchPool(), { query, ...this.settings.keywordOptions() });
  });

  readonly isSearching = computed(() => hasKeywords({ query: this.searchQueryState() }));

  constructor() {
    // Load from storage when ready
    effect(() => {
      if (this.storage.ready()) {
        const stored = this.storage.getQuestions();
        const fixed = stored.map(withValidLetters);
        // Repair once: only the questions whose letters changed are re-saved.
        if (fixed.some((q, i) => q !== stored[i])) untracked(() => this.persist(fixed));
        else this.state.set(stored);
      }
    });

    // Reset selection on active pack change
    let lastActive: string | null = null;
    effect(() => {
      const activeId = this.packs.activePack().id;
      if (lastActive !== null && lastActive !== activeId) {
        this.selectedIdsState.set(new Set());
      }
      lastActive = activeId;
    });
  }

  add(question: Question): void {
    const next = [question, ...this.state()];
    this.persist(next);
  }

  updateDomain(id: string, domain: string): void {
    const next = this.state().map((q) =>
      q.id === id ? { ...q, domain: domain || DEFAULT_DOMAIN } : q,
    );
    this.persist(next);
  }

  /** Moves questions to another bank of the same certification. */
  moveToBank(ids: readonly string[], bankId: string): void {
    const set = new Set(ids);
    const now = Date.now();
    this.persist(this.state().map((q) => (set.has(q.id) ? { ...q, bankId, updatedAt: now } : q)));
  }

  updatePartial(
    id: string,
    partial: Partial<Omit<Question, 'id' | 'packId' | 'createdAt'>>,
  ): void {
    const next = this.state().map((q) =>
      q.id === id ? { ...q, ...partial, updatedAt: Date.now() } : q,
    );
    this.persist(next);
  }

  /**
   * Stores a user-approved correction through the dedicated endpoint, which
   * updates the existing item in place (it never creates one). The local copy
   * changes only after the server confirms, and the id always comes from the
   * question already in the app, never from the corrected JSON.
   */
  async applyCorrection(id: string, corrected: Question): Promise<{ ok: true; question: Question } | { ok: false; error: string }> {
    // A pending debounced write of this question would otherwise land after
    // the correction and put the old text back.
    await this.storage.flushPendingSync();
    let res: Response;
    try {
      res = await this.storage.apiFetch(`/data/questions/${encodeURIComponent(id)}/correction`, {
        method: 'POST',
        body: JSON.stringify({ question: { ...corrected, id } }),
      });
    } catch {
      return { ok: false, error: 'network' };
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'permission' };
      if (res.status === 404) return { ok: false, error: 'notFound' };
      if (res.status === 409) return { ok: false, error: (await isArchivedResponse(res)) ? 'archived' : 'conflict' };
      const detail = await res.json().then((b: { error?: string }) => b.error ?? '').catch(() => '');
      return { ok: false, error: detail ? `server:${detail}` : 'server' };
    }
    const stored = ((await res.json()) as { question: Question }).question;
    this.storage.replaceQuestionLocal(stored);
    this.state.update((all) => all.map((q) => (q.id === id ? stored : q)));
    return { ok: true, question: stored };
  }

  /** Marks a question as not counting (null = counts again). */
  setDisregarded(id: string, reason: DisregardReason | null): void {
    this.updatePartial(id, { disregarded: reason ?? undefined });
  }

  toggleStarred(id: string): void {
    const current = this.getById(id);
    this.updatePartial(id, { starred: !(current?.starred ?? false) });
  }

  remove(id: string): void {
    this.persist(this.state().filter((q) => q.id !== id));
    this.deselect(id);
  }

  async clearActivePack(): Promise<{ deleted: number; failed: number }> {
    const activeId = this.packs.activePack().id;
    return this.removeByPackId(activeId);
  }

  /** Deletes every question in a pack — awaits each backend DELETE and only
   * removes locally the ones actually confirmed deleted server-side. A
   * fire-and-forget version of this previously let a failed (or merely
   * slow) backend delete "disappear" locally only to reappear on the next
   * sync, since nothing was actually removed on the server.
   *
   * Deletes are sent in small sequential batches, not all at once. Pay
   * attention to the Lambda "Concurrent executions" quota of the account
   * the app runs in (shared by every function in the Region; new accounts
   * can start as low as 10): firing e.g. 178 DELETEs in parallel via one
   * Promise.all can exceed it, and API Gateway surfaces Lambda throttling
   * as a flood of HTTP 500s rather than 429s. */
  async removeByPackId(packId: string): Promise<{ deleted: number; failed: number }> {
    const toDelete = this.state().filter((q) => q.packId === packId);
    if (toDelete.length === 0) return { deleted: 0, failed: 0 };

    const BATCH_SIZE = 4;
    const deletedIds = new Set<string>();
    for (let i = 0; i < toDelete.length; i += BATCH_SIZE) {
      const batch = toDelete.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(batch.map((q) => this.storage.deleteQuestion(q.id)));
      batch.forEach((q, idx) => {
        if (results[idx]) deletedIds.add(q.id);
      });
    }

    const next = this.state().filter((q) => !deletedIds.has(q.id));
    this.persist(next);
    this.selectedIdsState.set(new Set());

    return { deleted: deletedIds.size, failed: toDelete.length - deletedIds.size };
  }

  toggleSelected(id: string): void {
    const next = new Set(this.selectedIdsState());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.selectedIdsState.set(next);
  }

  selectAll(): void {
    this.selectedIdsState.set(new Set(this.visible().map((q) => q.id)));
  }

  deselectAll(): void {
    this.selectedIdsState.set(new Set());
  }

  deselect(id: string): void {
    if (!this.selectedIdsState().has(id)) return;
    const next = new Set(this.selectedIdsState());
    next.delete(id);
    this.selectedIdsState.set(next);
  }

  setSearchQuery(query: string): void {
    this.searchQueryState.set(query);
  }

  setSearchAllPacks(all: boolean): void {
    this.searchAllPacksState.set(all);
  }

  getById(id: string): Question | undefined {
    return this.state().find((q) => q.id === id);
  }

  private persist(next: Question[]): void {
    this.state.set(next);
    this.storage.saveQuestions(next);
  }
}
