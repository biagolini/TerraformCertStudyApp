import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/i18n/i18n.service';
import { Question } from '../../core/models/question.model';
import { ScoreOverride } from '../../core/models/quiz.model';
import { QuestionsService } from '../../core/services/questions.service';
import { QuizService } from '../../core/services/quiz.service';
import { CorrectionCheck, buildCorrectionText, validateCorrection } from '../../core/utils/question-correction.util';
import { IconComponent } from '../../shared/components/icon.component';

/**
 * "Suggest correction" for one question of the open mock exam: a button and an
 * inline panel below the question. The student copies the question to an AI,
 * pastes the corrected JSON back, reviews the differences and picks how the
 * question counts in this exam. Nothing is written until "Confirm and save".
 * Opening or closing the panel never touches the exam itself.
 */
@Component({
  selector: 'app-question-correction',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, IconComponent],
  template: `
    <div class="correction">
      <button type="button" class="ui-btn ui-btn-ghost ui-btn-sm toggle" [attr.aria-expanded]="open()" (click)="open.set(!open())">
        <app-icon name="pencil" size="14" /> {{ i18n.t('correction.button') }}
      </button>

      @if (open()) {
        <!-- A swipe inside the panel must never turn the page of the exam. -->
        <section class="panel" role="region" [attr.aria-label]="i18n.t('correction.title')" (touchstart)="$event.stopPropagation()">
          @if (!original()) {
            <p class="ui-muted">{{ i18n.t('correction.gone') }}</p>
          } @else {
            <label class="ui-field">
              <span>{{ i18n.t('correction.descriptionLabel') }}</span>
              <textarea class="ui-input" rows="3" [placeholder]="i18n.t('correction.descriptionPlaceholder')" [ngModel]="description()" (ngModelChange)="description.set($event)"></textarea>
            </label>

            <div class="row">
              <button type="button" class="ui-btn" [class.done]="copyState() === 'copied'" (click)="copy()">
                <app-icon [name]="copyState() === 'copied' ? 'check' : 'copy'" size="14" />
                {{ copyState() === 'copied' ? i18n.t('correction.copied') : i18n.t('correction.copy') }}
              </button>
              <span class="ui-sr-only" aria-live="polite">{{ copyState() === 'copied' ? i18n.t('correction.copied') : '' }}</span>
            </div>

            @if (fallbackText() !== null) {
              <label class="ui-field">
                <span class="warn">{{ i18n.t('correction.copyFailed') }}</span>
                <textarea #fallback class="ui-input mono" rows="6" readonly [attr.aria-label]="i18n.t('correction.fallbackLabel')" [value]="fallbackText()"></textarea>
              </label>
            }

            <label class="ui-field">
              <span>{{ i18n.t('correction.pasteLabel') }}</span>
              <textarea class="ui-input mono" rows="8" spellcheck="false" [placeholder]="i18n.t('correction.pastePlaceholder')" [ngModel]="pasted()" (ngModelChange)="onPasted($event)"></textarea>
            </label>

            <div class="row">
              <button type="button" class="ui-btn" [disabled]="saving()" (click)="validate()">{{ i18n.t('correction.validate') }}</button>
            </div>

            @if (errorMessage(); as message) {
              <p class="error" role="alert">{{ message }}</p>
            }

            @if (check(); as c) {
              @if (c.ok) {
                @if (c.changes.length === 0) {
                  <p class="ui-muted">{{ i18n.t('correction.noChanges') }}</p>
                } @else {
                  <div class="diff">
                    <span class="ui-label">{{ i18n.t('correction.changesTitle') }}</span>
                    @for (change of c.changes; track change.path) {
                      <div class="diff-row">
                        <code class="path">{{ change.path }}</code>
                        <div class="old"><span class="ui-faint">{{ i18n.t('correction.colOld') }}</span>{{ change.oldValue || i18n.t('correction.emptyValue') }}</div>
                        <div class="new"><span class="ui-faint">{{ i18n.t('correction.colNew') }}</span>{{ change.newValue || i18n.t('correction.emptyValue') }}</div>
                      </div>
                    }
                  </div>

                  <fieldset class="scoring">
                    <legend class="ui-label">{{ i18n.t('correction.scoreTitle') }}</legend>
                    @for (option of scoreOptions; track option.value) {
                      <label class="score-option">
                        <input type="radio" name="correction-score" [value]="option.value" [checked]="scoring() === option.value" (change)="scoring.set(option.value)" />
                        <span>{{ i18n.t(option.label) }}</span>
                      </label>
                    }
                  </fieldset>

                  <div class="row">
                    <button type="button" class="ui-btn ui-btn-primary" [disabled]="!scoring() || saving()" (click)="confirm()">
                      {{ saving() ? i18n.t('correction.saving') : i18n.t('correction.confirm') }}
                    </button>
                  </div>
                }
              }
            }

            @if (saveError(); as message) {
              <p class="error" role="alert">{{ message }}</p>
            }
            @if (savedNotice()) {
              <p class="saved" role="status">{{ i18n.t('correction.saved') }}</p>
            }
          }
        </section>
      }
    </div>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .correction { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-sm); margin-top: var(--space-sm); }
      .panel { align-self: stretch; display: flex; flex-direction: column; gap: var(--space-md); padding: var(--space-md); border: 1px solid var(--bg-border); border-radius: var(--radius-lg); background: var(--bg-surface); }
      .row { display: flex; align-items: center; gap: var(--space-sm); }
      .done { color: var(--color-green); }
      .mono { font-family: var(--font-mono); font-size: var(--font-size-sm); }
      .warn { color: var(--color-amber); }
      .error { margin: 0; color: var(--color-red); font-weight: 600; }
      .saved { margin: 0; color: var(--color-green); font-weight: 600; }
      .diff { display: flex; flex-direction: column; gap: var(--space-sm); }
      .diff-row { display: grid; gap: var(--space-xs); padding: var(--space-sm); border: 1px solid var(--bg-border); border-radius: var(--radius-md); background: var(--bg-input); min-width: 0; }
      .diff-row div { display: flex; flex-direction: column; white-space: pre-wrap; overflow-wrap: anywhere; }
      .path { font-family: var(--font-mono); font-size: var(--font-size-sm); font-weight: 700; color: var(--text-secondary); }
      .old { color: var(--color-red); }
      .new { color: var(--color-green); }
      .scoring { display: flex; flex-direction: column; gap: var(--space-sm); margin: 0; padding: 0; border: 0; min-width: 0; }
      .score-option { display: flex; align-items: flex-start; gap: var(--space-sm); cursor: pointer; color: var(--text-primary); }
      .score-option input { margin-top: 3px; accent-color: var(--color-purple); }
    `,
  ],
})
export class QuestionCorrectionComponent {
  protected readonly i18n = inject(I18nService);
  private readonly questions = inject(QuestionsService);
  private readonly quiz = inject(QuizService);

  /** The question as shown in the exam (possibly with shuffled alternatives); only its id is used to find the stored one. */
  readonly question = input.required<Question>();

  protected readonly scoreOptions: { value: ScoreOverride; label: string }[] = [
    { value: 'correct', label: 'correction.scoreCorrect' },
    { value: 'incorrect', label: 'correction.scoreIncorrect' },
    { value: 'unanswered', label: 'correction.scoreUnanswered' },
  ];

  protected readonly open = signal(false);
  protected readonly description = signal('');
  protected readonly pasted = signal('');
  protected readonly copyState = signal<'idle' | 'copied'>('idle');
  /** Set when the Clipboard API fails: the text is shown selected so it can be copied by hand. */
  protected readonly fallbackText = signal<string | null>(null);
  protected readonly check = signal<CorrectionCheck | null>(null);
  protected readonly scoring = signal<ScoreOverride | null>(null);
  protected readonly saving = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly savedNotice = signal(false);
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly fallbackRef = viewChild<ElementRef<HTMLTextAreaElement>>('fallback');

  /** A computed, so correcting the question (same id, new object) does not close the panel. */
  private readonly questionId = computed(() => this.question().id);

  /** The row as stored: what gets copied and what the pasted JSON is checked against. */
  protected readonly original = computed(() => this.questions.getById(this.questionId()));

  protected readonly errorMessage = computed(() => {
    const c = this.check();
    if (!c || c.ok) return null;
    const { code, field, detail } = c.error;
    return this.i18n.t(`correction.err.${code}`, { field, detail });
  });

  constructor() {
    // The panel belongs to one question: moving to another starts clean.
    effect(() => {
      this.questionId();
      untracked(() => this.reset(true));
    });
  }

  private reset(closePanel: boolean): void {
    if (closePanel) this.open.set(false);
    this.description.set('');
    this.pasted.set('');
    this.copyState.set('idle');
    this.fallbackText.set(null);
    this.check.set(null);
    this.scoring.set(null);
    this.saving.set(false);
    this.saveError.set(null);
    this.savedNotice.set(false);
  }

  protected onPasted(value: string): void {
    this.pasted.set(value);
    // The reviewed differences no longer describe what is in the box.
    this.check.set(null);
    this.scoring.set(null);
    this.saveError.set(null);
    this.savedNotice.set(false);
  }

  protected async copy(): Promise<void> {
    const original = this.original();
    if (!original) return;
    const text = buildCorrectionText(original, this.description());
    try {
      await navigator.clipboard.writeText(text);
      this.fallbackText.set(null);
      this.copyState.set('copied');
      if (this.copyTimer) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => this.copyState.set('idle'), 2000);
    } catch {
      // Clipboard API unavailable (insecure context or denied permission).
      this.copyState.set('idle');
      this.fallbackText.set(text);
      setTimeout(() => {
        const field = this.fallbackRef()?.nativeElement;
        field?.focus();
        field?.select();
      });
    }
  }

  protected validate(): void {
    const original = this.original();
    if (!original) return;
    this.saveError.set(null);
    this.savedNotice.set(false);
    this.scoring.set(null);
    this.check.set(validateCorrection(original, this.pasted()));
  }

  protected async confirm(): Promise<void> {
    const original = this.original();
    const c = this.check();
    const scoring = this.scoring();
    if (!original || !c?.ok || !scoring || this.saving()) return;
    this.saving.set(true);
    this.saveError.set(null);
    // The id is the open question's, never the pasted JSON's.
    const result = await this.questions.applyCorrection(original.id, { ...c.question, id: original.id });
    this.saving.set(false);
    if (!result.ok) {
      const isServer = result.error.startsWith('server:');
      const code = isServer ? 'server' : result.error;
      this.saveError.set(this.i18n.t(`correction.save.${code}`) + (isServer ? ` (${result.error.slice(7)})` : ''));
      return;
    }
    this.quiz.applyCorrection(result.question, scoring);
    this.reset(false);
    this.savedNotice.set(true);
  }
}
