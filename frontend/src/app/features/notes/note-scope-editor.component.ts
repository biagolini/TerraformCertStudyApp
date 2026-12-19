import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { NoteScope } from '../../core/models/note.model';
import { PROVIDER_CATEGORIES, Pack, ProviderCategory } from '../../core/models/pack.model';
import { hasAssociation, scopeCoversPack } from '../../core/utils/note-scope.util';
import { IconComponent } from '../../shared/components/icon.component';

/**
 * Where a note shows up: all certifications, whole providers, and specific
 * certifications, combined. Opened inside a certification (`lockedPack`), the
 * scope always keeps covering that certification: unchecking whatever covers
 * it puts the certification itself back in the list, and its own chip is
 * locked while nothing else covers it.
 */
@Component({
  selector: 'app-note-scope-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <fieldset class="scope">
      <legend class="ui-label">{{ i18n.t('notes.scopeTitle') }}</legend>

      <label class="switch-row">
        <button
          type="button"
          class="ui-switch"
          [class.on]="scope().all"
          (click)="setAll(!scope().all)"
          role="switch"
          [attr.aria-checked]="scope().all"
          [attr.aria-label]="i18n.t('notes.scopeAll')"
        ><span class="thumb"></span></button>
        <span>{{ i18n.t('notes.scopeAll') }}</span>
      </label>
      <p class="ui-faint hint">{{ i18n.t('notes.scopeAllHint') }}</p>

      <!-- Whatever a higher level already covers is shown as included and cannot be toggled:
           "All" covers every provider and certification, a provider covers its own certifications. -->
      <div class="group">
        <span class="group-label">{{ i18n.t('notes.scopeProviders') }}</span>
        <div class="ui-chip-row">
          @for (p of providers; track p) {
            <button
              type="button"
              class="ui-chip"
              [class.active]="scope().all || scope().providers.includes(p)"
              [attr.aria-pressed]="scope().all || scope().providers.includes(p)"
              [disabled]="scope().all"
              [title]="scope().all ? i18n.t('notes.scopeCoveredByAll') : ''"
              (click)="toggleProvider(p)"
            >{{ i18n.t('provider.' + p) }}</button>
          }
        </div>
      </div>

      <div class="group">
        <span class="group-label">{{ i18n.t('notes.scopeCertifications') }}</span>
        @if (packs().length === 0) {
          <p class="ui-faint hint">{{ i18n.t('notes.scopeNoCertifications') }}</p>
        } @else {
          <div class="ui-chip-row">
            @for (p of packs(); track p.id) {
              <button
                type="button"
                class="ui-chip"
                [class.active]="coveredBy(p) !== null || scope().packIds.includes(p.id)"
                [attr.aria-pressed]="coveredBy(p) !== null || scope().packIds.includes(p.id)"
                [disabled]="coveredBy(p) !== null || isLocked(p)"
                [title]="packTitle(p)"
                (click)="togglePack(p.id)"
              >
                @if (isLocked(p)) {
                  <app-icon name="lock" size="12" />
                }
                {{ packLabel(p) }}
              </button>
            }
          </div>
        }
      </div>

      @if (lockedPack(); as lp) {
        <p class="ui-faint hint">{{ i18n.t('notes.scopeLockedInfo', { name: packLabel(lp) }) }}</p>
      }
      @if (!valid()) {
        <p class="error" role="alert">{{ i18n.t('notes.scopeRequired') }}</p>
      }
    </fieldset>
  `,
  styles: [
    `
      :host { display: block; }
      .scope { display: flex; flex-direction: column; gap: var(--space-sm); margin: 0; padding: var(--space-md); border: 1px solid var(--bg-border); border-radius: var(--radius-lg); background: var(--bg-surface); min-width: 0; }
      .switch-row { display: flex; align-items: center; gap: var(--space-sm); font-size: var(--font-size-sm); color: var(--text-secondary); }
      .hint { margin: 0; font-size: var(--font-size-sm); }
      .group { display: flex; flex-direction: column; gap: var(--space-xs); }
      .ui-chip:disabled { opacity: 0.55; cursor: not-allowed; }
      .group-label { font-size: var(--font-size-sm); font-weight: 600; color: var(--text-secondary); }
      .ui-chip { display: inline-flex; align-items: center; gap: 4px; }
      .error { margin: 0; color: var(--color-red); font-size: var(--font-size-sm); font-weight: 600; }
    `,
  ],
})
export class NoteScopeEditorComponent {
  protected readonly i18n = inject(I18nService);

  readonly scope = model.required<NoteScope>();
  /** The certification the note is open in, if any: the scope must keep covering it. */
  readonly lockedPack = input<Pack | null>(null);
  readonly packs = input<readonly Pack[]>([]);

  protected readonly providers = PROVIDER_CATEGORIES;
  protected readonly valid = computed(() => hasAssociation(this.scope()));

  protected packLabel(p: Pack): string {
    return p.code || p.name;
  }

  /** What already includes this certification: 'all', its provider, or null. */
  protected coveredBy(p: Pack): 'all' | ProviderCategory | null {
    const s = this.scope();
    if (s.all) return 'all';
    return p.provider && s.providers.includes(p.provider) ? p.provider : null;
  }

  protected packTitle(p: Pack): string {
    const by = this.coveredBy(p);
    if (by === 'all') return this.i18n.t('notes.scopeCoveredByAll');
    if (by) return this.i18n.t('notes.scopeCoveredByProvider', { provider: this.i18n.t('provider.' + by) });
    return this.isLocked(p) ? this.i18n.t('notes.scopeLockedHint') : '';
  }

  /** The open certification's own chip cannot be turned off while nothing else covers it. */
  protected isLocked(p: Pack): boolean {
    const locked = this.lockedPack();
    if (!locked || locked.id !== p.id) return false;
    const s = this.scope();
    return !(s.all || (!!locked.provider && s.providers.includes(locked.provider)));
  }

  protected setAll(all: boolean): void {
    this.commit({ ...this.scope(), all });
  }

  protected toggleProvider(p: ProviderCategory): void {
    const s = this.scope();
    this.commit({ ...s, providers: s.providers.includes(p) ? s.providers.filter((x) => x !== p) : [...s.providers, p] });
  }

  protected togglePack(id: string): void {
    const s = this.scope();
    this.commit({ ...s, packIds: s.packIds.includes(id) ? s.packIds.filter((x) => x !== id) : [...s.packIds, id] });
  }

  private commit(next: NoteScope): void {
    this.scope.set(keepCovering(next, this.lockedPack()));
  }
}

/** Puts the open certification back in the list whenever nothing else in the scope covers it. */
export function keepCovering(scope: NoteScope, pack: Pack | null): NoteScope {
  if (!pack || scopeCoversPack(scope, pack)) return scope;
  return { ...scope, packIds: [...scope.packIds, pack.id] };
}
