import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject } from '@angular/core';
import { IconComponent } from './icon.component';
import { I18nService } from '../../core/i18n/i18n.service';
import { StorageService } from '../../core/services/storage.service';

/** How long the notice stays when the user does not close it. */
const NOTICE_MS = 10_000;

/**
 * Says that an action was refused because its certification is archived
 * (the data Lambda answers 409 PACK_ARCHIVED, see StorageService.checkArchived).
 * One notice for the whole app, so every write path reports it the same way
 * without each screen handling the case.
 */
@Component({
  selector: 'app-archived-notice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  template: `
    @if (storage.archivedBlockedAt()) {
      <div class="notice" role="alert">
        <app-icon name="lock" size="16" />
        <span>{{ i18n.t('archive.blocked') }}</span>
        <button type="button" class="ui-btn ui-btn-ghost ui-btn-icon ui-btn-sm" [attr.aria-label]="i18n.t('common.close')" [title]="i18n.t('common.close')" (click)="storage.dismissArchivedNotice()"><app-icon name="x" size="14" /></button>
      </div>
    }
  `,
  styles: [
    `
      .notice {
        position: fixed;
        left: 50%;
        bottom: var(--space-lg);
        transform: translateX(-50%);
        z-index: 1000;
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        max-width: min(560px, calc(100% - 2 * var(--space-md)));
        padding: var(--space-sm) var(--space-sm) var(--space-sm) var(--space-md);
        border: 1px solid var(--color-amber);
        border-radius: var(--radius-md);
        background: var(--bg-surface);
        color: var(--text-primary);
        box-shadow: var(--shadow-md);
        font-size: var(--font-size-sm);
      }
      .notice app-icon {
        color: var(--color-amber);
        flex-shrink: 0;
      }
    `,
  ],
})
export class ArchivedNoticeComponent {
  protected readonly storage = inject(StorageService);
  protected readonly i18n = inject(I18nService);

  constructor() {
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Each new refusal restarts the countdown.
    effect(() => {
      const at = this.storage.archivedBlockedAt();
      if (timer) clearTimeout(timer);
      timer = at ? setTimeout(() => this.storage.dismissArchivedNotice(), NOTICE_MS) : null;
    });
    inject(DestroyRef).onDestroy(() => {
      if (timer) clearTimeout(timer);
    });
  }
}
