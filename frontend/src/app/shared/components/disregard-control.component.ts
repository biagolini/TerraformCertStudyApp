import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { IconComponent } from './icon.component';
import { I18nService } from '../../core/i18n/i18n.service';
import { DISREGARD_REASONS, DisregardReason } from '../../core/models/question.model';

/**
 * "Disregard this question": marks a question as not counting, for example
 * because it covers an outdated service or a topic the real exam does not
 * have. A ghost button opens an inline choice of reason (the same pattern
 * as "Suggest correction" below the question); a disregarded question shows
 * its reason and a way back. The parent decides what the change does
 * (mock-exam score, the stored question).
 */
@Component({
  selector: 'app-disregard-control',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="disregard">
      @if (reason(); as r) {
        <span class="ui-chip">{{ i18n.t('disregard.chip', { reason: i18n.t('disregard.reason_' + r) }) }}</span>
        <button type="button" class="ui-btn ui-btn-ghost ui-btn-sm" (click)="changed.emit(null)">
          <app-icon name="rotate-ccw" size="14" /> {{ i18n.t('disregard.undo') }}
        </button>
      } @else {
        <button type="button" class="ui-btn ui-btn-ghost ui-btn-sm" [attr.aria-expanded]="open()" (click)="open.set(!open())">
          <app-icon name="minus" size="14" /> {{ i18n.t('disregard.button') }}
        </button>
        @if (open()) {
          <!-- A swipe inside the panel must never turn the page of the exam. -->
          <section class="panel" role="region" [attr.aria-label]="i18n.t('disregard.button')" (touchstart)="$event.stopPropagation()">
            <p class="ui-muted">{{ i18n.t('disregard.explain') }}</p>
            <div class="ui-segmented" role="radiogroup" [attr.aria-label]="i18n.t('disregard.reasonLabel')">
              @for (r of reasons; track r) {
                <button type="button" role="radio" [attr.aria-checked]="picked() === r" [class.on]="picked() === r" (click)="picked.set(r)">{{ i18n.t('disregard.reason_' + r) }}</button>
              }
            </div>
            <div class="row">
              <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="confirm()">{{ i18n.t('disregard.confirm') }}</button>
              <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost" (click)="open.set(false)">{{ i18n.t('common.cancel') }}</button>
            </div>
          </section>
        }
      }
    </div>
  `,
  styles: [
    `
      .disregard {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-xs) var(--space-sm);
      }
      .panel {
        flex-basis: 100%;
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        padding: var(--space-md);
        border: 1px solid var(--bg-border);
        border-radius: var(--radius-md);
        background: var(--bg-elevated);
      }
      .panel p {
        margin: 0;
        font-size: var(--font-size-sm);
      }
      .row {
        display: flex;
        gap: var(--space-sm);
      }
    `,
  ],
})
export class DisregardControlComponent {
  protected readonly i18n = inject(I18nService);
  protected readonly reasons = DISREGARD_REASONS;

  /** Current reason; null or undefined = the question counts. */
  readonly reason = input<DisregardReason | null | undefined>(null);
  readonly changed = output<DisregardReason | null>();

  protected readonly open = signal(false);
  protected readonly picked = signal<DisregardReason>('outdated');

  protected confirm(): void {
    this.changed.emit(this.picked());
    this.open.set(false);
  }
}
