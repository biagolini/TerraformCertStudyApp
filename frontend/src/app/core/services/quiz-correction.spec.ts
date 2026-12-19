import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Pack } from '../models/pack.model';
import { Question } from '../models/question.model';
import { DEFAULT_QUIZ_SETTINGS, QuizSettings } from '../models/quiz.model';
import { PacksService } from './packs.service';
import { QuestionsService } from './questions.service';
import { QuizAttemptsService } from './quiz-attempts.service';
import { QuizService } from './quiz.service';

const pack: Pack = { id: 'p', name: 'Sample Certification', description: '', version: '', domains: [], color: '', createdAt: 0, updatedAt: 0 };

function question(id: string, correct = 'B'): Question {
  return {
    id, packId: 'p', bankId: 'b', title: `Title ${id}`, domain: 'D1', stem: `Stem ${id}`,
    alternatives: ['A', 'B', 'C'].map((letter) => ({ letter, text: `alt ${letter}`, isCorrect: letter === correct, comment: '' })),
    metadata: { topics: [], relatedServices: [] }, createdAt: 1, updatedAt: 1,
  };
}

describe('QuizService.applyCorrection', () => {
  let quiz: QuizService;
  let saved: unknown[];

  function setup(mode: QuizSettings['mode']): void {
    const all = signal<Question[]>([question('q1'), question('q2'), question('q3')]);
    saved = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: PacksService, useValue: { activePack: () => pack, packs: () => [pack] } },
        { provide: QuestionsService, useValue: { allQuestions: all, getById: (id: string) => all().find((q) => q.id === id) } },
        { provide: QuizAttemptsService, useValue: { syncInProgress: async () => true, save: async (a: unknown) => (saved.push(a), true) } },
      ],
    });
    quiz = TestBed.inject(QuizService);
    quiz.start({ ...DEFAULT_QUIZ_SETTINGS, domains: [], mode, count: 3, shuffle: false, shuffleAlternatives: false });
  }

  const fixed = (id: string, letter: string): Question => ({ ...question(id), stem: 'Fixed stem', alternatives: question(id, letter).alternatives });

  beforeEach(() => TestBed.resetTestingModule());

  it('replaces only the corrected question in the running session', () => {
    setup('instant');
    quiz.applyCorrection(fixed('q2', 'C'), 'correct');
    expect(quiz.questions().map((q) => q.stem)).toEqual(['Stem q1', 'Fixed stem', 'Stem q3']);
  });

  it('counts as correct: one point, one answered, even if the pick was wrong', () => {
    setup('instant');
    quiz.toggleOption('A');
    quiz.checkAnswer();
    expect(quiz.score()).toMatchObject({ correct: 0, answered: 1 });
    quiz.applyCorrection(fixed('q1', 'B'), 'correct');
    expect(quiz.score()).toMatchObject({ correct: 1, answered: 1 });
    quiz.applyCorrection(fixed('q1', 'B'), 'correct');
    expect(quiz.score()).toMatchObject({ correct: 1, answered: 1 });
  });

  it('counts as incorrect: zero points, one answered, even if the pick was right', () => {
    setup('instant');
    quiz.toggleOption('B');
    quiz.checkAnswer();
    expect(quiz.score()).toMatchObject({ correct: 1, answered: 1 });
    quiz.applyCorrection(fixed('q1', 'C'), 'incorrect');
    expect(quiz.score()).toMatchObject({ correct: 0, answered: 1 });
  });

  it('counts as unanswered: no points and not in the answered total', () => {
    setup('instant');
    quiz.toggleOption('B');
    quiz.checkAnswer();
    quiz.applyCorrection(fixed('q1', 'C'), 'unanswered');
    expect(quiz.score()).toMatchObject({ correct: 0, answered: 0, total: 3 });
    expect(quiz.answeredFlags()[0]).toBe(false);
  });

  it('honors the choice when the exam is graded at the end (strict mode)', () => {
    setup('exam');
    quiz.toggleOption('A'); // wrong on q1
    quiz.applyCorrection(fixed('q1', 'B'), 'correct');
    quiz.next();
    quiz.toggleOption('B'); // right on q2
    quiz.applyCorrection(fixed('q2', 'C'), 'incorrect');
    quiz.next();
    quiz.toggleOption('B'); // right on q3
    quiz.applyCorrection(fixed('q3', 'C'), 'unanswered');
    quiz.finish();
    expect(quiz.lastAttempt()).toMatchObject({ totalScore: 1, maxScore: 3 });
    expect(quiz.lastAttempt()?.answers.map((a) => a.scoreOverride)).toEqual(['correct', 'incorrect', 'unanswered']);
    expect(quiz.lastAttempt()?.answers[2].selected).toEqual([]);
  });

  it('recomputes and saves a finished attempt once, without counting the question twice', () => {
    setup('exam');
    quiz.toggleOption('A');
    quiz.finish();
    expect(quiz.lastAttempt()?.totalScore).toBe(0);
    saved.length = 0;
    quiz.applyCorrection(fixed('q1', 'A'), 'correct');
    quiz.applyCorrection(fixed('q1', 'A'), 'correct');
    const attempt = quiz.lastAttempt();
    expect(attempt?.totalScore).toBe(1);
    expect(attempt?.scorePercent).toBeCloseTo(33.33);
    expect(attempt?.answers[0]).toMatchObject({ stemSnapshot: 'Fixed stem', correctLetters: ['A'], scoreOverride: 'correct' });
    expect(saved).toHaveLength(2);
  });
});
