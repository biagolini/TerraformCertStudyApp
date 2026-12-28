import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { StorageService } from '../../core/services/storage.service';
import { SyncLogService } from '../../core/services/sync-log.service';
import { I18nService } from '../../core/i18n/i18n.service';

@Component({
  selector: 'app-sync-status',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sync-wrap">
      <button
        type="button"
        class="sync-toggle"
        [class.error]="isError()"
        [class.offline]="isOffline()"
        [class.spinning]="isSyncing()"
        (click)="onClick()"
        [attr.aria-label]="ariaLabel()"
        [title]="ariaLabel()"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M4 12a8 8 0 0114-5.3M20 12a8 8 0 01-14 5.3M4 4v5h5M20 20v-5h-5"
          />
        </svg>
        @if (isError() || isOffline() || pending() > 0) {
          <span class="dot" [class.muted]="!isError()" aria-hidden="true"></span>
        }
      </button>

      @if (panelOpen()) {
        <div class="sync-panel" role="dialog" [attr.aria-label]="i18n.t('sync.dialogLabel')">
          @if (isError()) {
            <p class="panel-title error-title">{{ i18n.t('sync.failed') }}</p>
            <p class="panel-body">{{ storage.lastError() }}</p>
            <p class="panel-hint">{{ i18n.t('sync.stillSavedHint') }}</p>
            <button type="button" class="retry-btn" (click)="onRetry()">
              {{ isSyncing() ? i18n.t('sync.retrying') : i18n.t('sync.tryAgain') }}
            </button>
          } @else if (isSyncing()) {
            <p class="panel-title">{{ i18n.t('sync.syncing') }}</p>
            <p class="panel-body">{{ i18n.t('sync.pullingLatest') }}</p>
          } @else if (isOffline()) {
            <p class="panel-title">{{ i18n.t('sync.offline') }}</p>
            <p class="panel-body">{{ i18n.t('sync.offlineBody') }}</p>
            <button type="button" class="retry-btn" (click)="onRetry()">{{ i18n.t('sync.tryAgain') }}</button>
          } @else {
            <p class="panel-title">{{ i18n.t('sync.upToDate') }}</p>
            <p class="panel-body">{{ lastSyncedLabel() }}</p>
          }
          @if (pending() > 0) {
            <p class="panel-hint">{{ i18n.t('sync.pending', { n: pending() }) }}</p>
          }
          <p class="panel-hint">{{ lastSyncedLabel() }} · {{ storage.storageKind() === 'memory' ? i18n.t('sync.storageMemory') : i18n.t('sync.storageDevice') }}</p>
          <button type="button" class="diag-btn" (click)="copyLog()">{{ copied() ? i18n.t('sync.logCopied') : i18n.t('sync.copyLog') }}</button>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        position: relative;
      }
      .sync-wrap {
        position: relative;
        display: inline-flex;
      }
      .sync-toggle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: var(--touch-min);
        height: var(--touch-min);
        border-radius: var(--radius-md);
        color: var(--text-secondary);
        position: relative;
        transition: color var(--transition-fast), background var(--transition-fast);
      }
      .sync-toggle:hover {
        color: var(--text-primary);
        background: var(--bg-subtle);
      }
      .dot.muted {
        background: var(--color-amber);
      }
      .diag-btn {
        margin-top: var(--space-xs);
        font-size: var(--font-size-xs);
        color: var(--text-muted);
        text-decoration: underline;
      }
      .sync-toggle.error {
        color: var(--color-red);
      }
      .sync-toggle.spinning svg {
        animation: sync-spin 900ms linear infinite;
      }
      .dot {
        position: absolute;
        top: 8px;
        right: 8px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--color-red);
        border: 2px solid var(--bg-surface);
      }
      .sync-panel {
        position: absolute;
        top: calc(var(--touch-min) + 6px);
        right: 0;
        width: 260px;
        background: var(--bg-surface);
        border: 1px solid var(--bg-border);
        border-radius: var(--radius-md);
        box-shadow: var(--shadow-lg);
        padding: var(--space-md);
        z-index: 40;
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .panel-title {
        font-size: var(--font-size-sm);
        font-weight: 600;
        color: var(--text-primary);
      }
      .error-title {
        color: var(--color-red);
      }
      .panel-body {
        font-size: var(--font-size-sm);
        color: var(--text-secondary);
        line-height: 1.45;
      }
      .panel-hint {
        font-size: var(--font-size-xs);
        color: var(--text-muted);
        line-height: 1.45;
      }
      .retry-btn {
        align-self: flex-start;
        margin-top: var(--space-xs);
        height: 32px;
        padding: 0 var(--space-md);
        border-radius: var(--radius-md);
        border: 1px solid var(--color-red);
        background: transparent;
        color: var(--color-red);
        font-weight: 600;
        font-size: var(--font-size-sm);
      }
      .retry-btn:hover {
        background: var(--color-red);
        color: #ffffff;
      }
      @keyframes sync-spin {
        to {
          transform: rotate(360deg);
        }
      }
    `,
  ],
})
export class SyncStatusComponent {
  protected readonly storage = inject(StorageService);
  protected readonly i18n = inject(I18nService);

  private readonly syncLog = inject(SyncLogService);
  protected readonly panelOpen = signal(false);
  protected readonly copied = signal(false);
  readonly pending = this.storage.pendingCount;
  readonly isOffline = computed(() => this.storage.syncStatus() === 'offline');

  readonly isSyncing = computed(() => this.storage.syncStatus() === 'syncing');
  readonly isError = computed(() => this.storage.syncStatus() === 'error');

  readonly lastSyncedLabel = computed(() => {
    const at = this.storage.lastSyncedAt();
    if (!at) return this.i18n.t('sync.notSyncedYet');
    const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return this.i18n.t('sync.lastSynced', { time });
  });

  readonly ariaLabel = computed(() => {
    if (this.isError()) return this.i18n.t('sync.failedClickForDetails');
    if (this.isOffline()) return this.i18n.t('sync.offline');
    if (this.isSyncing()) return this.i18n.t('sync.syncing');
    return this.lastSyncedLabel();
  });

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('click', (event) => {
        if (!this.panelOpen()) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('app-sync-status')) return;
        this.panelOpen.set(false);
      });
    }
  }

  onClick(): void {
    if (this.isError() || this.isOffline()) {
      this.panelOpen.update((open) => !open);
      return;
    }
    if (this.panelOpen()) {
      this.panelOpen.set(false);
      return;
    }
    this.panelOpen.set(true);
    void this.storage.refresh();
  }

  onRetry(): void {
    void this.storage.refresh();
  }

  /** Copies the diagnostic log (events and counts only, no study content) for troubleshooting a sync on a phone. */
  async copyLog(): Promise<void> {
    const text = this.syncLog.asText({
      userAgent: navigator.userAgent,
      online: navigator.onLine,
      standalone: matchMedia('(display-mode: standalone)').matches,
      serviceWorker: !!navigator.serviceWorker?.controller,
      storage: this.storage.storageKind(),
      persisted: this.storage.storagePersisted(),
      bootSource: this.storage.bootSource(),
      pending: this.pending(),
      status: this.storage.syncStatus(),
    });
    try {
      await navigator.clipboard.writeText(text);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      console.info(text);
    }
  }
}
