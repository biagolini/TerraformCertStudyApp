import { AnswerCause, AnswerFeedback } from '../models/answer-feedback.model';

/** One graded answer the student gave to a question in a mock exam. */
export interface AnswerResultInput {
  at: number;
  selected: readonly string[];
  /** 0 to 1; anything between is partial credit. */
  score: number;
}

/** "A", "A and B", "A, B and C". */
function list(letters: readonly string[]): string {
  if (letters.length <= 1) return letters.join('');
  return `${letters.slice(0, -1).join(', ')} and ${letters[letters.length - 1]}`;
}

/** The verdict as a clause starting at "the student", so it reads on its own or after "In attempt 2,". */
function clause(correct: readonly string[], answer: AnswerResultInput): string {
  const chosen = [...answer.selected].sort();
  if (chosen.length === 0) return 'the student left this question unanswered';
  if (answer.score >= 1) return `the student chose ${list(chosen)} and got it right`;
  if (answer.score <= 0) return `the student got this question wrong, because they chose ${list(chosen)}`;

  // Partial credit: say which picks held up and which correct ones were left out, so the reader sees why it was not full marks.
  const right = chosen.filter((l) => correct.includes(l));
  const wrong = chosen.filter((l) => !correct.includes(l));
  const missed = correct.filter((l) => !chosen.includes(l));
  const detail: string[] = [];
  if (right.length) detail.push(`${list(right)} ${right.length > 1 ? 'were' : 'was'} correct`);
  if (wrong.length) detail.push(`${list(wrong)} ${wrong.length > 1 ? 'were' : 'was'} wrong`);
  if (missed.length) detail.push(`${list(missed)} ${missed.length > 1 ? 'were' : 'was'} missed`);
  const joined = detail.length > 2 ? `${detail.slice(0, -1).join(', ')}, and ${detail[detail.length - 1]}` : detail.join(' and ');
  return `the student got this question partially right (${Math.round(answer.score * 100)}%): they chose ${list(chosen)}. ${joined[0].toUpperCase()}${joined.slice(1)}`;
}

/**
 * The "Student performance" paragraph of an exported question: the right answer, then how the
 * student fared in each mock exam the question appeared in (oldest first, no dates or exam names).
 */
export function describeAnswerResult(correct: readonly string[], answers: readonly AnswerResultInput[]): string {
  const sorted = [...correct].sort();
  const key = sorted.length === 0 ? '' : sorted.length === 1 ? `The correct answer is ${sorted[0]}.` : `The correct answers are ${list(sorted)}.`;
  const ordered = [...answers].sort((a, b) => a.at - b.at);
  const verdicts = ordered.map((a, i) => {
    const text = clause(sorted, a);
    const sentence = ordered.length > 1 ? `In attempt ${i + 1}, ${text}` : `${text[0].toUpperCase()}${text.slice(1)}`;
    return sentence.endsWith('.') ? sentence : `${sentence}.`;
  });
  return [key, ...verdicts].filter(Boolean).join(' ');
}

/** Self-assessment of one answer, in bank letters (see AnswerFeedback). */
export interface SelfAssessmentInput {
  at: number;
  feedback?: AnswerFeedback;
  note?: string;
}

/** Each cause as a predicate after "they", so several join into one sentence. */
const CAUSE_TEXT: Record<AnswerCause, string> = {
  unknownConcept: 'do not know the concept behind the question',
  couldNotApply: 'know the concept but could not apply it to the scenario',
  confusedConcepts: 'confused two similar concepts',
  detailSlip: 'knew the subject but slipped on a detail (a limit, a number or an exact name)',
  trickUnderstood: 'fell for a trick or misread the question, and understand it now',
  rushed: 'ran out of time or rushed',
};

function feedbackSentences(f: AnswerFeedback): string[] {
  const out: string[] = [];
  if (f.confidence === 'sure') out.push('they were sure of their answer');
  if (f.confidence === 'guess') out.push('they guessed');
  if (f.confidence === 'doubt') {
    const others = [...(f.doubtLetters ?? [])].sort();
    out.push(others.length ? `they were torn between their answer and ${list(others)}` : 'they were unsure of their answer');
  }
  if (f.causes?.length) out.push(`they ${list(f.causes.map((c) => CAUSE_TEXT[c]))}`);
  return out;
}

/**
 * The "Student self-assessment" paragraph: what the student said about each
 * answer, numbered like the performance paragraph ("In attempt 2, ...") when
 * the question appeared in more than one mock exam. Written for the AI that
 * turns the export into a podcast, so it can aim at the exact confusion.
 * Empty when no answer has a self-assessment.
 */
export function describeSelfAssessment(answers: readonly SelfAssessmentInput[]): string {
  const ordered = [...answers].sort((a, b) => a.at - b.at);
  const lines: string[] = [];
  ordered.forEach((a, i) => {
    const parts = a.feedback ? feedbackSentences(a.feedback) : [];
    if (parts.length === 0) return;
    const said = `the student said ${list(parts)}`;
    const sentence = ordered.length > 1 ? `In attempt ${i + 1}, ${said}` : `${said[0].toUpperCase()}${said.slice(1)}`;
    lines.push(`${sentence}.`);
  });
  return lines.join(' ');
}

/** The student's own notes, verbatim; prefixed with the attempt when the
 * question appeared in more than one mock exam. Empty when there is none. */
export function describeNotes(answers: readonly SelfAssessmentInput[]): string {
  const ordered = [...answers].sort((a, b) => a.at - b.at);
  return ordered
    .map((a, i) => {
      const note = a.note?.trim();
      if (!note) return '';
      return ordered.length > 1 ? `In attempt ${i + 1}:\n\n${note}` : note;
    })
    .filter(Boolean)
    .join('\n\n');
}
