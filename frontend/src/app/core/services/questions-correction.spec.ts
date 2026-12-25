import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Pack } from '../models/pack.model';
import { Question } from '../models/question.model';
import { ExportService } from './export.service';
import { PacksService } from './packs.service';
import { QuestionsService } from './questions.service';
import { StorageService } from './storage.service';
import { SettingsService } from './settings.service';
import { DEFAULT_KEYWORD_OPTIONS } from '../utils/search.util';

const pack: Pack = { id: 'p', name: 'Sample Certification', description: '', version: '', domains: [], color: '', createdAt: 0, updatedAt: 0 };

function question(id: string, stem = 'Old stem'): Question {
  return {
    id, packId: 'p', bankId: 'b', title: id, domain: 'D1', stem,
    alternatives: [
      { letter: 'A', text: 'one', isCorrect: false, comment: '' },
      { letter: 'B', text: 'two', isCorrect: true, comment: '' },
    ],
    metadata: { topics: [], relatedServices: [] }, createdAt: 1, updatedAt: 1,
  };
}

/** Stand-in for the API: records requests and answers with whatever the test queued. */
class FakeStorage {
  readonly rows = signal<Question[]>([question('q1'), question('q2', 'Untouched stem')]);
  readonly ready = signal(true);
  requests: { path: string; body: { question: Question } }[] = [];
  reply: () => Promise<Response> = async () => new Response('{}', { status: 200 });
  flushed = 0;

  getQuestions = () => this.rows();
  saveQuestions(next: Question[]): void { this.rows.set(next); }
  async flushPendingSync(): Promise<void> { this.flushed++; }
  replaceQuestionLocal(q: Question): void { this.rows.update((all) => all.map((r) => (r.id === q.id ? q : r))); }
  async apiFetch(path: string, init: RequestInit): Promise<Response> {
    this.requests.push({ path, body: JSON.parse(String(init.body)) });
    return this.reply();
  }
}

describe('QuestionsService.applyCorrection', () => {
  let storage: FakeStorage;
  let service: QuestionsService;

  beforeEach(() => {
    TestBed.resetTestingModule();
    storage = new FakeStorage();
    TestBed.configureTestingModule({
      providers: [
        { provide: StorageService, useValue: storage },
        { provide: PacksService, useValue: { activePack: () => pack } },
        { provide: SettingsService, useValue: { keywordOptions: () => DEFAULT_KEYWORD_OPTIONS } },
      ],
    });
    service = TestBed.inject(QuestionsService);
    TestBed.tick();
  });

  const stored = (stem: string) => ({ ...question('q1', stem), updatedAt: 9, correctedByUser: true });

  it('posts to the question own correction route with the open question id, and updates only that question', async () => {
    storage.reply = async () => new Response(JSON.stringify({ question: stored('New stem') }), { status: 200 });
    // The pasted JSON claims another id; the route and the body keep the open question's.
    const result = await service.applyCorrection('q1', { ...question('q1', 'New stem'), id: 'zzz' });
    expect(result.ok).toBe(true);
    expect(storage.requests).toHaveLength(1);
    expect(storage.requests[0].path).toBe('/data/questions/q1/correction');
    expect(storage.requests[0].body.question.id).toBe('q1');
    expect(storage.flushed).toBe(1);
    expect(service.getById('q1')).toMatchObject({ stem: 'New stem', correctedByUser: true });
    expect(service.getById('q2')?.stem).toBe('Untouched stem');
    expect(storage.rows()).toHaveLength(2);
  });

  it('the export reads the corrected text, not an old copy', async () => {
    storage.reply = async () => new Response(JSON.stringify({ question: stored('Corrected stem') }), { status: 200 });
    await service.applyCorrection('q1', question('q1', 'Corrected stem'));
    const md = new ExportService().buildMarkdownContent([service.getById('q1')!], 1, 1, pack);
    expect(md).toContain('Corrected stem');
    expect(md).not.toContain('Old stem');
  });

  it.each([
    [401, 'permission'],
    [403, 'permission'],
    [404, 'notFound'],
    [409, 'conflict'],
  ])('maps HTTP %i to %s and leaves the question as it was', async (status, code) => {
    storage.reply = async () => new Response('{}', { status });
    const result = await service.applyCorrection('q1', question('q1', 'New stem'));
    expect(result).toEqual({ ok: false, error: code });
    expect(service.getById('q1')?.stem).toBe('Old stem');
  });

  it('reports a network failure without changing anything', async () => {
    storage.reply = async () => { throw new TypeError('Failed to fetch'); };
    expect(await service.applyCorrection('q1', question('q1', 'New stem'))).toEqual({ ok: false, error: 'network' });
    expect(service.getById('q1')?.stem).toBe('Old stem');
  });

  it('passes the server message through on other errors', async () => {
    storage.reply = async () => new Response(JSON.stringify({ error: 'Missing field: stem.' }), { status: 400 });
    expect(await service.applyCorrection('q1', question('q1'))).toEqual({ ok: false, error: 'server:Missing field: stem.' });
  });
});
