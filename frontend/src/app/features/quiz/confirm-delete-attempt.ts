import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { I18nService } from '../../core/i18n/i18n.service';
import { QuizAttempt } from '../../core/models/quiz-attempt.model';
import { QuizAttemptsService } from '../../core/services/quiz-attempts.service';
import { ConfirmMathDialogComponent } from '../../shared/components/confirm-math-dialog.component';

export type DeleteAttemptOutcome = 'deleted' | 'cancelled' | 'failed';

/**
 * Deletes one mock exam from the history after the same small-sum
 * confirmation that discarding a paused session uses: there is no undo short
 * of restoring a backup, and the attempt also feeds Performance and Export.
 * The questions themselves are untouched. Shared by Quiz history and the
 * Performance table so both ask the same question.
 */
export async function confirmDeleteAttempt(
  deps: { dialog: MatDialog; i18n: I18nService; attempts: QuizAttemptsService },
  attempt: QuizAttempt,
  label: string,
): Promise<DeleteAttemptOutcome> {
  const { dialog, i18n, attempts } = deps;
  const ref = dialog.open(ConfirmMathDialogComponent, {
    width: '420px',
    data: {
      title: i18n.t('quizHistory.deleteTitle'),
      message: i18n.t('quizHistory.deleteBody', {
        name: label,
        date: new Date(attempt.finishedAt ?? attempt.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
        score: Number.isInteger(attempt.scorePercent) ? String(attempt.scorePercent) : attempt.scorePercent.toFixed(2),
      }),
      confirmLabel: i18n.t('quizHistory.delete'),
    },
  });
  if ((await firstValueFrom(ref.afterClosed())) !== 'confirm') return 'cancelled';
  return (await attempts.discard(attempt)) ? 'deleted' : 'failed';
}
