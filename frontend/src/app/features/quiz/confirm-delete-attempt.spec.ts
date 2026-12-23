import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { I18nService } from '../../core/i18n/i18n.service';
import { QuizAttempt } from '../../core/models/quiz-attempt.model';
import { QuizAttemptsService } from '../../core/services/quiz-attempts.service';
import { confirmDeleteAttempt } from './confirm-delete-attempt';

const attempt = { id: 'a1', startedAt: 1, finishedAt: 2, scorePercent: 72.5 } as QuizAttempt;
const i18n = { t: (k: string) => k } as unknown as I18nService;

function deps(answer: string | undefined, serverOk = true) {
  const discard = vi.fn(async () => serverOk);
  const dialog = { open: vi.fn(() => ({ afterClosed: () => of(answer) })) } as unknown as MatDialog;
  return { deps: { dialog, i18n, attempts: { discard } as unknown as QuizAttemptsService }, discard };
}

describe('confirmDeleteAttempt', () => {
  it('deletes only after the confirmation', async () => {
    const cancelled = deps(undefined);
    expect(await confirmDeleteAttempt(cancelled.deps, attempt, 'Instructor A')).toBe('cancelled');
    expect(cancelled.discard).not.toHaveBeenCalled();

    const confirmed = deps('confirm');
    expect(await confirmDeleteAttempt(confirmed.deps, attempt, 'Instructor A')).toBe('deleted');
    expect(confirmed.discard).toHaveBeenCalledWith(attempt);
  });

  it('reports a failed request', async () => {
    expect(await confirmDeleteAttempt(deps('confirm', false).deps, attempt, 'Instructor A')).toBe('failed');
  });
});
