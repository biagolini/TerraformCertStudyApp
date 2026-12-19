import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it } from 'vitest';
import { Note, NoteScope } from '../../core/models/note.model';
import { Pack } from '../../core/models/pack.model';
import { CURRENT_LAYOUT_VERSION, DEFAULT_SETTINGS } from '../../core/models/settings.model';
import { NotesService } from '../../core/services/notes.service';
import { PacksService } from '../../core/services/packs.service';
import { SettingsService } from '../../core/services/settings.service';
import { StorageService } from '../../core/services/storage.service';
import { NotesPageComponent } from './notes-page.component';
import { keepCovering } from './note-scope-editor.component';

const NOW = 1_780_000_000_000;

function pack(id: string, code: string, provider: Pack['provider']): Pack {
  return { id, code, name: `Sample ${code}`, provider, description: '', version: '', domains: [], color: '#6c5ce7', createdAt: NOW, updatedAt: NOW };
}

const awsPack = pack('p1', 'AWS-ONE', 'aws');
const azPack = pack('p2', 'AZ-ONE', 'azure');

function note(id: string, title: string, scope?: Partial<NoteScope>): Note {
  return {
    id, title, tags: [], excerpt: `${title} excerpt`, wordCount: 2, createdAt: NOW, updatedAt: NOW,
    ...(scope ? { scope: { all: false, providers: [], packIds: [], ...scope } } : {}),
  };
}

const NOTES = [
  note('own', 'Own AWS note', { packIds: ['p1'] }),
  note('provider', 'Provider AWS note', { providers: ['aws'] }),
  note('all', 'Note for all', { all: true }),
  note('orphan', 'Orphan note'),
  note('azure', 'Azure only note', { packIds: ['p2'] }),
  note('redundant', 'AWS plus its exam', { providers: ['aws'], packIds: ['p1'] }),
];

function seed(): void {
  const storage = TestBed.inject(StorageService) as unknown as Record<string, { set(v: unknown): void }>;
  storage['_packs'].set([awsPack, azPack]);
  storage['_notes'].set(NOTES);
  storage['_settings'].set({ ...DEFAULT_SETTINGS, activePackId: 'p1', layoutVersion: CURRENT_LAYOUT_VERSION });
  (TestBed.inject(StorageService).ready as unknown as { set(v: boolean): void }).set(true);
}

async function render(inputs: Record<string, unknown>): Promise<ComponentFixture<NotesPageComponent>> {
  const fixture = TestBed.createComponent(NotesPageComponent);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function text(f: ComponentFixture<unknown>): string {
  return (f.nativeElement as HTMLElement).textContent ?? '';
}

function button(f: ComponentFixture<unknown>, label: string): HTMLButtonElement | undefined {
  return [...(f.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label)) as HTMLButtonElement | undefined;
}

describe('notes page with note scopes', () => {
  let notes: NotesService;

  beforeEach(async () => {
    globalThis.fetch = (() => Promise.reject(new Error('offline in tests'))) as typeof fetch;
    await TestBed.configureTestingModule({ providers: [provideRouter([{ path: '**', children: [] }])] }).compileComponents();
    seed();
    TestBed.inject(SettingsService);
    TestBed.inject(PacksService);
    notes = TestBed.inject(NotesService);
    TestBed.tick();
    // Bodies are cached so the editor never calls the API; a body makes it open in reading mode.
    const bodies = (notes as unknown as { bodies: Map<string, string> }).bodies;
    for (const n of NOTES) bodies.set(n.id, `# ${n.title}\n\nBody`);
  });

  it('inside a certification lists its own, its provider and the shared notes, not other certifications', async () => {
    const f = await render({ packId: 'p1' });
    const t = text(f);
    expect(t).toContain('Study notes');
    for (const title of ['Own AWS note', 'Provider AWS note', 'Note for all', 'Orphan note']) expect(t).toContain(title);
    expect(t).not.toContain('Azure only note');
    expect(t).toContain('All notes');
  });

  it('the All notes page lists everything with scope badges and filters', async () => {
    const f = await render({});
    const t = text(f);
    expect(t).toContain('Every study note');
    for (const title of ['Own AWS note', 'Provider AWS note', 'Note for all', 'Orphan note', 'Azure only note']) expect(t).toContain(title);
    expect(t).toContain('No association');

    button(f, 'Microsoft Azure')!.click();
    f.detectChanges();
    const azure = text(f);
    expect(azure).toContain('Azure only note');
    expect(azure).toContain('Note for all');
    expect(azure).not.toContain('Own AWS note');
    expect(azure).not.toContain('Provider AWS note');

    button(f, 'No association')!.click();
    f.detectChanges();
    expect(text(f)).toContain('Orphan note');
    expect(text(f)).not.toContain('Note for all');
  });

  it('inside a certification, only notes not shared with all or a provider can be deleted', async () => {
    const del = async (packId: string | null, noteId: string) => {
      const f = await render(packId ? { packId, noteId } : { noteId });
      return (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button.ui-btn-danger')!.disabled;
    };
    expect(await del('p1', 'own')).toBe(false);
    expect(await del('p1', 'provider')).toBe(true);
    expect(await del('p1', 'all')).toBe(true);
    expect(await del('p1', 'orphan')).toBe(true);
    expect(await del(null, 'provider')).toBe(false);
    expect(await del(null, 'all')).toBe(false);
  });

  it('an unassociated note shows the alert until an association is saved', async () => {
    const f = await render({ packId: 'p1', noteId: 'orphan' });
    expect(text(f)).toContain('This note has no association');
    button(f, 'Choose association')!.click();
    f.detectChanges();
    // Opened from the certification, the draft starts with it, locked.
    const locked = [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('app-note-scope-editor .ui-chip')].find((b) => b.textContent?.includes('AWS-ONE'))!;
    expect(locked.disabled).toBe(true);
    expect(locked.classList).toContain('active');
    const save = button(f, 'Save')!;
    expect(save.disabled).toBe(false);
    save.click();
    await f.whenStable();
    f.detectChanges();
    const stored = TestBed.inject(StorageService).getNotes().find((n) => n.id === 'orphan')!;
    expect(stored.scope).toEqual({ all: false, providers: [], packIds: ['p1'] });
    expect(text(f)).not.toContain('This note has no association');
  });

  it('badges show only the highest level: a provider hides its own certifications', async () => {
    const f = await render({});
    const card = [...(f.nativeElement as HTMLElement).querySelectorAll('.note-card')].find((c) => c.textContent?.includes('AWS plus its exam'))!;
    const chips = [...card.querySelectorAll('app-note-scope-badges .ui-chip')].map((c) => c.textContent?.trim());
    expect(chips).toEqual(['AWS']);
  });

  it('the editor disables what a higher level covers and saves the scope without it', async () => {
    const f = await render({ noteId: 'redundant' });
    button(f, 'Edit')!.click();
    f.detectChanges();
    const chip = (label: string) =>
      [...(f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('app-note-scope-editor .ui-chip')].find((b) => b.textContent?.trim() === label)!;
    expect(chip('AWS-ONE').disabled).toBe(true);
    expect(chip('AWS-ONE').classList).toContain('active');
    expect(chip('AZ-ONE').disabled).toBe(false);

    // "All" covers every provider and certification.
    (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('app-note-scope-editor .ui-switch')!.click();
    f.detectChanges();
    expect(chip('Microsoft Azure').disabled).toBe(true);
    expect(chip('AZ-ONE').disabled).toBe(true);
    (f.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('app-note-scope-editor .ui-switch')!.click();
    f.detectChanges();

    // Saving cleans up the redundant certification the note had stored.
    const title = (f.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input.title-input')!;
    title.value = 'AWS plus its exam (edited)';
    title.dispatchEvent(new Event('input'));
    f.detectChanges();
    button(f, 'Save')!.click();
    await f.whenStable();
    const stored = TestBed.inject(StorageService).getNotes().find((n) => n.id === 'redundant')!;
    expect(stored.scope).toEqual({ all: false, providers: ['aws'], packIds: [] });
  });

  it('a new note made on the All notes page starts shared with all certifications', async () => {
    const f = await render({});
    button(f, 'New note')!.click();
    await f.whenStable();
    const created = TestBed.inject(StorageService).getNotes().find((n) => !NOTES.some((x) => x.id === n.id))!;
    expect(created.scope).toEqual({ all: true, providers: [], packIds: [] });
  });
});

describe('NotesService scope rules', () => {
  let notes: NotesService;

  beforeEach(async () => {
    globalThis.fetch = (() => Promise.reject(new Error('offline in tests'))) as typeof fetch;
    await TestBed.configureTestingModule({ providers: [provideRouter([{ path: '**', children: [] }])] }).compileComponents();
    seed();
    TestBed.inject(PacksService);
    notes = TestBed.inject(NotesService);
    TestBed.tick();
  });

  it('refuses a note or a scope update with no association', async () => {
    await expect(notes.create({ all: false, providers: [], packIds: [] }, 'x')).rejects.toThrow();
    expect(() => notes.updateMeta('own', { scope: { all: false, providers: [], packIds: [] } })).toThrow();
  });

  it('drops the legacy packId once a scope is written', () => {
    const storage = TestBed.inject(StorageService) as unknown as Record<string, { set(v: unknown): void }>;
    storage['_notes'].set([{ ...note('legacy', 'Legacy'), packId: 'p1' }]);
    TestBed.tick();
    notes.updateMeta('legacy', { scope: { all: false, providers: ['aws'], packIds: [] } });
    const stored = TestBed.inject(StorageService).getNotes()[0];
    expect(stored.packId).toBeUndefined();
    expect(stored.scope).toEqual({ all: false, providers: ['aws'], packIds: [] });
  });

  it('counts shared notes in every certification they show in', () => {
    expect(notes.countFor(awsPack)).toBe(5);
    expect(notes.countFor(azPack)).toBe(3);
  });
});

describe('keepCovering', () => {
  it('puts the open certification back when nothing else covers it', () => {
    expect(keepCovering({ all: false, providers: [], packIds: [] }, awsPack).packIds).toEqual(['p1']);
    expect(keepCovering({ all: false, providers: ['aws'], packIds: [] }, awsPack).packIds).toEqual([]);
    expect(keepCovering({ all: true, providers: [], packIds: [] }, awsPack).packIds).toEqual([]);
    expect(keepCovering({ all: false, providers: ['azure'], packIds: [] }, awsPack).packIds).toEqual(['p1']);
    expect(keepCovering({ all: false, providers: [], packIds: [] }, null).packIds).toEqual([]);
  });
});
