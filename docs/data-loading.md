# Data loading and offline use

How the app gets the student's data, keeps it on the device, works without a connection and syncs with the backend. The code is `StorageService` (`frontend/src/app/core/services/storage.service.ts`), with `local-db.ts`, `sync-log.service.ts`, `app-update.service.ts` and `core/utils/offline-sync.util.ts` next to it, and the data Lambda's `get_all` / `get_archived_content` (`backend/infrastructure/lambda/data/app.py`).

## The model: offline-first

The device copy is the source of reads and writes while the app is in use; the AWS backend (API Gateway, Lambda, DynamoDB) is where it is synced and kept centrally. Connectivity is an extra capability, never a requirement to open the app:

- **App shell**: the Angular service worker (`ngsw-config.json`) keeps `index.html`, every JS and CSS bundle, the manifest, the icons and the catalog index on the device. The app opens from it with no network, also as an iPhone home-screen app.
- **Data**: the last dataset is stored in IndexedDB, one record per collection (`kv` store), and read at boot before any network call.
- **Writes**: every change lands in memory (signals), in a durable **outbox** (IndexedDB) at once, and in the stored dataset (debounced 0.8 s). The outbox is pushed to the API whenever it can be.
- **Sync**: push the whole outbox, then pull `GET /data`, apply it, store it. A pull never runs while writes are pending, so it can never overwrite an edit the server has not seen.

Everything stored on the device is keyed by the Cognito `sub`, so two accounts on one device never see each other's data.

## Boot sequence

Deterministic, and nothing on it waits on the network when a local copy exists:

1. `AuthService.restoreSession` reads the session amazon-cognito-identity-js keeps in localStorage (`readStoredIdentity`): who is signed in, and whether the id token is still valid. No Cognito call. The route guards (`authGuard`, `loginGuard`) also decide from the stored session only.
2. `StorageService.initialize({ sub, token })` opens IndexedDB (4 s timeout; if it cannot open, a memory store is used and `storage_unavailable` is logged), asks for persistent storage (`navigator.storage.persist`, where supported), and attaches the diagnostic log.
3. It loads the pending outbox and the stored snapshot, lays the outbox over the snapshot (`overlayOutbox`, so an edit whose snapshot write was lost when the tab died is still there), fills the signals and sets `ready`. Every service (packs, questions, notes, settings...) fills itself from these signals, so the UI shows the data now. `boot_local_data` is logged with counts.
4. The sync starts in the background. The token is refreshed there (`getValidToken`, background mode, 15 s timeout): offline it just fails and the app stays usable; a session Cognito really rejects (refresh token revoked or expired) is cleared and the user is sent to `/login`.
5. First run on a device (no local copy): the app waits for the first download, at most 20 s, and then shows itself anyway (empty, with the sync state), never a blank screen.

## Sync

`StorageService.refresh()` is single-flight: a call while a sync runs waits for that sync instead of being dropped. It runs:

- at boot;
- when the app comes back to the foreground (`visibilitychange`, at most every 20 s while up to date, always after a failed sync);
- when the browser reports `online`;
- on a timer after a failed sync (15 s, 30 s, 1 min, 2 min, then every 5 min while the app is open), because iOS does not always fire `online` and has no Background Sync;
- from "Sync now" (Settings) and the sync pill.

Steps:

1. **Push** (`drainOutbox`): entries are sent oldest first. One entry per item (`kind:id`): a later edit of the same item replaces the earlier body but keeps its place in line, so a note's metadata row is still sent before its body. Answers decide what happens (`classifyPushStatus`): accepted or a DELETE of something already gone, removed; offline, timeout, 401/403/408/429 or 5xx, the drain stops and the entry stays; any other 4xx (the API refused the write itself), the entry is dropped and `push_rejected` is logged, so one bad write cannot block every later one. A 409 for an archived certification shows the archived notice and pulls the server copy again. An entry edited again while it was being sent is not removed when the send succeeds (`rev`).
2. **Pull** (only when the outbox is empty): `GET /data` answers with a presigned S3 URL to a gzip snapshot (see below), downloaded with a 2 min timeout. Edits made during the download are laid over it before it is applied.
3. **Apply and store**: the signals are replaced (every service and view updates at once, no restart), the snapshot is written to IndexedDB, `ready` is set, and only then the state becomes `idle` ("Up to date"). A failure at any step leaves `error` or `offline` instead; success is never reported early.

Idempotency: every write is a full-object PUT or a DELETE by id, and ids are client-generated UUIDs, so resending an entry after an interruption never duplicates a record. Concurrent edits of the same item on two devices are last-write-wins, as before.

What goes through the outbox: every collection edit (certifications, banks, authors, questions, notes metadata, transcripts, chats), settings, profile, deletes, question updates and corrections saved through `updateQuestion`, mock-exam attempts (`saveAttempt`, also stored in the `attempts` store so `listAttempts` works offline) and note bodies (`saveNoteBody`, also stored in `noteBodies`).

### `GET /data`: a presigned snapshot, not a body

A buffered Lambda response is capped at 6 MB, a hard limit, and the questions alone outgrew it. The data Lambda writes the dataset gzip-compressed to the snapshots bucket (`snapshots/{sub}/data.json.gz`, `Content-Encoding: gzip`, so the browser decompresses it on its own) and answers `{url, etag}` with a 5-minute presigned GET. The bucket (`aws_s3_snapshots.tf`) is private, unversioned, outside AWS Backup, and expires objects after a day. A refresh sends `?since=<etag>`; when the dataset hashes the same the Lambda answers `{unchanged: true}` and nothing is downloaded. `since` is only sent while the signals still hold exactly what the last pull applied.

## Note bodies

Bodies are not in `GET /data`. `NotesService.loadBody` reads memory, then the network (stored in `noteBodies`), and falls back to the device copy offline; a body changed on another device is fetched again (compared by the note's `updatedAt`). After every sync, every missing or outdated body is downloaded in the background, three at a time, so notes can be read offline. Saving a body stores it on the device and queues it. Version history, image upload and AI features need the network.

## Archived certifications

Archiving a certification stops loading its bulk content:

| Content | Archived certification |
|---|---|
| The certification itself, its banks, transcripts and chats | Loaded |
| Its questions | Left out |
| Notes shown only in archived certifications | Left out |
| Notes shared with an active certification, a provider, or all certifications | Loaded |
| Mock-exam attempts | Unchanged (never part of `GET /data`) |

A note is left out only when every certification it is linked to is archived (links to deleted certifications are ignored; a note with no remaining link counts as shared with all), mirroring `resolveScope` (`_archived_only_note_packs` on the server). The counts travel as `archivedQuestionCounts`, `archivedNoteCounts` and `archivedNoteTotal`, for Home's cards. `PacksService.setArchived` pushes pending writes, writes `archivedAt`, and calls `refresh()`: archiving drops the content from memory and the device, unarchiving brings it back. The backup fetches it on demand (`GET /data/archived[?packId=]`, same snapshot mechanism, never kept in state).

## Service worker and deploy

- `provideServiceWorker('ngsw-worker.js')` registers at most 5 s after start (`registerWhenStable:5000`), so even a short first visit installs it. The app shell is prefetched; images, the catalog files and the Google Fonts stylesheet are cached on first use. API and S3 calls are not cached by the worker.
- `AppUpdateService` checks for a new deploy at start and when the app returns to the foreground (at most every 30 min). A new version is downloaded in the background and used from the next start, never swapped under an open page. An `unrecoverable` worker state reloads the page.
- The Inter stylesheet loads without blocking the first paint (`media="print" onload`): offline or on a captive portal a render-blocking request to Google Fonts could leave the page blank.
- `deploy_frontend.sh`: only content-hashed files (`*-XXXXXXXX.js/css`, `media/`) are cached for a year; `ngsw.json`, `ngsw-worker.js`, the manifest, icons and the catalog are `no-cache`, and `index.html` `no-store`. An immutable `ngsw.json` would keep phones on an old version.
- `manifest.webmanifest` makes the app installable on Android and desktop; iOS uses the `apple-touch-icon` and "Add to Home Screen".

## Diagnostics

`SyncLogService` keeps the last 300 events in memory and IndexedDB, printed as `[sync] <event>` in the console: `boot_local_data`, `boot_no_local_data`, `storage_unavailable`, `storage_persisted`, `sync_start`, `sync_ok`, `sync_unchanged`, `sync_interrupted` (with stage `push` or `pull`), `push_ok`, `push_rejected`, `download_error`, `decode_error`, `persist_error`, `state_apply_error`, `sw_update`, `sw_unrecoverable`, `online`, `offline`. Details are counts, statuses and error messages only, never titles, note text, questions or emails. The sync pill (in the workspace header) shows Up to date / Syncing / Offline / Failed, the number of pending changes, whether data is stored on the device, and "Copy diagnostic log", which copies the log plus the browser, standalone mode, service worker and storage state: the way to see what happened on an iPhone.

## Tests

- `core/utils/offline-sync.util.spec.ts`: outbox coalescing and order, overlay, response classification.
- `core/services/storage-offline.spec.ts`: one in-memory device store across app restarts, with fetch as the network: first start online, start in airplane mode, offline edits and answers surviving a killed tab and syncing later, an interrupted sync keeping its writes and not reporting success, a failed first download followed by a manual sync showing the data without a restart, changes from another device.
- `frontend/e2e/offline/`: the production build with the service worker, in WebKit (Safari's engine) and Chromium, against a local mock API, airplane mode included. See its README.

On a real iPhone, check once after a deploy: open the app online (from the home screen), wait a few seconds, turn on airplane mode, close it from the app switcher, open it again, answer a question, close it, turn airplane mode off, open it, and confirm the sync pill reaches "Up to date" with no pending changes.

## iOS limitations

- **7-day cleanup in Safari tabs**: Safari deletes script-written storage (IndexedDB, and localStorage with the Cognito session) of a site not used for 7 days. A home-screen web app is exempt. Use the app from the home screen; in a Safari tab, a long break means a new sign-in and a fresh download.
- **First visit needs the network**: the service worker and the data arrive on the first online visit. Open the app online once on each device before relying on it offline.
- **No Background Sync**: iOS does not sync while the app is closed. Pending writes are pushed the next time the app is open with a connection (start, foreground, `online`, retry timer).
- **Sign-in needs the network**: a new sign-in, or a session Cognito rejects, cannot be completed offline; an existing session keeps working offline indefinitely and its token is refreshed on the next connection.
- **Images**: question and note images are presigned S3 URLs that change on every request, so they are not cached and show as unavailable offline. Text, answers and notes work.
- **Persistent storage**: `navigator.storage.persist()` is requested; the log records the answer. Safari may still evict storage under severe pressure.
- **Online-only features**: AI reviews, tutor, chat, translation, imports, version history, image upload, the Costs page and the backup download need a connection and say so when they fail.

## Upgrading from the previous version

No manual step. The previous version kept data only in memory, so there is nothing to migrate: the first start of this version online downloads the dataset as before and stores it, and from then on the device copy is used. The local database is versioned (`studium`, version 1) for future schema changes.
