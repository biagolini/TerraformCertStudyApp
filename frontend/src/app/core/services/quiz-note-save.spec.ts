import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Pack } from '../models/pack.model';
import { Question } from '../models/question.model';
import { DEFAULT_QUIZ_SETTINGS } from '../models/quiz.model';
import { PacksService } from './packs.service';
import { QuestionsService } from './questions.service';
import { QuizAttemptsService } from './quiz-attempts.service';
import { QuizService } from './quiz.service';

const pack: Pack = { id: 'p', name: 'Sample Certification', description: '', version: '', domains: [], color: '', createdAt: 0, updatedAt: 0 };
const q1: Question = {
  id: 'q1', packId: 'p', bankId: 'b', title: 'T', domain: 'D1', stem: 'Stem',
  alternatives: ['A', 'B'].map((letter) => ({ letter, text: letter, isCorrect: letter === 'B', comment: '' })),
  metadata: { topics: [], relatedServices: [] }, createdAt: 1, updatedAt: 1,
};

describe('QuizService note save', () => {
  let quiz: QuizService;
  let serverOk: boolean;
  let release: (() => void) | null;

  beforeEach(() => {
    TestBed.resetTestingModule();
    serverOk = true;
    release = null;
    const all = signal([q1]);
    TestBed.configureTestingModule({
      providers: [
        { provide: PacksService, useValue: { activePack: () => pack, packs: () => [pack] } },
        { provide: QuestionsService, useValue: { allQuestions: all, getById: () => q1 } },
        {
          provide: QuizAttemptsService,
          useValue: { syncInProgress: () => new Promise<boolean>((resolve) => (release = () => resolve(serverOk))), save: async () => true },
        },
      ],
    });
    quiz = TestBed.inject(QuizService);
    quiz.start({ ...DEFAULT_QUIZ_SETTINGS, domains: [], count: 1, shuffle: false, shuffleAlternatives: false });
  });

  it('is unsaved after typing, saving while the request is out, saved once confirmed', async () => {
    expect(quiz.currentNoteUnsaved()).toBe(false);
    quiz.setNote('remember the limit');
    expect(quiz.currentNoteUnsaved()).toBe(true);
    const done = quiz.saveNow();
    expect(quiz.noteSaving()).toBe(true);
    release!();
    expect(await done).toBe(true);
    expect(quiz.noteSaving()).toBe(false);
    expect(quiz.currentNoteUnsaved()).toBe(false);
  });

  it('stays unsaved when the server fails, so it can be retried', async () => {
    quiz.setNote('remember the limit');
    serverOk = false;
    const done = quiz.saveNow();
    release!();
    expect(await done).toBe(false);
    expect(quiz.currentNoteUnsaved()).toBe(true);
  });

  it('keeps an edit typed during the request unsaved', async () => {
    quiz.setNote('first');
    const done = quiz.saveNow();
    quiz.setNote('first and more');
    release!();
    await done;
    expect(quiz.currentNoteUnsaved()).toBe(true);
  });
});
