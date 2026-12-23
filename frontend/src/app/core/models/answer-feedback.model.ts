/**
 * The student's own assessment of one answer in a mock exam. It exists to
 * make the Export (and the AI podcast built from it) spend time only on what
 * the student does not know yet: a question answered right by a guess is
 * worth reviewing, a trap already understood is not.
 *
 * Kept on the attempt's answer, not on the question: the same question can be
 * taken again and felt differently.
 */

/** Asked before the result is known, so hindsight does not rewrite it. */
export type AnswerConfidence = 'sure' | 'doubt' | 'guess';
export const ANSWER_CONFIDENCES: readonly AnswerConfidence[] = ['sure', 'doubt', 'guess'];

/** Why the answer went the way it did; asked once the result is shown. Each
 * one calls for different podcast content (from scratch, a comparison, a
 * quick mention, nothing). */
export type AnswerCause = 'unknownConcept' | 'couldNotApply' | 'confusedConcepts' | 'detailSlip' | 'trickUnderstood' | 'rushed';
export const ANSWER_CAUSES: readonly AnswerCause[] = ['unknownConcept', 'couldNotApply', 'confusedConcepts', 'detailSlip', 'trickUnderstood', 'rushed'];

/** Overrides the Export filters for this question. Absent = follow them. */
export type ExportDecision = 'include' | 'exclude';

export interface AnswerFeedback {
  confidence?: AnswerConfidence;
  /** With confidence `doubt`: the other alternatives the student hesitated
   * with, in the letters shown during the attempt (the same as `selected`). */
  doubtLetters?: string[];
  causes?: AnswerCause[];
  exportDecision?: ExportDecision;
}

/** True when nothing was marked, so an empty object is never stored. */
export function isEmptyFeedback(f: AnswerFeedback | undefined | null): boolean {
  return !f || (!f.confidence && !f.doubtLetters?.length && !f.causes?.length && !f.exportDecision);
}

/** Drops empty parts (and doubt letters without the `doubt` confidence); undefined when nothing is left. */
export function normalizeFeedback(f: AnswerFeedback): AnswerFeedback | undefined {
  const out: AnswerFeedback = {};
  if (f.confidence) out.confidence = f.confidence;
  if (f.confidence === 'doubt' && f.doubtLetters?.length) out.doubtLetters = [...new Set(f.doubtLetters)].sort();
  if (f.causes?.length) out.causes = ANSWER_CAUSES.filter((c) => f.causes!.includes(c));
  if (f.exportDecision) out.exportDecision = f.exportDecision;
  return isEmptyFeedback(out) ? undefined : out;
}

/** Every tag an Export filter can include or exclude by. */
export type FeedbackTag = AnswerConfidence | AnswerCause;
export const FEEDBACK_TAGS: readonly FeedbackTag[] = [...ANSWER_CONFIDENCES, ...ANSWER_CAUSES];

export function feedbackTags(f: AnswerFeedback | undefined): FeedbackTag[] {
  if (!f) return [];
  return [...(f.confidence ? [f.confidence] : []), ...(f.causes ?? [])];
}
