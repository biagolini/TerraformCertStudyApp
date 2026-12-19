import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { IconComponent } from './icon.component';
import { I18nService } from '../../core/i18n/i18n.service';
import { SourcePdfService } from '../../core/services/source-pdf.service';
import { AnswerSource, QuestionSource, QuestionStatus } from '../../core/models/question.model';

/**
 * Links to the original exam paper and answer key of an imported question,
 * plus its official-answer and status badges. Renders nothing for a
 * question without a stored source (every certification question). Used by
 * the import review, the question viewer and the mock-exam runner.
 */
@Component({
  selector: 'app-source-links',
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (source(); as s) {
      @if (s.paperFile || badges().length > 0) {
        <div class="source-links">
          @if (s.questionNumber) {
            <span class="ui-faint">{{ i18n.t('source.questionNumber', { n: s.questionNumber }) }}</span>
          }
          @if (s.paperFile) {
            <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost" (click)="open(s.paperFile, s.paperPage)">
              <app-icon name="file-text" size="14" />
              {{ s.paperPage ? i18n.t('source.openPaperPage', { page: s.paperPage }) : i18n.t('source.openPaper') }}
            </button>
          }
          @if (showAnswerKey() && s.answerKeyFile) {
            <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost" (click)="open(s.answerKeyFile, s.answerKeyPage)">
              <app-icon name="list-checks" size="14" />
              {{ s.answerKeyPage ? i18n.t('source.openKeyPage', { page: s.answerKeyPage }) : i18n.t('source.openKey') }}
            </button>
          }
          @for (b of badges(); track b.key) {
            <span class="ui-chip" [class.ui-chip-good]="b.good">{{ i18n.t(b.key) }}</span>
          }
          @if (error()) {
            <span class="error" role="alert">{{ error() }}</span>
          }
        </div>
      }
    }
  `,
  styles: [
    `
      .source-links {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-xs) var(--space-sm);
        font-size: var(--font-size-sm);
      }
      .error {
        color: var(--color-red);
      }
    `,
  ],
})
export class SourceLinksComponent {
  protected readonly i18n = inject(I18nService);
  private readonly pdfs = inject(SourcePdfService);

  readonly source = input<QuestionSource | null | undefined>(null);
  readonly answerSource = input<AnswerSource | null | undefined>(null);
  readonly status = input<QuestionStatus | null | undefined>(null);
  /** The key reveals the answer, so a mock exam shows it only once the question is checked. */
  readonly showAnswerKey = input(true);

  protected readonly error = signal<string | null>(null);

  protected readonly badges = computed(() => {
    if (!this.source()) return [];
    const out: { key: string; good: boolean }[] = [];
    if (this.showAnswerKey()) {
      const a = this.answerSource();
      if (a === 'official-key') out.push({ key: this.source()?.answerReadBy === 'ai' ? 'source.officialKeyReadByAi' : 'source.officialKey', good: true });
      else if (a === 'student') out.push({ key: 'source.studentAnswer', good: true });
      else out.push({ key: 'source.noOfficialAnswer', good: false });
    }
    const st = this.status();
    if (st && st !== 'valid') out.push({ key: `source.status_${st}`, good: false });
    return out;
  });

  protected async open(fileKey: string, page?: number | null): Promise<void> {
    this.error.set(null);
    try {
      await this.pdfs.open(fileKey, page);
    } catch {
      this.error.set(this.i18n.t('source.openFailed'));
    }
  }
}
