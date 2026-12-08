import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialogModule, MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { I18nService } from '../../core/i18n/i18n.service';

export interface ConfirmMathData {
  title: string;
  /** What is about to be lost, in the user's own terms (name, progress). */
  message: string;
  /** Label of the destructive button. */
  confirmLabel: string;
}

export interface SumChallenge {
  a: number;
  b: number;
}

/** Two operands in 0..20. `rand` is injectable so a test can pin the numbers. */
export function makeSumChallenge(rand: () => number = Math.random): SumChallenge {
  return { a: Math.floor(rand() * 21), b: Math.floor(rand() * 21) };
}

/**
 * Confirmation for a destructive action that cannot be undone and is easy to
 * trigger by accident (a button sitting next to the primary one). A plain
 * "OK" gets clicked on reflex, so the user has to type the sum of two random
 * numbers first: it forces one deliberate look at the dialog. It is friction
 * against a misclick, not a security control.
 */
@Component({
  selector: 'app-confirm-math-dialog',
  standalone: true,
  imports: [MatDialogModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title>{{ data.title }}</h2>
    <mat-dialog-content>
      <p>{{ data.message }}</p>
      <p class="warn">{{ i18n.t('confirmDelete.cannotUndo') }}</p>
      <label class="ui-label" for="math-answer">
        {{ i18n.t('confirmMath.challenge', { a: challenge.a, b: challenge.b }) }}
      </label>
      <input
        id="math-answer"
        class="ui-input"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        [value]="answer()"
        (input)="onInput($event)"
        (keydown.enter)="confirm()"
      />
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button type="button" class="ui-btn" mat-dialog-close>{{ i18n.t('common.cancel') }}</button>
      <button type="button" class="ui-btn ui-btn-danger" [disabled]="!correct()" (click)="confirm()">
        {{ data.confirmLabel }}
      </button>
    </mat-dialog-actions>
  `,
  styles: [`
    :host {
      display: block;
      background: var(--bg-surface);
      color: var(--text-primary);
      border-radius: var(--radius-lg);
    }
    h2[mat-dialog-title] { color: var(--text-primary); }
    mat-dialog-content { color: var(--text-secondary); }
    .warn { color: var(--color-red); font-size: var(--font-size-sm); margin-top: var(--space-xs); }
    .ui-label { display: block; margin: var(--space-md) 0 var(--space-xs); }
    mat-dialog-actions { gap: var(--space-sm); padding: var(--space-sm) var(--space-lg) var(--space-md); }
  `],
})
export class ConfirmMathDialogComponent {
  readonly data = inject<ConfirmMathData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject(MatDialogRef<ConfirmMathDialogComponent>);
  protected readonly i18n = inject(I18nService);

  readonly challenge = makeSumChallenge();
  protected readonly answer = signal('');
  protected readonly correct = computed(() => {
    const text = this.answer().trim();
    // Number('') is 0, which would pass a 0 + 0 challenge with an empty field.
    return text !== '' && Number(text) === this.challenge.a + this.challenge.b;
  });

  protected onInput(event: Event): void {
    this.answer.set((event.target as HTMLInputElement).value);
  }

  protected confirm(): void {
    if (!this.correct()) return;
    this.dialogRef.close('confirm');
  }
}
