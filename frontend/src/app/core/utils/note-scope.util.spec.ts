import { describe, expect, it } from 'vitest';
import { Note, NoteScope } from '../models/note.model';
import { DEFAULT_NOTE_DELETION, NoteDeletionSettings } from '../models/settings.model';
import { canDeleteInPack, hasAssociation, noteInPack, normalizeScope, planPackDeletion, resolveScope, simplifyScope, withoutPack } from './note-scope.util';

const aws1 = { id: 'aws1', provider: 'aws' as const };
const aws2 = { id: 'aws2', provider: 'aws' as const };
const az1 = { id: 'az1', provider: 'azure' as const };
const plain = { id: 'plain' };
const existing = new Set(['aws1', 'aws2', 'az1', 'plain']);

function note(id: string, scope?: Partial<NoteScope>, legacy?: string): Note {
  return {
    id, title: id, tags: [], excerpt: '', wordCount: 0, createdAt: 0, updatedAt: 0,
    ...(scope ? { scope: { all: false, providers: [], packIds: [], ...scope } } : {}),
    ...(legacy ? { packId: legacy } : {}),
  };
}

describe('note scope', () => {
  it('matches by all, by provider and by certification id', () => {
    expect(noteInPack(note('a', { all: true }), az1, existing)).toBe(true);
    expect(noteInPack(note('p', { providers: ['aws'] }), aws2, existing)).toBe(true);
    expect(noteInPack(note('p', { providers: ['aws'] }), az1, existing)).toBe(false);
    expect(noteInPack(note('p', { providers: ['aws'] }), plain, existing)).toBe(false);
    expect(noteInPack(note('c', { packIds: ['aws1'] }), aws1, existing)).toBe(true);
    expect(noteInPack(note('c', { packIds: ['aws1'] }), aws2, existing)).toBe(false);
  });

  it('treats a missing, empty or dangling association as "all" and flags it', () => {
    for (const n of [note('none'), note('legacy', undefined, 'aws1'), note('empty', {}), note('gone', { packIds: ['deleted'] })]) {
      const r = resolveScope(n, existing);
      expect(r).toMatchObject({ all: true, missing: true });
      expect(noteInPack(n, az1, existing)).toBe(true);
    }
    expect(resolveScope(note('ok', { packIds: ['aws1'] }), existing).missing).toBe(false);
  });

  it('cleans up stored values it does not understand', () => {
    expect(normalizeScope({ all: 'yes', providers: ['aws', 'nope', 'aws'], packIds: ['x', 3, '', 'x'] })).toEqual({ all: false, providers: ['aws'], packIds: ['x'] });
    expect(normalizeScope('x')).toBeNull();
    expect(hasAssociation({ all: false, providers: [], packIds: [] })).toBe(false);
  });

  it('only lets a certification workspace delete notes that are not shared with all or a provider', () => {
    expect(canDeleteInPack(resolveScope(note('c', { packIds: ['aws1', 'aws2'] }), existing))).toBe(true);
    expect(canDeleteInPack(resolveScope(note('p', { providers: ['aws'] }), existing))).toBe(false);
    expect(canDeleteInPack(resolveScope(note('a', { all: true }), existing))).toBe(false);
    expect(canDeleteInPack(resolveScope(note('none'), existing))).toBe(false);
  });

  it('withoutPack removes one certification and keeps the rest', () => {
    expect(withoutPack({ all: false, providers: ['aws'], packIds: ['aws1', 'aws2'] }, 'aws1')).toEqual({ all: false, providers: ['aws'], packIds: ['aws2'] });
  });
});

describe('simplifyScope', () => {
  const packs = [aws1, aws2, az1, plain];

  it('drops everything under "all"', () => {
    expect(simplifyScope({ all: true, providers: ['aws'], packIds: ['az1'] }, packs)).toEqual({ all: true, providers: [], packIds: [] });
  });

  it('drops certifications of a listed provider and keeps the others', () => {
    expect(simplifyScope({ all: false, providers: ['aws'], packIds: ['aws1', 'az1', 'plain', 'gone'] }, packs)).toEqual({
      all: false,
      providers: ['aws'],
      packIds: ['az1', 'plain', 'gone'],
    });
  });

  it('never changes where the note shows up', () => {
    const scope = { all: false, providers: ['aws' as const], packIds: ['aws1', 'az1'] };
    for (const p of packs) {
      expect(noteInPack({ scope: simplifyScope(scope, packs) }, p, existing)).toBe(noteInPack({ scope }, p, existing));
    }
  });
});

describe('planPackDeletion', () => {
  const notes = [
    note('only', { packIds: ['aws1'] }),
    note('shared', { packIds: ['aws1', 'aws2'] }),
    note('sharedGone', { packIds: ['aws1', 'deleted'] }),
    note('provider', { providers: ['aws'], packIds: ['aws1'] }),
    note('all', { all: true, packIds: ['aws1'] }),
    note('none'),
    note('elsewhere', { packIds: ['az1'] }),
  ];
  const plan = (s: Partial<NoteDeletionSettings>) => planPackDeletion(notes, 'aws1', existing, { ...DEFAULT_NOTE_DELETION, ...s });

  it('by default deletes nothing and unlinks every note of the certification', () => {
    expect(plan({})).toEqual({
      deleteIds: [],
      unlinkIds: ['only', 'shared', 'sharedGone', 'provider', 'all'],
      orphanedIds: ['only', 'sharedGone'],
    });
  });

  it('deletes only the exclusive notes when deleteWithPack is on', () => {
    expect(plan({ deleteWithPack: true })).toMatchObject({ deleteIds: ['only'], unlinkIds: ['shared', 'sharedGone', 'provider', 'all'] });
  });

  it('with includeShared + unused, deletes shared notes whose other certifications are gone', () => {
    expect(plan({ deleteWithPack: true, includeShared: true, sharedMode: 'unused' }).deleteIds).toEqual(['only', 'sharedGone']);
  });

  it('with includeShared + always, deletes every note linked only to certifications, never all/provider ones', () => {
    const p = plan({ deleteWithPack: true, includeShared: true, sharedMode: 'always' });
    expect(p.deleteIds).toEqual(['only', 'shared', 'sharedGone']);
    expect(p.unlinkIds).toEqual(['provider', 'all']);
  });

  it('ignores includeShared while deleteWithPack is off', () => {
    expect(plan({ includeShared: true, sharedMode: 'always' }).deleteIds).toEqual([]);
  });
});
