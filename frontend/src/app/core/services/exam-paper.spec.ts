import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service';
import { SourcePdfService, pdfPageUrl } from './source-pdf.service';
import { PacksService } from './packs.service';
import { QuestionsService } from './questions.service';
import { QuizAttemptsService } from './quiz-attempts.service';
import { QuizService } from './quiz.service';
import { Pack } from '../models/pack.model';
import { Question } from '../models/question.model';
import { ImportDraftQuestion } from '../models/import-draft.model';
import { draftWarnings, isPromotableDraft } from '../utils/draft-checks.util';

describe('pdfPageUrl', () => {
  it('adds the page open parameter only for a real page', () => {
    expect(pdfPageUrl('blob:x', 7)).toBe('blob:x#page=7');
    expect(pdfPageUrl('blob:x', 0)).toBe('blob:x');
    expect(pdfPageUrl('blob:x', null)).toBe('blob:x');
  });
});

describe('SourcePdfService', () => {
  let service: SourcePdfService;
  let fetchMock: ReturnType<typeof vi.fn>;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    TestBed.resetTestingModule();
    fetchMock = vi.fn(async (url: string) =>
      url.includes('/data/assets/presign')
        ? new Response(JSON.stringify({ url: `https://s3.example.com/object-${fetchMock.mock.calls.length}` }))
        : new Response(new Uint8Array([37, 80, 68, 70])),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    globalThis.URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
    TestBed.configureTestingModule({ providers: [SourcePdfService, { provide: AuthService, useValue: { getValidToken: async () => 't' } }] });
    service = TestBed.inject(SourcePdfService);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('downloads each file once per session, however many questions share it', async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    service.prefetch(['source/j/paper.pdf', 'source/j/paper.pdf', 'source/j/key-1.pdf']);
    await service.open('source/j/paper.pdf', 3);
    await service.open('source/j/paper.pdf', 9);
    const presigns = fetchMock.mock.calls.filter(([u]) => String(u).includes('presign'));
    expect(presigns.length).toBe(2);
    expect(tab.location.href).toMatch(/^blob:.*#page=9$/);
  });

  it('does not cache a failed download, so the next click retries', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 500 }));
    vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, close: vi.fn() } as unknown as Window);
    await expect(service.open('source/j/paper.pdf', 1)).rejects.toThrow();
    await service.open('source/j/paper.pdf', 1);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('presign')).length).toBe(2);
  });
});

describe('exam-paper drafts', () => {
  const base: ImportDraftQuestion = {
    jobId: 'j', index: 0, packId: 'p', extractStatus: 'SUCCEEDED', title: 't', domain: null, stem: 'Stem',
    alternatives: [{ letter: 'A', text: 'a', isCorrect: false }, { letter: 'B', text: 'b', isCorrect: false }],
    error: null, preview: null, promoted: false, reExtractCount: 0, lastHint: null, createdAt: 0, updatedAt: 0,
  };

  it('turns every paper flag into its own warning', () => {
    const warnings = draftWarnings({ ...base, flags: ['broken-layout', 'answer-missing'] });
    expect(warnings).toEqual([{ kind: 'paper', code: 'broken-layout' }, { kind: 'paper', code: 'answer-missing' }]);
    expect(draftWarnings(base)).toEqual([]);
  });

  it('waits for an answer before promotion, except for an annulled question', () => {
    expect(isPromotableDraft(base)).toBe(false);
    expect(isPromotableDraft({ ...base, questionStatus: 'annulled' })).toBe(true);
    expect(isPromotableDraft({ ...base, alternatives: [{ letter: 'A', text: 'a', isCorrect: true }] })).toBe(true);
  });
});

describe('mock exams and annulled questions', () => {
  const pack: Pack = { id: 'p', name: 'Sample', description: '', version: '', domains: [], color: '', createdAt: 0, updatedAt: 0 };
  const q = (id: string, extra: Partial<Question> = {}): Question => ({
    id, packId: 'p', bankId: 'b', title: id, domain: 'D', stem: 's',
    alternatives: [{ letter: 'A', text: 'a', isCorrect: true, comment: '' }, { letter: 'B', text: 'b', isCorrect: false, comment: '' }],
    metadata: { topics: [], relatedServices: [] }, createdAt: 0, updatedAt: 0, ...extra,
  });

  it('leaves annulled questions out of every pool and keeps questions without a status', () => {
    TestBed.resetTestingModule();
    const all = signal([q('q1'), q('q2', { status: 'annulled' }), q('q3', { status: 'answer-changed' })]);
    TestBed.configureTestingModule({
      providers: [
        { provide: PacksService, useValue: { activePack: () => pack, packs: () => [pack] } },
        { provide: QuestionsService, useValue: { allQuestions: all, getById: (id: string) => all().find((x) => x.id === id) } },
        { provide: QuizAttemptsService, useValue: { syncInProgress: async () => true, save: async () => true } },
      ],
    });
    const quiz = TestBed.inject(QuizService);
    expect(quiz.poolFor('pack').map((x) => x.id)).toEqual(['q1', 'q3']);
    expect(quiz.scopePools().counts.all).toBe(2);
  });
});

describe('disregarded questions', () => {
  const pack: Pack = { id: 'p', name: 'Sample', description: '', version: '', domains: [], color: '', createdAt: 0, updatedAt: 0 };
  const q = (id: string, extra: Partial<Question> = {}): Question => ({
    id, packId: 'p', bankId: 'b', title: id, domain: 'D', stem: 's',
    alternatives: [{ letter: 'A', text: 'a', isCorrect: true, comment: '' }, { letter: 'B', text: 'b', isCorrect: false, comment: '' }],
    metadata: { topics: [], relatedServices: [] }, createdAt: 0, updatedAt: 0, ...extra,
  });

  function setup(all: ReturnType<typeof signal<Question[]>>, saved: unknown[]): QuizService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: PacksService, useValue: { activePack: () => pack, packs: () => [pack] } },
        {
          provide: QuestionsService,
          useValue: {
            allQuestions: all,
            getById: (id: string) => all().find((x) => x.id === id),
            setDisregarded: (id: string, reason: string | null) => all.update((list) => list.map((x) => (x.id === id ? { ...x, disregarded: (reason ?? undefined) as Question['disregarded'] } : x))),
          },
        },
        { provide: QuizAttemptsService, useValue: { syncInProgress: async () => true, save: async (a: unknown) => (saved.push(a), true) } },
      ],
    });
    return TestBed.inject(QuizService);
  }

  it('leaves the question out of the score, stores it on the attempt and on the question', () => {
    const all = signal([q('q1'), q('q2'), q('q3')]);
    const saved: unknown[] = [];
    const quiz = setup(all, saved);
    quiz.start({ scope: 'pack', mode: 'exam', domains: [], count: 3, shuffle: false, shuffleAlternatives: false, trackTime: false, useAccommodation: false });
    quiz.toggleOption('A'); // q1 right
    quiz.next();
    quiz.toggleOption('B'); // q2 wrong
    quiz.setCurrentDisregarded('outdated');
    quiz.next();
    quiz.toggleOption('A'); // q3 right
    quiz.finish();
    const attempt = quiz.lastAttempt()!;
    expect(attempt.maxScore).toBe(2);
    expect(attempt.totalScore).toBe(2);
    expect(attempt.scorePercent).toBe(100);
    expect(attempt.answers.find((a) => a.questionId === 'q2')?.excluded).toBe(true);
    expect(all().find((x) => x.id === 'q2')?.disregarded).toBe('outdated');
    expect(quiz.poolFor('pack').map((x) => x.id)).toEqual(['q1', 'q3']);
  });

  it('counts the question again after undo', () => {
    const all = signal([q('q1'), q('q2')]);
    const quiz = setup(all, []);
    quiz.start({ scope: 'pack', mode: 'exam', domains: [], count: 2, shuffle: false, shuffleAlternatives: false, trackTime: false, useAccommodation: false });
    quiz.setCurrentDisregarded('out-of-scope');
    quiz.setCurrentDisregarded(null);
    quiz.finish();
    expect(quiz.lastAttempt()!.maxScore).toBe(2);
    expect(all()[0].disregarded).toBeUndefined();
  });
});
