---
name: notes-bulk-sync
description: Update or create many Studium study notes at once from a folder of Markdown files (for example notes exported, revised by an external AI and handed back), directly through the deployed data Lambda. Use when the user asks to upload, replace or sync a batch of note files for a user, rather than one note through the app.
---

# Bulk-syncing study notes from a folder

The app replaces one note at a time ("Replace with .md"). For a whole folder, call the data Lambda's own routes, so every rule the app relies on still applies: versioning and the 250-version pruning, scope validation, archived-certification checks. Never write the S3 body or the DynamoDB row directly.

## Before writing anything

1. List the folder (`*.md` plus its `img/` folder) and report the count.
2. Resolve the user: Cognito `list-users` with `email = "<email>"` on the project's user pool gives the `sub`. Never put the real email, sub, pool id or profile in the repo.
3. Read the current notes through `GET /data` (snapshot URL, gzip) and every body through `GET /data/notes/{id}/content`. Save them under `.temp/` (gitignored) before changing anything.
4. Match files to notes. The export names a file `slugify(title).md`, so match on the slug first. For files with no slug match, compare their content with the notes that have no file (a note may have been renamed, or exported under an English name); confirm a match only on a high similarity, and list every pairing in the report. A file still unmatched is a new note.
5. Images: in the files they are `img/<name>`. Point each one back at the image the note already stores, the same way `restoreStoredImagePaths` does in `features/notes/note-export.ts` (exact export name, then the name without the 8-hex upload prefix and the `-2` numbering). Stop and ask if any link has no stored image; new notes must not reference `img/` at all.
6. Do a dry run that prints: updates, creates, unchanged bodies, scope or title changes. Only then apply.

## Calling the Lambda

API Gateway's Cognito authorizer already validated the token in normal use, so the data Lambda only decodes the JWT payload for `sub`. Invoke it directly (`aws lambda invoke`) with an API Gateway proxy event whose `Authorization: Bearer <header>.<payload>.x` carries `{"sub": "<sub>"}`. Routes:

- Update: `PUT /data/notes/{id}/content` with `{"markdown": ...}` (skip it when the body is identical, so no empty version is created), then `PUT /data/notes/{id}` with the metadata: keep `id`, `title`, `tags`, `createdAt`; set `scope`, `excerpt` (same rule as `noteExcerpt`, 240 chars), `wordCount`, `updatedAt`.
- Create: `PUT /data/notes/{id}` first (the content route requires the row), with a new UUID, the scope, a title in the style of the existing ones, `tags: []`, `createdAt`; then the content.
- Scope "every AWS certification" is `{"all": false, "providers": ["aws"], "packIds": []}`.

## After

- Re-read `GET /data` and check the note count, every scope, and that no body still contains `](img/`.
- Tell the user to reload any open tab before editing: an open app holds the old copy in memory, and writes are last-write-wins.
- Delete the temporary scripts; keep the `.temp/` backup and say where it is.
