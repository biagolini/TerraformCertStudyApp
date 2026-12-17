import { collectAttemptQuestions, inRange, matchesAttemptFilter } from './export-plan.util';
import { QuizAttempt, QuizAttemptAnswer } from '../models/quiz-attempt.model';

// Scenario behind these tests: one mock exam of 60 questions exported twice
// with "wrong only" and a question range (1-30, then 30-55). They check that
// the range filter itself can never be the source of a repeated question.

function answer(questionId: string, score: number, selected: string[] = score > 0 ? ['A'] : ['B']): QuizAttemptAnswer {
  return {
    questionId,
    title: questionId,
    domain: 'D1',
    selected,
    correctLetters: ['A'],
    score,
    checked: true,
    stemSnapshot: '',
    alternativesSnapshot: [],
    highlights: {},
    strikethroughs: {},
    note: '',
    timeSpentSeconds: 0,
    markedForReview: false,
  };
}

function attempt(id: string, finishedAt: number, answers: QuizAttemptAnswer[], status: QuizAttempt['status'] = 'FINISHED'): QuizAttempt {
  return {
    id,
    status,
    packId: 'p',
    examSlug: 'p',
    examName: 'Exam',
    scope: 'pack',
    mode: 'exam',
    partialCredit: true,
    settings: {} as QuizAttempt['settings'],
    answers,
    currentIndex: 0,
    totalScore: 0,
    maxScore: answers.length,
    scorePercent: 0,
    startedAt: finishedAt - 1,
    finishedAt,
  };
}

/** 60 questions q1..q60; every third one is wrong. */
function exam(): QuizAttempt {
  return attempt('dojo', 100, Array.from({ length: 60 }, (_, i) => answer(`q${i + 1}`, (i + 1) % 3 === 0 ? 0 : 1)));
}

const wrongIds = (a: QuizAttempt, range: { from?: number | null; to?: number | null }) =>
  collectAttemptQuestions([a], { ranges: { [a.id]: range } })
    .filter((e) => matchesAttemptFilter(e, 'wrong'))
    .map((e) => e.questionId);

describe('export question range', () => {
  it('treats both bounds as inclusive, 1-based positions', () => {
    expect(inRange(1, { from: 1, to: 30 })).toBe(true);
    expect(inRange(30, { from: 1, to: 30 })).toBe(true);
    expect(inRange(31, { from: 1, to: 30 })).toBe(false);
    expect(inRange(29, { from: 30, to: 55 })).toBe(false);
    expect(inRange(30, { from: 30, to: 55 })).toBe(true);
    expect(inRange(55, { from: 30, to: 55 })).toBe(true);
    expect(inRange(56, { from: 30, to: 55 })).toBe(false);
  });

  it('1-30 then 30-55 on one attempt overlap only on question 30', () => {
    const a = exam();
    const first = wrongIds(a, { from: 1, to: 30 });
    const second = wrongIds(a, { from: 30, to: 55 });
    expect(first.filter((id) => second.includes(id))).toEqual(['q30']); // q30 is wrong (30 % 3 === 0)
    expect(first.length + second.length - 1).toBe(Math.floor(55 / 3));
  });

  it('1-30 then 31-55 never overlap and together equal 1-55', () => {
    const a = exam();
    const first = wrongIds(a, { from: 1, to: 30 });
    const second = wrongIds(a, { from: 31, to: 55 });
    expect(first.filter((id) => second.includes(id))).toEqual([]);
    expect([...first, ...second]).toEqual(wrongIds(a, { from: 1, to: 55 }));
  });

  it('a range never repeats a question within one export', () => {
    const ids = collectAttemptQuestions([exam()], { ranges: { dojo: { from: 1, to: 55 } } }).map((e) => e.questionId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(55);
  });

  it('applies the range to the stored position, not to the filtered list', () => {
    // Position 30 is the 10th wrong question; "from 30" must not mean "from the 30th wrong one".
    const ids = wrongIds(exam(), { from: 30, to: 33 });
    expect(ids).toEqual(['q30', 'q33']);
  });

  it('an in-progress attempt selects the same positions as when it finishes', () => {
    const answers = Array.from({ length: 60 }, (_, i) => answer(`q${i + 1}`, 1));
    const live = attempt('dojo', 100, answers, 'IN_PROGRESS');
    const done = attempt('dojo', 100, answers, 'FINISHED');
    const range = { dojo: { from: 30, to: 55 } };
    expect(collectAttemptQuestions([live], { ranges: range }).map((e) => e.questionId)).toEqual(
      collectAttemptQuestions([done], { ranges: range }).map((e) => e.questionId),
    );
  });

  it('exports unanswered questions as wrong unless told to skip them (in-range only)', () => {
    // First export done while the attempt was still half answered: 21-30 blank.
    const answers = Array.from({ length: 60 }, (_, i) => (i + 1 > 20 && i + 1 <= 30 ? answer(`q${i + 1}`, 0, []) : answer(`q${i + 1}`, 1)));
    const a = attempt('dojo', 100, answers, 'IN_PROGRESS');
    const withBlanks = collectAttemptQuestions([a], { ranges: { dojo: { from: 1, to: 30 } } }).filter((e) => e.wrong);
    expect(withBlanks.map((e) => e.questionId)).toEqual(Array.from({ length: 10 }, (_, i) => `q${21 + i}`));
    const skipped = collectAttemptQuestions([a], { ranges: { dojo: { from: 1, to: 30 } }, skipUnanswered: true }).filter((e) => e.wrong);
    expect(skipped).toEqual([]);
  });

  it('the same question at different positions of two attempts is exported once, wherever it falls in the ranges', () => {
    const a1 = attempt('a1', 10, [answer('x', 0), answer('y', 0)]);
    const a2 = attempt('a2', 20, [answer('y', 0), answer('x', 0)]);
    const ids = collectAttemptQuestions([a1, a2], { ranges: { a1: { from: 1, to: 1 }, a2: { from: 2, to: 2 } } }).map((e) => e.questionId);
    expect(ids).toEqual(['x']);
  });

  it('two attempts of one exam can legitimately yield different questions for the same range', () => {
    // Documents expected behaviour: a range is positional per attempt, so a shuffled
    // re-take puts other questions at positions 1-30.
    const a1 = attempt('a1', 10, [answer('x', 0), answer('y', 0)]);
    const a2 = attempt('a2', 20, [answer('y', 0), answer('x', 0)]);
    expect(collectAttemptQuestions([a1], { ranges: { a1: { to: 1 } } }).map((e) => e.questionId)).toEqual(['x']);
    expect(collectAttemptQuestions([a2], { ranges: { a2: { to: 1 } } }).map((e) => e.questionId)).toEqual(['y']);
  });
});
