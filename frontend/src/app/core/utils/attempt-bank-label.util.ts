import { QuestionBank, bankLabel } from '../models/bank.model';
import { QuizAttempt } from '../models/quiz-attempt.model';

export interface AttemptBankLabels {
  /** No bank filter, so the attempt spans every bank of the certification. */
  allBanks: string;
  /** A bank exists but has neither author nor version. */
  untitled: string;
  /** The attempt references a bank that no longer exists. */
  deleted: string;
}

/**
 * The practice exam an attempt was drawn from, as "Author · Version".
 *
 * Attempts store only bank ids (`bankIds`, with `settings.bankIds` as the
 * legacy fallback), so every screen resolves them the same way: empty means
 * every bank, and a missing bank keeps the attempt identifiable instead of
 * silently dropping it. That is why the helper takes a lookup rather than a
 * bank list — callers already have their BanksService.
 */
export function attemptBankLabel(
  attempt: Pick<QuizAttempt, 'bankIds' | 'settings'>,
  findBank: (id: string) => Pick<QuestionBank, 'author' | 'version'> | undefined,
  labels: AttemptBankLabels,
): string {
  const ids = attempt.bankIds?.length ? attempt.bankIds : (attempt.settings?.bankIds ?? []);
  if (ids.length === 0) return labels.allBanks;
  return ids
    .map((id) => {
      const bank = findBank(id);
      return bank ? bankLabel(bank, labels.untitled) : labels.deleted;
    })
    .join(', ');
}
