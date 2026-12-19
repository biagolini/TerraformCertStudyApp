import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { I18nService } from '../../core/i18n/i18n.service';
import { Note } from '../../core/models/note.model';
import { PacksService } from '../../core/services/packs.service';
import { NotesService } from '../../core/services/notes.service';
import { resolveScope, simplifyScope } from '../../core/utils/note-scope.util';
import { IconComponent } from '../../shared/components/icon.component';

/** Read-only chips that say where a note shows up; an unassociated note gets a warning chip instead. */
@Component({
  selector: 'app-note-scope-badges',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    <div class="ui-chip-row badges" [attr.aria-label]="i18n.t('notes.scopeTitle')">
      @if (resolved().missing) {
        <span class="ui-chip ui-chip-bad"><app-icon name="alert-triangle" size="12" /> {{ i18n.t('notes.scopeMissingBadge') }}</span>
      } @else {
        @if (resolved().all) {
          <span class="ui-chip ui-chip-accent">{{ i18n.t('notes.scopeAll') }}</span>
        }
        @for (p of resolved().providers; track p) {
          <span class="ui-chip ui-chip-accent">{{ i18n.t('provider.' + p) }}</span>
        }
        @for (label of packLabels(); track label) {
          <span class="ui-chip">{{ label }}</span>
        }
      }
    </div>
  `,
  styles: [':host { display: block; } .badges .ui-chip { display: inline-flex; align-items: center; gap: 4px; }'],
})
export class NoteScopeBadgesComponent {
  protected readonly i18n = inject(I18nService);
  private readonly packs = inject(PacksService);
  private readonly notes = inject(NotesService);

  readonly note = input.required<Pick<Note, 'scope'>>();

  /** Only the highest level is shown: "All" hides everything else, a provider hides its own certifications. */
  protected readonly resolved = computed(() => {
    const r = resolveScope(this.note(), this.notes.packIds());
    return r.missing ? r : { ...r, ...simplifyScope(r, this.packs.packs()) };
  });
  protected readonly packLabels = computed(() => {
    const byId = new Map(this.packs.packs().map((p) => [p.id, p.code || p.name]));
    return this.resolved().packIds.map((id) => byId.get(id) ?? id);
  });
}
