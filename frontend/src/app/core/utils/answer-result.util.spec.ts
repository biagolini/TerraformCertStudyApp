import { describe, expect, it } from 'vitest';
import { describeAnswerResult, describeNotes, describeSelfAssessment } from './answer-result.util';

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

describe('describeSelfAssessment and describeNotes', () => {
  it('turns the self-assessment into sentences for the podcast AI', () => {
    expect(describeSelfAssessment([{ at: 1, feedback: { confidence: 'doubt', doubtLetters: ['D', 'C'] } }])).toBe(
      'The student said they were torn between their answer and C and D.',
    );
    expect(describeSelfAssessment([{ at: 1, feedback: { confidence: 'guess', causes: ['unknownConcept'] } }])).toBe(
      'The student said they guessed and they do not know the concept behind the question.',
    );
    expect(describeSelfAssessment([{ at: 1 }])).toBe('');
  });

  it('numbers attempts when the question appeared in several', () => {
    expect(describeSelfAssessment([{ at: 20, feedback: { confidence: 'sure' } }, { at: 10 }])).toBe(
      'In attempt 2, the student said they were sure of their answer.',
    );
    expect(describeNotes([{ at: 20, note: 'Second' }, { at: 10, note: 'First' }])).toBe('In attempt 1:\n\nFirst\n\nIn attempt 2:\n\nSecond');
    expect(describeNotes([{ at: 1, note: '  only  ' }])).toBe('only');
  });
});
