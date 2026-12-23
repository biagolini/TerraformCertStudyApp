import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { IconComponent } from './icon.component';
import { I18nService } from '../../core/i18n/i18n.service';
import { ANSWER_CAUSES, ANSWER_CONFIDENCES, AnswerCause, AnswerConfidence, AnswerFeedback, ExportDecision } from '../../core/models/answer-feedback.model';

/**
 * The student's self-assessment of one mock-exam answer (see AnswerFeedback),
 * shown once the result is known: right after "Check answer" in an
 * instant-feedback exam, on the results screen in a strict one. Everything
 * is optional and one tap each; the cause/export part starts folded so it
 * never slows down a student who does not want it. The parent decides where
 * a change is saved (running session or finished attempt).
 */
@Component({
  selector: 'app-answer-feedback',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <!-- A swipe inside the block must never turn the page of the exam. -->
    <section class="feedback" role="region" [attr.aria-label]="i18n.t('feedback.title')" (touchstart)="$event.stopPropagation()">
      <div class="row">
        <span class="ui-label">{{ i18n.t('feedback.confidenceLabel') }}</span>
        <div class="ui-segmented" role="radiogroup" [attr.aria-label]="i18n.t('feedback.confidenceLabel')">
          @for (c of confidences; track c) {
            <button type="button" role="radio" [attr.aria-checked]="feedback().confidence === c" [class.on]="feedback().confidence === c" (click)="setConfidence(c)">{{ i18n.t('feedback.confidence_' + c) }}</button>
          }
        </div>
      </div>
      @if (feedback().confidence === 'doubt' && doubtOptions().length > 0) {
        <div class="row">
          <span class="ui-faint">{{ i18n.t('feedback.doubtWith') }}</span>
          <div class="ui-chip-row">
            @for (l of doubtOptions(); track l) {
              <button type="button" class="ui-chip" [attr.aria-pressed]="isDoubt(l)" (click)="toggleDoubt(l)">{{ l }}</button>
            }
          </div>
        </div>
      }

      <button type="button" class="ui-btn ui-btn-ghost ui-btn-sm more" [attr.aria-expanded]="expanded()" (click)="open.set(!expanded())">
        <app-icon [name]="expanded() ? 'chevron-down' : 'chevron-right'" size="14" />
        {{ i18n.t('feedback.more') }}
        @if (markedCount() > 0) { <span class="ui-chip">{{ markedCount() }}</span> }
      </button>
      @if (expanded()) {
        <div class="col">
          <span class="ui-label">{{ i18n.t('feedback.causeLabel') }}</span>
          <div class="ui-chip-row">
            @for (c of causes; track c) {
              <button type="button" class="ui-chip" [attr.aria-pressed]="hasCause(c)" (click)="toggleCause(c)">{{ i18n.t('feedback.cause_' + c) }}</button>
            }
          </div>
        </div>
        <div class="col">
          <span class="ui-label">{{ i18n.t('feedback.decisionLabel') }}</span>
          <div class="ui-chip-row">
            <!-- Only the decision that changes something for this result: a
                 right answer is left out by the usual "wrong" filter, a wrong
                 one is included. A stored decision is always shown, so it can be undone. -->
            @for (d of decisions(); track d) {
              <button type="button" class="ui-chip" [attr.aria-pressed]="feedback().exportDecision === d" (click)="toggleDecision(d)">{{ i18n.t('feedback.decision_' + d) }}</button>
            }
          </div>
        </div>
      }
    </section>
  `,
  styles: [
    `
      .feedback {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border: 1px solid var(--bg-border);
        border-radius: var(--radius-md);
        background: var(--bg-elevated);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-xs) var(--space-sm);
      }
      .col {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .more {
        align-self: flex-start;
      }
    `,
  ],
})
export class AnswerFeedbackComponent {
  protected readonly i18n = inject(I18nService);
  protected readonly confidences = ANSWER_CONFIDENCES;
  protected readonly causes = ANSWER_CAUSES;

  readonly feedback = input<AnswerFeedback>({});
  /** Whether the answer got full marks. */
  readonly correct = input(false);
  /** Letters of the alternatives as shown. */
  readonly letters = input<readonly string[]>([]);
  /** Letters the student picked, left out of the "torn between" choices. */
  readonly selected = input<readonly string[]>([]);
  readonly changed = output<Partial<AnswerFeedback>>();

  /** null = follow the default (open when something below is already marked). */
  protected readonly open = signal<boolean | null>(null);
  protected readonly expanded = computed(() => this.open() ?? this.markedCount() > 0);
  protected readonly markedCount = computed(() => (this.feedback().causes?.length ?? 0) + (this.feedback().exportDecision ? 1 : 0));
  protected readonly doubtOptions = computed(() => this.letters().filter((l) => !this.selected().includes(l)));
  protected readonly decisions = computed<ExportDecision[]>(() => {
    const own: ExportDecision = this.correct() ? 'include' : 'exclude';
    const stored = this.feedback().exportDecision;
    return stored && stored !== own ? [own, stored] : [own];
  });

  protected setConfidence(c: AnswerConfidence): void {
    // Tapping the chosen option again clears it.
    const next = this.feedback().confidence === c ? undefined : c;
    this.changed.emit({ confidence: next, ...(next === 'doubt' ? {} : { doubtLetters: undefined }) });
  }

  protected isDoubt(letter: string): boolean {
    return this.feedback().doubtLetters?.includes(letter) ?? false;
  }

  protected toggleDoubt(letter: string): void {
    const current = this.feedback().doubtLetters ?? [];
    this.changed.emit({ doubtLetters: current.includes(letter) ? current.filter((l) => l !== letter) : [...current, letter] });
  }

  protected hasCause(c: AnswerCause): boolean {
    return this.feedback().causes?.includes(c) ?? false;
  }

  protected toggleCause(c: AnswerCause): void {
    const current = this.feedback().causes ?? [];
    this.changed.emit({ causes: current.includes(c) ? current.filter((x) => x !== c) : [...current, c] });
  }

  protected toggleDecision(d: ExportDecision): void {
    this.changed.emit({ exportDecision: this.feedback().exportDecision === d ? undefined : d });
  }
}
