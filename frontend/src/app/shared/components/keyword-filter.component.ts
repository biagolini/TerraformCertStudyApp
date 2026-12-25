import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/i18n/i18n.service';
import { SettingsService } from '../../core/services/settings.service';
import { hasKeywords, KeywordMatch, KeywordWords } from '../../core/utils/search.util';

/**
 * Keyword box plus its two options (all/any keyword, multi-word keywords as an
 * exact phrase or as separate words). Used by the question bank search and the
 * mock-exam setup; both apply the result with search.util.ts, and the options
 * are stored once in AppSettings so the two screens behave the same way. The
 * options appear once something is typed, to keep an idle search box small.
 */
@Component({
  selector: 'app-keyword-filter',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="keyword-filter">
      <label class="ui-search">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M11 18a7 7 0 100-14 7 7 0 000 14zm9 2l-4-4"/></svg>
        <input
          class="ui-input"
          type="search"
          [ngModel]="query()"
          (ngModelChange)="query.set($event)"
          [placeholder]="i18n.t('keywordFilter.placeholder')"
          [attr.aria-label]="label() || i18n.t('keywordFilter.placeholder')"
        />
      </label>
      @if (active()) {
        @if (total() !== null) {
          <!-- "N of M" next to the box, the usual way search UIs report a filter
               (announced politely to screen readers as it changes). -->
          <p class="count" role="status" aria-live="polite" [class.none]="matched() === 0">
            <strong>{{ matched() }}</strong>/{{ total() }}
            <span>{{ i18n.t('keywordFilter.count', { matched: matched() ?? 0, total: total() ?? 0 }) }}</span>
          </p>
        }
        <div class="options">
          <div class="ui-segmented" role="group" [attr.aria-label]="i18n.t('keywordFilter.match')">
            @for (m of matches; track m) {
              <button type="button" [class.on]="options().match === m" [attr.aria-pressed]="options().match === m" (click)="setMatch(m)">
                {{ i18n.t('keywordFilter.match_' + m) }}
              </button>
            }
          </div>
          <div class="ui-segmented" role="group" [attr.aria-label]="i18n.t('keywordFilter.words')">
            @for (w of wordModes; track w) {
              <button type="button" [class.on]="options().words === w" [attr.aria-pressed]="options().words === w" (click)="setWords(w)">
                {{ i18n.t('keywordFilter.words_' + w) }}
              </button>
            }
          </div>
        </div>
        <p class="hint">{{ i18n.t('keywordFilter.hint') }}</p>
      }
    </div>
  `,
  styles: [
    `
      .keyword-filter {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        min-width: 0;
      }
      .keyword-filter .ui-search {
        max-width: none;
      }
      .options {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-sm);
      }
      .count {
        margin: 0;
        display: flex;
        align-items: baseline;
        gap: var(--space-xs);
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
      }
      .count strong {
        color: var(--text-primary);
      }
      .count span {
        color: var(--text-faint);
        font-size: var(--font-size-xs);
      }
      .count.none strong {
        color: var(--color-red);
      }
      .hint {
        margin: 0;
        color: var(--text-faint);
        font-size: var(--font-size-xs);
      }
    `,
  ],
})
export class KeywordFilterComponent {
  protected readonly i18n = inject(I18nService);
  private readonly settings = inject(SettingsService);

  readonly query = model('');
  /** Accessible name of the input, when the screen has its own wording. */
  readonly label = input('');
  /** Questions that pass the filter, and how many were considered; the count
   * line ("5/75") shows only when the caller passes the total. */
  readonly matched = input<number | null>(null);
  readonly total = input<number | null>(null);

  protected readonly options = this.settings.keywordOptions;
  protected readonly active = computed(() => hasKeywords({ query: this.query() }));
  protected readonly matches: KeywordMatch[] = ['all', 'any'];
  protected readonly wordModes: KeywordWords[] = ['separate', 'phrase'];

  setMatch(match: KeywordMatch): void {
    this.settings.setKeywordOptions({ match });
  }

  setWords(words: KeywordWords): void {
    this.settings.setKeywordOptions({ words });
  }
}
