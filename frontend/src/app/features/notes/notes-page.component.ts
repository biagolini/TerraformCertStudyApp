import { IconComponent } from '../../shared/components/icon.component';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { NotesService } from '../../core/services/notes.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { examPath } from '../../core/utils/routes.util';
import { NoteEditorComponent } from './note-editor.component';
import { NoteSortMenuComponent } from './note-sort-menu.component';
import { SettingsService } from '../../core/services/settings.service';
import { NOTE_LIST_VIEWS, Note, sortNotes } from '../../core/models/note.model';
import { PacksService } from '../../core/services/packs.service';
import { ProviderCategory } from '../../core/models/pack.model';
import { noteInPack, resolveScope, scopeForPack } from '../../core/utils/note-scope.util';
import { NoteScopeBadgesComponent } from './note-scope-badges.component';
import { exportNotesZip } from './note-export';
import { ImageAssetService } from '../../core/services/image-asset.service';
import { ExportService } from '../../core/services/export.service';

/** Note bodies loaded in parallel by "Export all". */
const EXPORT_BATCH = 4;

/** What the All notes page is narrowed to. */
type GlobalFilter = { kind: 'none' } | { kind: 'missing' } | { kind: 'provider'; provider: ProviderCategory } | { kind: 'pack'; packId: string };

/**
 * One page for both note lists, told apart by the route:
 * - /exam/:packId/notes[/:noteId]: the notes shown in that certification
 *   (its own, its provider's, and the ones shared with all);
 * - /notes[/:noteId]: every note, with filters by provider and certification.
 * The editor opens in the same context, which decides what the note may do
 * there (see NoteEditorComponent.contextPack).
 */
@Component({
  selector: 'app-notes-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, FormsModule, RouterLink, NoteEditorComponent, NoteSortMenuComponent, NoteScopeBadgesComponent],
  template: `
    @if (noteId(); as id) {
      @if (notes.getById(id); as note) {
        <app-note-editor [note]="note" [contextPack]="contextPack()" (back)="toList()" (deleted)="toList()" />
      } @else {
        <section class="ui-empty">
          <h3>{{ i18n.t('notes.notFound') }}</h3>
          <a class="ui-btn" [routerLink]="listLink()">{{ i18n.t('notes.backToNotes') }}</a>
        </section>
      }
    } @else {
      <div class="ui-page">
        <header class="ui-page-head">
          <div>
            <h2>{{ global() ? i18n.t('notes.allTitle') : i18n.t('notes.title') }}</h2>
            <p>{{ global() ? i18n.t('notes.allSubtitle') : i18n.t('notes.subtitle') }}</p>
          </div>
          <div class="ui-actions">
            @if (!global()) {
              <a class="ui-btn" routerLink="/notes"><app-icon name="layers" /> {{ i18n.t('notes.allLink') }}</a>
            }
            @if (filtered().length > 0) {
              <button
                type="button"
                class="ui-btn"
                [disabled]="exporting() !== null"
                (click)="exportAll()"
                [title]="i18n.t('notes.exportAllHint', { n: filtered().length })"
              >
                <app-icon name="download" />
                @if (exporting(); as p) {
                  {{ i18n.t('notes.exportAllProgress', { done: p.done, total: p.total }) }}
                } @else {
                  {{ i18n.t('notes.exportAll', { n: filtered().length }) }}
                }
              </button>
            }
            <button type="button" class="ui-btn ui-btn-primary" [disabled]="creating()" (click)="create()"><app-icon name="plus" /> {{ i18n.t('notes.newNote') }}</button>
          </div>
        </header>

        @if (exportError(); as e) {
          <p class="export-error" role="alert">{{ i18n.t('notes.exportAllFailed') }} {{ e }}</p>
        }
        @if (base().length > 0) {
          <div class="tools">
            <div class="search-row">
            <label class="ui-search">
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M11 18a7 7 0 100-14 7 7 0 000 14zm9 2l-4-4"/></svg>
              <input class="ui-input" type="search" [ngModel]="query()" (ngModelChange)="query.set($event)" [placeholder]="i18n.t('notes.search')" [attr.aria-label]="i18n.t('notes.search')" />
            </label>
            <app-note-sort-menu />
            <div class="ui-segmented view-toggle" role="group" [attr.aria-label]="i18n.t('notes.viewAs')">
              @for (v of views; track v) {
                <button type="button" [class.on]="view() === v" [attr.aria-pressed]="view() === v" (click)="settings.setNoteListView(v)" [attr.aria-label]="i18n.t('notes.view_' + v)" [title]="i18n.t('notes.view_' + v)">
                  <app-icon [name]="v === 'cards' ? 'layout-grid' : 'list'" size="16" />
                </button>
              }
            </div>
            </div>
            @if (global()) {
              <div class="ui-chip-row" role="group" [attr.aria-label]="i18n.t('notes.filterBy')">
                <button type="button" class="ui-chip" [class.active]="filter().kind === 'none'" (click)="filter.set({ kind: 'none' })">{{ i18n.t('notes.filterAll') }}</button>
                @for (p of providerOptions(); track p) {
                  <button type="button" class="ui-chip" [class.active]="isProviderFilter(p)" (click)="toggleFilter({ kind: 'provider', provider: p })">{{ i18n.t('provider.' + p) }}</button>
                }
                @for (p of packs.packs(); track p.id) {
                  <button type="button" class="ui-chip" [class.active]="isPackFilter(p.id)" (click)="toggleFilter({ kind: 'pack', packId: p.id })">{{ p.code || p.name }}</button>
                }
                @if (missingCount() > 0) {
                  <button type="button" class="ui-chip ui-chip-bad" [class.active]="filter().kind === 'missing'" (click)="toggleFilter({ kind: 'missing' })"><app-icon name="alert-triangle" size="12" /> {{ i18n.t('notes.scopeMissingBadge') }} ({{ missingCount() }})</button>
                }
              </div>
            }
            @if (tags().length > 0) {
              <div class="ui-chip-row">
                @for (t of tags(); track t) {
                  <button type="button" class="ui-chip" [class.active]="tag() === t" (click)="tag.set(tag() === t ? '' : t)">#{{ t }}</button>
                }
              </div>
            }
          </div>
        }

        @if (base().length === 0) {
          <section class="ui-empty">
            <span class="icon" aria-hidden="true"><app-icon name="file-text" size="28" /></span>
            <h3>{{ i18n.t('notes.emptyTitle') }}</h3>
            <p>{{ i18n.t('notes.emptyBody') }}</p>
            <button type="button" class="ui-btn ui-btn-primary" [disabled]="creating()" (click)="create()"><app-icon name="plus" /> {{ i18n.t('notes.newNote') }}</button>
          </section>
        } @else if (view() === 'table') {
          @if (filtered().length === 0) {
            <p class="ui-muted">{{ i18n.t('notes.noMatch') }}</p>
          } @else {
            <div class="ui-card table-wrap">
              <table class="note-table">
                <thead>
                  <tr>
                    <th scope="col">{{ i18n.t('notes.sort_title') }}</th>
                    <th scope="col" class="col-tags">{{ i18n.t('notes.tags') }}</th>
                    @if (global()) {
                      <th scope="col" class="col-scope">{{ i18n.t('notes.scopeTitle') }}</th>
                    }
                    <th scope="col" class="num">{{ i18n.t('notes.sort_wordCount') }}</th>
                    <th scope="col" class="col-created">{{ i18n.t('notes.sort_createdAt') }}</th>
                    <th scope="col">{{ i18n.t('notes.sort_updatedAt') }}</th>
                  </tr>
                </thead>
                <tbody>
                  @for (n of filtered(); track n.id) {
                    <!-- The whole row opens the note; the title link keeps it reachable by keyboard. -->
                    <tr (click)="open(n.id)">
                      <td class="col-title">
                        <a [routerLink]="noteLink(n.id)" (click)="$event.stopPropagation()">{{ n.title || i18n.t('notes.untitled') }}</a>
                        <span class="ui-faint ui-clamp-2 row-excerpt">{{ n.excerpt || i18n.t('notes.emptyNote') }}</span>
                      </td>
                      <td class="col-tags">
                        @if (n.tags.length) {
                          <div class="ui-chip-row">
                            @for (t of n.tags; track t) {
                              <span class="ui-chip">#{{ t }}</span>
                            }
                          </div>
                        }
                      </td>
                      @if (global()) {
                        <td class="col-scope"><app-note-scope-badges [note]="n" /></td>
                      }
                      <td class="num">{{ n.wordCount }}</td>
                      <td class="col-created">{{ formatDate(n.createdAt) }}</td>
                      <td>{{ formatDate(n.updatedAt) }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        } @else {
          <div class="ui-grid">
            @for (n of filtered(); track n.id) {
              <a class="ui-card ui-card-hover note-card" [routerLink]="noteLink(n.id)">
                <h3>{{ n.title }}</h3>
                <p class="ui-muted ui-clamp-2 excerpt">{{ n.excerpt || i18n.t('notes.emptyNote') }}</p>
                @if (n.tags.length) {
                  <div class="ui-chip-row">
                    @for (t of n.tags; track t) {
                      <span class="ui-chip">#{{ t }}</span>
                    }
                  </div>
                }
                @if (global() || isOrphan(n)) {
                  <app-note-scope-badges [note]="n" />
                }
                <span class="ui-faint meta">{{ i18n.t('notes.words', { n: n.wordCount }) }} · {{ formatDate(n.updatedAt) }}</span>
              </a>
            } @empty {
              <p class="ui-muted">{{ i18n.t('notes.noMatch') }}</p>
            }
          </div>
        }
        @if (error()) {
          <p class="error" role="alert">{{ error() }}</p>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        grid-column: 1 / -1;
        min-width: 0;
      }
      .tools {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
      }
      .search-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
      }
      .export-error {
        margin: 0;
        color: var(--color-red);
        font-size: var(--font-size-sm);
      }
      .search-row .ui-search {
        flex: 1 1 240px;
      }
      .view-toggle > button {
        display: inline-flex;
        align-items: center;
        padding: 6px 10px;
      }
      .table-wrap {
        padding: 0;
        /* A narrow phone scrolls the table sideways instead of squeezing the title. */
        overflow-x: auto;
      }
      .note-table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--font-size-sm);
      }
      .note-table th,
      .note-table td {
        padding: var(--space-sm) var(--space-md);
        text-align: left;
        vertical-align: top;
        border-bottom: 1px solid var(--bg-border);
      }
      .note-table thead th {
        font-size: var(--font-size-xs);
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--text-faint);
        white-space: nowrap;
      }
      .note-table tbody tr {
        cursor: pointer;
        transition: background var(--transition-fast);
      }
      .note-table tbody tr:hover {
        background: var(--bg-subtle);
      }
      .note-table tbody tr:last-child td {
        border-bottom: 0;
      }
      .note-table td:not(.col-title):not(.col-tags) {
        white-space: nowrap;
        color: var(--text-muted);
      }
      .col-title {
        min-width: 220px;
      }
      .col-title a {
        display: block;
        font-weight: 700;
        color: var(--text-primary);
        text-decoration: none;
      }
      .col-title a:hover {
        color: var(--color-purple);
      }
      .row-excerpt {
        font-size: var(--font-size-xs);
      }
      .num {
        text-align: right !important;
        font-variant-numeric: tabular-nums;
      }
      @media (max-width: 640px) {
        .col-created,
        .col-scope,
        .col-tags {
          display: none;
        }
      }
      .note-card {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        color: inherit;
        text-decoration: none;
        min-height: 150px;
      }
      .note-card h3 {
        font-size: var(--font-size-lg);
        font-weight: 700;
      }
      .excerpt {
        font-size: var(--font-size-sm);
      }
      .meta {
        margin-top: auto;
      }
      .icon {
        font-size: 32px;
      }
      .error {
        color: var(--color-red);
      }
    `,
  ],
})
export class NotesPageComponent {
  protected readonly notes = inject(NotesService);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18nService);
  protected readonly settings = inject(SettingsService);
  protected readonly views = NOTE_LIST_VIEWS;
  /** Cards or table; saved in the user's settings, so it follows them across visits and browsers. */
  readonly view = this.settings.noteListView;

  protected readonly packs = inject(PacksService);
  private readonly images = inject(ImageAssetService);
  private readonly exporter = inject(ExportService);

  /** Progress of "Export all" (bodies loaded so far), null when idle. */
  readonly exporting = signal<{ done: number; total: number } | null>(null);
  readonly exportError = signal<string | null>(null);

  /** Set on /exam/:packId/notes, absent on /notes (the All notes page). */
  readonly packId = input<string | null>(null);
  readonly noteId = input<string | null>(null);

  readonly global = computed(() => !this.packId());
  /** The certification this page is in; the workspace resolver makes it the active one. */
  readonly contextPack = computed(() => (this.global() ? null : this.packs.activePack()));
  readonly filter = signal<GlobalFilter>({ kind: 'none' });

  /** Every note this page can show before search, tag and filters. */
  readonly base = computed(() => (this.global() ? this.notes.all() : this.notes.notes()));

  /** Providers worth offering as a filter: those of a certification or named by a note. */
  readonly providerOptions = computed(() => {
    const set = new Set<ProviderCategory>();
    for (const p of this.packs.packs()) if (p.provider) set.add(p.provider);
    for (const n of this.notes.all()) for (const p of resolveScope(n, this.notes.packIds()).providers) set.add(p);
    return [...set].sort();
  });
  readonly missingCount = computed(() => this.notes.all().filter((n) => this.isOrphan(n)).length);

  readonly query = signal('');
  readonly tag = signal('');
  readonly creating = signal(false);
  readonly error = signal<string | null>(null);

  readonly tags = computed(() => [...new Set(this.base().flatMap((n) => n.tags))].sort());

  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const tag = this.tag();
    const matching = this.base()
      .filter((n) => this.matchesFilter(n))
      .filter((n) => !tag || n.tags.includes(tag))
      .filter((n) => !q || `${n.title} ${n.excerpt} ${n.tags.join(' ')}`.toLowerCase().includes(q));
    return sortNotes(matching, this.settings.noteSort(), this.i18n.lang());
  });

  /** Downloads the notes listed right now (every note, unless a search, tag or
   * filter narrows the list) as one .zip of Markdown files with a shared img/
   * folder; see exportNotesZip. Bodies live in S3, so each one is loaded first,
   * a few at a time. Any failure stops the export instead of leaving a note
   * empty in the file. */
  async exportAll(): Promise<void> {
    const list = this.filtered();
    if (list.length === 0 || this.exporting()) return;
    this.exportError.set(null);
    this.exporting.set({ done: 0, total: list.length });
    try {
      const bodies = new Array<string>(list.length);
      let done = 0;
      for (let i = 0; i < list.length; i += EXPORT_BATCH) {
        await Promise.all(
          list.slice(i, i + EXPORT_BATCH).map(async (note, j) => {
            bodies[i + j] = await this.notes.loadBody(note.id);
            this.exporting.set({ done: ++done, total: list.length });
          }),
        );
      }
      const pack = this.contextPack();
      const zipName = pack ? `${pack.code || pack.name} ${this.i18n.t('notes.title')}` : this.i18n.t('notes.allTitle');
      const file = await exportNotesZip(
        list.map((n, i) => ({ title: n.title || this.i18n.t('notes.untitled'), markdown: bodies[i] })),
        (ref) => this.images.download(ref),
        zipName,
      );
      this.exporter.downloadBlob(file.blob, file.filename);
    } catch (err) {
      this.exportError.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.exporting.set(null);
    }
  }

  listLink(): string[] {
    const packId = this.packId();
    return packId ? examPath(packId, 'notes') : ['/notes'];
  }

  noteLink(id: string): string[] {
    const packId = this.packId();
    return packId ? examPath(packId, 'notes', id) : ['/notes', id];
  }

  isOrphan(n: Note): boolean {
    return resolveScope(n, this.notes.packIds()).missing;
  }

  isProviderFilter(p: ProviderCategory): boolean {
    const f = this.filter();
    return f.kind === 'provider' && f.provider === p;
  }

  isPackFilter(id: string): boolean {
    const f = this.filter();
    return f.kind === 'pack' && f.packId === id;
  }

  toggleFilter(next: GlobalFilter): void {
    this.filter.set(JSON.stringify(next) === JSON.stringify(this.filter()) ? { kind: 'none' } : next);
  }

  /** "Shown in" semantics, like a certification's own list: a provider filter
   * keeps the notes that would show in a certification of that provider. */
  private matchesFilter(n: Note): boolean {
    if (!this.global()) return true;
    const f = this.filter();
    const existing = this.notes.packIds();
    switch (f.kind) {
      case 'none':
        return true;
      case 'missing':
        return resolveScope(n, existing).missing;
      case 'pack': {
        const pack = this.packs.packs().find((p) => p.id === f.packId);
        return !!pack && noteInPack(n, pack, existing);
      }
      case 'provider': {
        const r = resolveScope(n, existing);
        const providerOf = new Map(this.packs.packs().map((p) => [p.id, p.provider]));
        return r.all || r.providers.includes(f.provider) || r.packIds.some((id) => providerOf.get(id) === f.provider);
      }
    }
  }

  open(id: string): void {
    void this.router.navigate(this.noteLink(id));
  }

  toList(): void {
    void this.router.navigate(this.listLink());
  }

  async create(): Promise<void> {
    this.creating.set(true);
    this.error.set(null);
    try {
      // Inside a certification a new note belongs to it; on the All notes page
      // it starts shared with all certifications (the user narrows it in the editor).
      const packId = this.packId();
      const scope = packId ? scopeForPack(packId) : { all: true, providers: [], packIds: [] };
      const note = await this.notes.create(scope, this.i18n.t('notes.untitled'));
      void this.router.navigate(this.noteLink(note.id));
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.creating.set(false);
    }
  }

  formatDate(ts: number): string {
    return new Date(ts).toLocaleDateString(this.i18n.lang(), { dateStyle: 'medium' });
  }
}
