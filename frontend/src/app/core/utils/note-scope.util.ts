import { Note, NoteScope } from '../models/note.model';
import { Pack, ProviderCategory, isProviderCategory } from '../models/pack.model';
import { NoteDeletionSettings } from '../models/settings.model';

/**
 * A note's scope as the app uses it. `missing` is set when the note has no
 * usable association (no scope, an empty one, or only links to certifications
 * that no longer exist). The rule for that case is "when in doubt, show it
 * everywhere": such a note behaves exactly like `all`, and the UI flags it so
 * the user can fix it. The same rule runs in the data Lambda
 * (`_note_scope_parts`), which decides what a certification delete removes.
 */
export interface ResolvedScope {
  all: boolean;
  providers: ProviderCategory[];
  /** Only certifications that still exist. */
  packIds: string[];
  missing: boolean;
}

export function emptyScope(): NoteScope {
  return { all: false, providers: [], packIds: [] };
}

/** Scope of a note created inside one certification's workspace. */
export function scopeForPack(packId: string): NoteScope {
  return { all: false, providers: [], packIds: [packId] };
}

/** True when the scope names at least one thing. The UI never saves a scope without one. */
export function hasAssociation(scope: NoteScope | undefined | null): boolean {
  return !!scope && (scope.all || scope.providers.length > 0 || scope.packIds.length > 0);
}

/** Reads whatever is stored defensively: unknown providers and non-string ids are dropped. */
export function normalizeScope(raw: unknown): NoteScope | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Record<keyof NoteScope, unknown>>;
  const providers = Array.isArray(r.providers) ? [...new Set(r.providers.filter(isProviderCategory))] : [];
  const packIds = Array.isArray(r.packIds)
    ? [...new Set(r.packIds.filter((id): id is string => typeof id === 'string' && id.length > 0))]
    : [];
  return { all: r.all === true, providers, packIds };
}

export function resolveScope(note: Pick<Note, 'scope'>, existingPackIds: ReadonlySet<string>): ResolvedScope {
  const scope = normalizeScope(note.scope) ?? emptyScope();
  const packIds = scope.packIds.filter((id) => existingPackIds.has(id));
  const missing = !scope.all && scope.providers.length === 0 && packIds.length === 0;
  return { all: scope.all || missing, providers: scope.providers, packIds, missing };
}

/**
 * The scope with nothing a higher level already covers: with `all` on, the
 * providers and certifications are dropped; a certification whose provider is
 * listed is dropped too. Where the note shows up does not change. Used for
 * what the user sees (badges) and for what the editor saves; a stored scope
 * may still hold redundant entries (older notes), and they are harmless.
 */
export function simplifyScope(scope: NoteScope, packs: readonly Pick<Pack, 'id' | 'provider'>[]): NoteScope {
  if (scope.all) return { all: true, providers: [], packIds: [] };
  const providerOf = new Map(packs.map((p) => [p.id, p.provider]));
  const packIds = scope.packIds.filter((id) => {
    const provider = providerOf.get(id);
    return !provider || !scope.providers.includes(provider);
  });
  return { all: false, providers: [...scope.providers], packIds };
}

/** Whether a resolved scope covers one certification. */
export function scopeCoversPack(scope: Pick<ResolvedScope, 'all' | 'providers' | 'packIds'>, pack: Pick<Pack, 'id' | 'provider'>): boolean {
  return scope.all || (!!pack.provider && scope.providers.includes(pack.provider)) || scope.packIds.includes(pack.id);
}

export function noteInPack(note: Pick<Note, 'scope'>, pack: Pick<Pack, 'id' | 'provider'>, existingPackIds: ReadonlySet<string>): boolean {
  return scopeCoversPack(resolveScope(note, existingPackIds), pack);
}

/** Shared beyond the certification itself: everywhere, a whole provider, or a missing association (treated as everywhere). */
export function isBroadScope(scope: ResolvedScope): boolean {
  return scope.all || scope.providers.length > 0;
}

/**
 * Whether the note may be deleted from inside a certification's workspace.
 * A note shared with all certifications or a whole provider (including an
 * unassociated one, which behaves as "all") is only deleted from the All
 * notes page, so it is never removed by accident while looking at one exam.
 */
export function canDeleteInPack(scope: ResolvedScope): boolean {
  return !isBroadScope(scope);
}

export interface PackDeletionPlan {
  /** Notes deleted together with the certification (metadata, body, versions and images). */
  deleteIds: string[];
  /** Notes kept, with the certification taken out of their scope. */
  unlinkIds: string[];
  /** Of the unlinked notes, those left with no association at all (they then behave as "all", flagged). */
  orphanedIds: string[];
}

/**
 * What deleting one certification does to the notes, given the user's
 * settings. Mirrors `_plan_note_deletion` in the data Lambda, which is the one
 * that actually runs; this copy only feeds the confirmation message and the
 * local state, so the two must stay in step (both have tests for the same cases).
 *
 * - Notes shared with all certifications or a provider (or unassociated) are never deleted here.
 * - A note linked only to this certification is deleted when `deleteWithPack` is on; otherwise it is kept, unlinked.
 * - A note linked to this and other certifications is unlinked, unless `includeShared` is on: then it is deleted
 *   always (`sharedMode: 'always'`) or only when none of its other certifications still exists (`'unused'`).
 */
export function planPackDeletion(
  notes: readonly Note[],
  /** The certification being deleted. */
  packId: string,
  /** Every certification that exists before the delete, this one included. */
  existingPackIds: ReadonlySet<string>,
  settings: NoteDeletionSettings,
): PackDeletionPlan {
  const plan: PackDeletionPlan = { deleteIds: [], unlinkIds: [], orphanedIds: [] };
  for (const note of notes) {
    const raw = normalizeScope(note.scope);
    if (!raw || !raw.packIds.includes(packId)) continue;
    if (raw.all || raw.providers.length > 0) {
      plan.unlinkIds.push(note.id);
      continue;
    }
    const others = raw.packIds.filter((id) => id !== packId);
    const othersAlive = others.some((id) => existingPackIds.has(id));
    let remove = false;
    if (settings.deleteWithPack) {
      if (others.length === 0) remove = true;
      else if (settings.includeShared) remove = settings.sharedMode === 'always' || !othersAlive;
    }
    if (remove) plan.deleteIds.push(note.id);
    else {
      plan.unlinkIds.push(note.id);
      if (!othersAlive) plan.orphanedIds.push(note.id);
    }
  }
  return plan;
}

/** The note's scope with one certification taken out. */
export function withoutPack(scope: NoteScope | undefined, packId: string): NoteScope {
  const base = normalizeScope(scope) ?? emptyScope();
  return { ...base, packIds: base.packIds.filter((id) => id !== packId) };
}
