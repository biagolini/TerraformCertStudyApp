import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pack } from '../models/pack.model';
import { PacksService } from './packs.service';
import { StorageService, isArchivedResponse } from './storage.service';

const pack = (id: string, extra: Partial<Pack> = {}): Pack => ({
  id, name: `Sample ${id}`, description: '', version: '', domains: [], color: '#6c5ce7', createdAt: 1, updatedAt: 1, ...extra,
});
const archivedRes = () => new Response(JSON.stringify({ error: 'archived', code: 'PACK_ARCHIVED' }), { status: 409 });

describe('isArchivedResponse', () => {
  it('recognizes only the archived refusal and leaves the body readable', async () => {
    const res = archivedRes();
    expect(await isArchivedResponse(res)).toBe(true);
    expect((await res.json()).code).toBe('PACK_ARCHIVED');
    expect(await isArchivedResponse(new Response('{"error":"x"}', { status: 409 }))).toBe(false);
    expect(await isArchivedResponse(new Response('{"code":"PACK_ARCHIVED"}', { status: 400 }))).toBe(false);
  });
});

describe('archiving', () => {
  let storage: StorageService;
  let packs: PacksService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.resetTestingModule();
    storage = TestBed.inject(StorageService);
    const raw = storage as unknown as Record<string, { set(v: unknown): void }>;
    raw['_packs'].set([pack('a', { order: 0 }), pack('b', { order: 1, archivedAt: 5 }), pack('c', { order: 2 })]);
    (storage.ready as unknown as { set(v: boolean): void }).set(true);
    packs = TestBed.inject(PacksService);
    TestBed.tick();
  });

  afterEach(() => vi.useRealTimers());

  it('sets and clears archivedAt, sending pending edits first', async () => {
    const flush = vi.spyOn(storage, 'flushPendingSync').mockResolvedValue();
    await packs.setArchived('a', true);
    expect(packs.getById('a')?.archivedAt).toBeTypeOf('number');
    expect(flush).toHaveBeenCalledTimes(2);
    await packs.setArchived('b', false);
    expect('archivedAt' in packs.getById('b')!).toBe(false);
  });

  it('never rewrites an archived certification on open or reorder', () => {
    const before = packs.getById('b');
    packs.touch('b');
    expect(packs.getById('b')).toBe(before);
    packs.moveDown('a');
    expect(packs.getById('b')).toBe(before);
  });

  it('shows the notice and pulls the server copy back after a refusal', async () => {
    const refresh = vi.spyOn(storage, 'refresh').mockResolvedValue();
    expect(await storage.checkArchived(archivedRes())).toBe(true);
    expect(storage.archivedBlockedAt()).toBeGreaterThan(0);
    await storage.checkArchived(archivedRes());
    await vi.advanceTimersByTimeAsync(400);
    expect(refresh).toHaveBeenCalledTimes(1);
    storage.dismissArchivedNotice();
    expect(storage.archivedBlockedAt()).toBe(0);
  });
});
