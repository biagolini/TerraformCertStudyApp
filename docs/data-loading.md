# Data loading

How the Angular app gets the student's data from the backend, when it asks again, and what an archived certification leaves out. The code is `StorageService` (`frontend/src/app/core/services/storage.service.ts`) and the data Lambda's `get_all` / `get_archived_content` (`backend/infrastructure/lambda/data/app.py`).

## The model: one dataset in memory, per-item writes

When the app opens, it downloads the student's dataset once and keeps it in memory as signals: certifications (`packs`), banks, authors, questions, notes (metadata only), transcripts, chats, settings and profile. Every screen reads from those signals, so moving between Home and a certification's tabs does not call the server.

Writes go the other way, one item at a time: a save diffs the new array against the previous one and sends one `PUT /data/<kind>/<id>` per changed item, debounced 500 ms (see `docs/frontend.md`, "Data Sync"). Mock-exam attempts, note bodies, note versions, import jobs and drafts are not part of the dataset; each has its own route, called when its screen needs it.

## `GET /data`: a presigned snapshot, not a body

A buffered Lambda response is capped at 6 MB, a hard limit that cannot be raised, and the questions alone outgrew it (one account reached 6.7 MB of JSON). So `GET /data` does not return the dataset in its body:

1. The data Lambda reads the user's partition of the general table and the questions table, and builds the dataset.
2. It writes it gzip-compressed to the snapshots bucket, at `snapshots/{sub}/data.json.gz`, with `Content-Encoding: gzip`.
3. It answers `{url, etag}`: a presigned GET valid for 5 minutes, and a hash of the serialized dataset.
4. The browser downloads the URL straight from S3. `Content-Encoding: gzip` makes the browser decompress it on its own (6.7 MB of JSON travels as about 1.5 MB).

The snapshots bucket (`aws_s3_snapshots.tf`) is private and separate from the assets bucket: it has no versioning, no EventBridge events and no AWS Backup, and a lifecycle rule deletes every object after 1 day, so an idle account keeps no copy of its data there. The key comes from the Cognito `sub` in the token, never from the request.

## When the app asks again

`StorageService.refresh()` repeats `GET /data`. It runs:

- when the tab becomes visible again, at most once every 20 seconds (so a change made on another device shows up);
- from the sync pill and Settings, "Sync now";
- when an import job finishes, and after promoting drafts (their questions were written by backend Lambdas, not by this app);
- when the server refuses a write because the certification is archived (the refused local edit is replaced by the server copy);
- after archiving or unarchiving a certification (see below).

Before each refresh, pending debounced writes are sent (`flushPendingSync`), so a pull never drops an unsaved edit.

**Unchanged data is not downloaded again.** A refresh sends `?since=<etag>` from the last pull. When the dataset hashes the same, the Lambda answers `{unchanged: true}` without writing to S3, and the browser downloads nothing. The app only sends `since` while its signals still hold exactly what the last pull applied (it compares the signal values by reference). After any local change it asks without `since`, so an edit the server refused is still replaced by the server copy.

## Archived certifications: what is left out

Archiving a certification means the student no longer studies it, so its bulk content stops being loaded:

| Content | Archived certification |
|---|---|
| The certification itself, its banks, transcripts and chats | Loaded (small, and Home and the workspace need them) |
| Its questions | Left out |
| Notes shown only in archived certifications | Left out |
| Notes shared with an active certification, a provider, or all certifications | Loaded |
| Mock-exam attempts | Unchanged (they are never part of `GET /data`) |

A note is left out only when every certification it is linked to is archived. Links to deleted certifications are ignored, and a note with no remaining link behaves as shared with all certifications, so it is always loaded. This mirrors `resolveScope` in `note-scope.util.ts`, implemented on the server as `_archived_only_note_packs`.

The payload carries what was left out as counts: `archivedQuestionCounts` and `archivedNoteCounts` per certification, and `archivedNoteTotal`. Home adds them to each card, so an archived certification still shows how many questions and notes it holds.

**Archiving and unarchiving.** `PacksService.setArchived` sends pending edits, writes `archivedAt` (or clears it), sends that write, then calls `refresh()`. After archiving, the next dataset no longer has the certification's questions and exclusive notes, so they leave memory. After unarchiving, they come back. The "Unarchive" button (Home card dialog, and the notice in the archived workspace) is the control for that.

An archived workspace still opens by URL, read-only, without its questions or exclusive notes until it is unarchived. Mock exams and the Export page draw from the loaded questions, so they never include an archived certification.

**Backup.** The backup must stay complete, so `BackupService` calls `StorageService.fetchArchived(packId?)` whenever the scope holds archived content (`hasArchivedContent`). That is `GET /data/archived[?packId=]`, which returns `{questions, notes}` through the same snapshot mechanism (`snapshots/{sub}/archived.json.gz`). The result goes only into the backup file and is never kept in the app's state. The Backup page's counts add the server's archived counts, so they match the file.

## Limits and trade-offs

- The data Lambda still reads every question on each `GET /data` (it has to, to hash and count them). On one account with 1,600 questions this takes about 4.5 s of a 30 s timeout. Raising the Lambda's memory (more CPU) is the first lever if it grows.
- Only questions and exclusive notes are left out for an archived certification. Its banks, transcripts and chats are small and still load.
- Concurrent edits to the same item are last-write-wins; refreshing does not merge.
