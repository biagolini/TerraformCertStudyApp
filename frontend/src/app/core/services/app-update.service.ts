import { Injectable, inject } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { SyncLogService } from './sync-log.service';

/** Minimum time between update checks when the app returns to the foreground. */
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Service worker lifecycle. The worker keeps the whole app shell (HTML, JS,
 * CSS, icons, the catalog index) on the device, so the app opens with no
 * network; this service only checks for a newer deploy and logs what happened.
 *
 * A new version is downloaded in the background and used from the next app
 * start, never swapped under an open page. A home-screen app on iOS can stay
 * suspended for days, so the check also runs when it comes back to the
 * foreground, not only at startup.
 */
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly updates = inject(SwUpdate);
  private readonly log = inject(SyncLogService);
  private lastCheck = 0;

  start(): void {
    if (!this.updates.isEnabled) return;
    this.updates.versionUpdates.subscribe((event) => {
      if (event.type === 'VERSION_READY') this.log.log('sw_update', { state: 'ready_on_next_start' });
      if (event.type === 'VERSION_INSTALLATION_FAILED') this.log.log('sw_update', { state: 'install_failed', message: event.error });
      if (event.type === 'NO_NEW_VERSION_DETECTED') this.log.log('sw_ready');
    });
    // The cached version can no longer be served (some of its files were
    // evicted): the only way out is a reload, which fetches the current one.
    this.updates.unrecoverable.subscribe((event) => {
      this.log.log('sw_unrecoverable', { reason: event.reason });
      if (navigator.onLine) document.location.reload();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.check();
    });
    this.check();
  }

  private check(): void {
    if (!navigator.onLine || Date.now() - this.lastCheck < CHECK_INTERVAL_MS) return;
    this.lastCheck = Date.now();
    this.updates.checkForUpdate().catch(() => {});
  }
}
