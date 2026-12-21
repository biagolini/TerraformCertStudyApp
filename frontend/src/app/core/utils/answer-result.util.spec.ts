import { describe, expect, it } from 'vitest';
import { describeAnswerResult } from './answer-result.util';

const at = (selected: string[], score: number, when = 1) => ({ at: when, selected, score });

describe('describeAnswerResult', () => {
  it('single choice: right, wrong and blank', () => {
    expect(describeAnswerResult(['A'], [at(['A'], 1)])).toBe('The correct answer is A. The student chose A and got it right.');
    expect(describeAnswerResult(['A'], [at(['B'], 0)])).toBe('The correct answer is A. The student got this question wrong, because they chose B.');
    expect(describeAnswerResult(['A'], [at([], 0)])).toBe('The correct answer is A. The student left this question unanswered.');
  });

  it('multiple choice: right and total miss', () => {
    expect(describeAnswerResult(['C', 'A'], [at(['A', 'C'], 1)])).toBe('The correct answers are A and C. The student chose A and C and got it right.');
    expect(describeAnswerResult(['A', 'C'], [at(['B', 'D'], 0)])).toBe(
      'The correct answers are A and C. The student got this question wrong, because they chose B and D.',
    );
  });

  it('multiple choice: partial credit says what was right, wrong and missed', () => {
    expect(describeAnswerResult(['A', 'C', 'E'], [at(['A', 'B'], 1 / 3)])).toBe(
      'The correct answers are A, C and E. The student got this question partially right (33%): they chose A and B. A was correct, B was wrong, and C and E were missed.',
    );
    expect(describeAnswerResult(['A', 'C', 'E'], [at(['A', 'C'], 2 / 3)])).toBe(
      'The correct answers are A, C and E. The student got this question partially right (67%): they chose A and C. A and C were correct and E was missed.',
    );
  });

  it('several attempts: oldest first, no dates', () => {
    expect(describeAnswerResult(['A'], [at(['A'], 1, 20), at(['B'], 0, 10)])).toBe(
      'The correct answer is A. In attempt 1, the student got this question wrong, because they chose B. In attempt 2, the student chose A and got it right.',
    );
  });
});
