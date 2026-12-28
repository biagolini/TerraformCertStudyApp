import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryDb, overrideLocalDbForTests } from './local-db';
import { StorageService } from './storage.service';
import { Question } from '../models/question.model';
import { QuizAttempt } from '../models/quiz-attempt.model';

/**
 * The offline-first acceptance scenarios that can run without a browser:
 * one MemoryDb plays the device's IndexedDB across "app restarts" (a fresh
 * StorageService each time), and fetch plays the network and the API.
 */
const SUB = 'user-1';
const question = (id: string, stem = 'stem'): Question =>
  ({ id, packId: 'p', bankId: 'b', title: id, domain: 'D', stem, alternatives: [], metadata: { topics: [], relatedServices: [] }, createdAt: 1, updatedAt: 1 }) as unknown as Question;

let device: MemoryDb;
let online: boolean;
let server: { questions: Question[]; puts: string[]; failPutsWith: number | null };

function fakeFetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!online) throw new TypeError('Load failed');
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('snapshot.json.gz')) return Response.json({ packs: [], questions: server.questions, scripts: [], settings: null });
    if (url.endsWith('/data') || url.includes('/data?since')) return Response.json({ url: 'https://s3.example.com/snapshot.json.gz', etag: `e${server.questions.length}` });
    if (method === 'PUT' || method === 'DELETE') {
      if (server.failPutsWith) return new Response('{}', { status: server.failPutsWith });
      server.puts.push(`${method} ${url.split('/data')[1]}`);
      if (url.includes('/data/questions/') && method === 'PUT') {
        const q = JSON.parse(String(init!.body)) as Question;
        server.questions = [...server.questions.filter((x) => x.id !== q.id), q];
      }
      return Response.json({ ok: true });
    }
    if (url.includes('/data/attempts')) return Response.json({ attempts: [] });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

/** A fresh app start on the same device. */
async function openApp(): Promise<StorageService> {
  TestBed.resetTestingModule();
  const storage = TestBed.inject(StorageService);
  storage.setTokenProvider(async () => {
    if (!online) throw new Error('Offline — will retry automatically.');
    return 'token';
  });
  await storage.initialize({ sub: SUB, token: null });
  await storage.refresh();
  return storage;
}

describe('StorageService offline-first', () => {
  beforeEach(() => {
    device = new MemoryDb();
    overrideLocalDbForTests(async () => ({ db: device, error: null }));
    online = true;
    server = { questions: [question('q1'), question('q2')], puts: [], failPutsWith: null };
    vi.stubGlobal('fetch', fakeFetch());
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  });

  afterEach(() => {
    overrideLocalDbForTests(null);
    vi.unstubAllGlobals();
  });

  it('first start online: downloads, shows and stores the data', async () => {
    const storage = await openApp();
    expect(storage.ready()).toBe(true);
    expect(storage.getQuestions().map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(storage.syncStatus()).toBe('idle');
    expect(await device.get('kv', `${SUB}:snapshot:meta`)).toBeTruthy();
  });

  it('start in airplane mode after an online use: the local data shows at once', async () => {
    await openApp();
    online = false;
    const storage = await openApp();
    expect(storage.ready()).toBe(true);
    expect(storage.bootSource()).toBe('local');
    expect(storage.getQuestions()).toHaveLength(2);
    expect(storage.syncStatus()).toBe('offline');
  });

  it('answers and edits offline survive closing the app, and sync when online again', async () => {
    await openApp();
    online = false;
    let storage = await openApp();
    storage.saveQuestions([question('q1', 'edited offline'), storage.getQuestions()[1]]);
    await storage.saveAttempt({ id: 'a1', examSlug: 'x', startedAt: 5, status: 'IN_PROGRESS', answers: [] } as unknown as QuizAttempt);
    expect(storage.pendingCount()).toBe(2);

    // Tab killed before the debounced snapshot write: the outbox still has the edit.
    storage = await openApp();
    expect(storage.getQuestions().find((q) => q.id === 'q1')!.stem).toBe('edited offline');
    expect((await storage.listAttempts()).map((a) => a.id)).toEqual(['a1']);
    expect(storage.pendingCount()).toBe(2);

    online = true;
    await storage.refresh();
    expect(storage.pendingCount()).toBe(0);
    expect(server.puts).toEqual(['PUT /questions/q1', 'PUT /attempts/a1']);
    expect(server.questions.find((q) => q.id === 'q1')!.stem).toBe('edited offline');
    expect(storage.syncStatus()).toBe('idle');
  });

  it('an interrupted sync keeps the pending writes and does not report success', async () => {
    const storage = await openApp();
    server.failPutsWith = 503;
    storage.saveQuestions([question('q1', 'v2'), storage.getQuestions()[1]]);
    await storage.refresh();
    expect(storage.pendingCount()).toBe(1);
    expect(storage.syncStatus()).toBe('error');
    // The pull did not overwrite the unsent edit.
    expect(storage.getQuestions().find((q) => q.id === 'q1')!.stem).toBe('v2');
    server.failPutsWith = null;
    await storage.refresh();
    expect(storage.pendingCount()).toBe(0);
    expect(storage.syncStatus()).toBe('idle');
  });

  it('a failed first download never leaves the app unready, and a manual sync shows the data without a restart', async () => {
    online = false;
    const storage = await openApp();
    expect(storage.ready()).toBe(true);
    expect(storage.getQuestions()).toHaveLength(0);
    online = true;
    await storage.refresh();
    expect(storage.getQuestions()).toHaveLength(2);
    expect(storage.syncStatus()).toBe('idle');
  });

  it('changes made on another device arrive with the next sync', async () => {
    const storage = await openApp();
    server.questions = [...server.questions, question('q3')];
    await storage.refresh();
    expect(storage.getQuestions().map((q) => q.id)).toContain('q3');
  });
});
