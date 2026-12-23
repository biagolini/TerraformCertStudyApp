# DynamoDB schema

Four single-table-design tables, all partitioned per Cognito user (`pk = USER#{sub}`). Every item stores its payload as a single JSON string under a `data` attribute — the Lambda (`lambda/data/app.py`) never inspects or validates that JSON, it only routes by `sk` prefix (this is why adding a new field to a persisted shape is a frontend-only change: it just flows through unchanged). The frontend owns the `data` shape; this doc is the source of truth for it.

## Why four tables

Questions are the largest, most structured, and most actively-evolving entity (they carry the app's entire quiz/study content and may need independent scaling or GSIs later, e.g. querying by topic). Packs, scripts, chats, and settings are small, low-churn configuration that changes together and has no reason to scale independently. Quiz attempts are write-heavy in a different way (a single in-progress attempt can be overwritten many times per session, see below) and grow unboundedly over a user's lifetime, unlike config. Import drafts (below) are transient, job-scoped rows that need to churn freely (re-extract overwrites, TTL-expire) without touching either synced-state table — putting them in `data` would inflate that table's full-partition `Query` on every login, and putting them in `questions` would pollute the main question list and the app's full-dataset sync payload with items missing fields (`comment`, `generalComment`) a real `Question` always has. Splitting all four keeps each one simple and lets them evolve/scale independently.

## Table: `${project_prefix}-data` (general/config)

| pk | sk | `data` payload |
|----|----|-----------------|
| `USER#{sub}` | `SETTINGS` | `AppSettings` (theme, models, activePackId, languages, review/quiz defaults, workspace tab order, `noteDeletion`: what deleting a certification does to its notes, read by the data Lambda) |
| `USER#{sub}` | `PROFILE` | `StudentProfile` (identity, interests, per-certification track status, accommodation default, optional `studyGoal`: `certification` or `concurso`, unset = not chosen yet) — see `frontend/src/app/core/models/profile.model.ts` |
| `USER#{sub}` | `PACK#{id}` | `Pack`, i.e. a **certification** or a **concurso** (name, code, provider, level, domains, timing, pass mark, catalog id, color, export intros; optional `archivedAt` (epoch ms; set = archived and read-only, see `docs/backend.md`), optional `track`, unset = `certification`, and for a concurso `examBoard`, `agency`, `position`, `examDate`; see `docs/study-tracks.md`) — see `frontend/src/app/core/models/pack.model.ts` |
| `USER#{sub}` | `BANK#{id}` | `QuestionBank`, one practice exam of the certification (packId, author, version, sourceUrl, description; no separate name) — see `frontend/src/app/core/models/bank.model.ts` |
| `USER#{sub}` | `AUTHOR#{id}` | `BankAuthor`, who writes question banks (name, url, notes), shared by every certification. Banks keep the author's name as text; renaming or deleting an author rewrites those banks — see `frontend/src/app/core/models/author.model.ts` |
| `USER#{sub}` | `NOTE#{id}` | `Note` metadata (scope, title, tags, excerpt, wordCount); the body is in S3 (below). `scope` is `{ all, providers, packIds }` (where the note shows up); notes saved before it existed carry a `packId` instead, which the app ignores and drops on the next scope write — see `frontend/src/app/core/models/note.model.ts` |
| `USER#{sub}` | `SCRIPT#{id}` | `Script` (transcript summary, with `packId`) — see `frontend/src/app/core/models/script.model.ts` |
| `USER#{sub}` | `CHAT#{id}` | `ChatSession` (messages + summary, with `packId`) — see `frontend/src/app/core/models/chat.model.ts` |
| `USER#{sub}` | `IMPORTJOB#{id}` | Bulk exam-import job status (below) |

**Hierarchy.** A certification (`PACK#`) owns banks, notes, transcripts, chats, import jobs, questions and attempts, all linked by `packId` inside their JSON. `DELETE /data/packs/{id}` cascades to every one of them (and to the notes' S3 prefixes and the questions' images). A bank (`BANK#`) owns questions through `Question.bankId`; `DELETE /data/banks/{id}` cascades to its questions and their images.

**Note bodies** are not in DynamoDB: `GET`/`PUT /data/notes/{id}/content` read and write `notes/{sub}/{noteId}/document.md` in the assets bucket (1 MB cap), and note images live under `notes/{sub}/{noteId}/images/`, referenced in Markdown as `![alt](note/{noteId}/{filename})` and resolved by `GET /data/assets/presign`. This keeps long notes clear of the 400 KB item limit and out of the `GET /data` payload. The assets bucket is versioned, so every save of `document.md` keeps the previous body: `GET /data/notes/{id}/versions` lists them newest first and `GET /data/notes/{id}/versions/{versionId}` reads one (restoring is a normal content save of that text). The save route keeps the newest 250 versions and deletes older ones, because an S3 lifecycle rule can retain at most 100 noncurrent versions. Deleting a note removes every version.

Billing: `PAY_PER_REQUEST`. Keys: `pk` (S, hash), `sk` (S, range).

### `IMPORTJOB#{id}` shape

Tracks a [bulk exam import](./question-import-pipeline.md) across both pipeline phases — Phase 1 (structure extraction) through human review to Phase 2 (explanation generation). Unlike every other item in this table, **`processedCount`/`failedCount` are native top-level DynamoDB attributes, not fields inside the `data` JSON blob** — the extraction/explain Lambdas' concurrent Map iterations increment them with a genuinely atomic `UpdateItem ADD`, which isn't possible on a value trapped inside an opaque JSON string. `GET /data/imports*` merges them back into a flat object before returning it to the frontend. Both counters are reset to 0 each time a phase starts, so they always reflect only that phase's own run.

```ts
// `data` blob:
{
  id: string;
  packId: string;
  bankId: string;   // every promoted question lands in this bank; validated against packId at creation
  filename: string;
  status: 'AWAITING_UPLOAD' | 'UPLOADED' | 'EXTRACTING' | 'AWAITING_REVIEW'
        | 'GENERATING' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED';
  totalQuestions: number | null;    // null until import-preprocess finishes chunking (Phase 1)
  expectedQuestions?: number | null; // optional user-supplied hint from the upload form —
                        // shown back as a mismatch warning on the review screen if it
                        // differs from totalQuestions, never validated or enforced
  explainTotal?: number | null; // set when Phase 2 starts — how many drafts were
                        // approved for explanation generation (usually <= totalQuestions,
                        // since not every drafted question gets approved in one pass)
  createdAt: number;
  completedAt: number | null;
  error: string | null;
  modelId?: string;    // Bedrock model used for Phase 1 extraction — set on "Process",
                        // from the frontend's "Exam import model" setting
                        // (default us.amazon.nova-pro-v1:0); import-extract
                        // falls back to its own env var default if absent
  failures?: Array<{ index: number | null; error: string; preview: string | null }>;
                        // set by import-finalize — one entry per failed chunk/draft in
                        // the most recent phase run, `preview` is a short snippet of the
                        // source text so the user can locate the question in their
                        // original file (Phase 1 failures only — Phase 2 failures have no preview)
  // Exam-paper imports only (paperMode 'exam-paper', see question-import-pipeline.md):
  paperMode?: 'exam-paper';
  answerKeyUploads?: Array<{ filename: string; kind: 'preliminary' | 'final' | 'rectified'; uploadKey: string }>;
  paperFile?: string;     // 'source/{jobId}/paper.pdf', the stored paper
  paperVersion?: { booklet: string | null; type: number | null }; // read from the paper cover
  answerKey?: {
    keys: Array<{ kind; filename; fileKey: string; blocks: Array<{ code; name; type; page; answers: Record<number, string> }> }>;
    versions: Array<{ id: string; code: string | null; name: string | null; type: number | null }>;
    appliedVersion: string | null; // version id applied to the drafts
    warnings: string[];            // e.g. 'count-mismatch:49/50', 'version-not-found'
  };
}
// native top-level attributes (sibling to pk/sk/data):
processedCount: number; // atomic ADD from import-extract or import-explain
failedCount: number;    // atomic ADD from import-extract or import-explain
```

`UPLOADED` sits between `AWAITING_UPLOAD` and `EXTRACTING`: set by `POST /data/imports/{id}/confirm-upload` once the browser's presigned PUT resolves, and left alone until the user explicitly picks the file to process — see the [import pipeline doc](./question-import-pipeline.md)'s "Upload and processing are two separate, explicit steps".

**`AWAITING_REVIEW` is not purely a "Phase 1 just finished" marker.** `import-finalize` (shared by both phases, parameterized by `event["phase"]`) sets it whenever ANY successfully-extracted draft for the job is still unpromoted — including after a Phase 2 run where the user deliberately submitted fewer than every approved draft ("Process selected" instead of "Process all"), or where an explanation call failed. Both cases leave a draft with `extractStatus: 'SUCCEEDED'`/`promoted: false`, and the job stays revisitable via the review screen rather than being mislabeled `SUCCEEDED`/`PARTIAL` while work is still outstanding. `SUCCEEDED` only happens once no such draft remains.

## Table: `${project_prefix}-import-drafts`

| pk | sk | `data` payload |
|----|----|-----------------|
| `USER#{sub}` | `DRAFT#{jobId}#{index:04d}` | `ImportDraftQuestion` (below) |

Billing: `PAY_PER_REQUEST`. Keys: `pk` (S, hash), `sk` (S, range), zero-padded `index` so a job's drafts sort lexicographically with no GSI needed. `ttl` (14 days from creation) is enabled as the table's TTL attribute — matched to the `scratch/` S3 lifecycle rule's own 14-day window (see `aws_s3_assets.tf`), since a draft's `chunk` field points at those scratch keys for re-extraction and both must expire together.

One row per chunk, written by `lambda/import_extract` (Phase 1) — structure only, no explanation content yet:

```ts
interface ImportDraftQuestion {
  jobId: string;
  index: number;                 // chunk order — {jobId}-{index:03d} is the eventual Question id
  packId: string;
  extractStatus: 'SUCCEEDED' | 'FAILED';
  title: string | null;
  domain: string | null;
  stem: string | null;
  alternatives: { letter: string; text: string; isCorrect: boolean }[]; // no `comment` yet
  error: string | null;          // set when extractStatus is FAILED
  preview: string | null;        // short source snippet, same idea as IMPORTJOB#'s failures[].preview
  chunk: object;                 // the original import-preprocess chunk dict, verbatim — lets a
                                  // re-extract skip re-running import-preprocess entirely
  promoted: boolean;              // true once Phase 2 (import-explain) has written the final Question
  // native attribute (outside `data`): explainCalls: {callId, requestId, at, timeoutSeconds}[]
  // one entry per Phase 2 attempt, read by the review screen's "Show logs"
  reExtractCount: number;
  lastHint: string | null;       // most recent user-supplied re-extraction correction, if any
  createdAt: number;
  updatedAt: number;
}
```

`lambda/import_explain` (Phase 2) reads an approved draft, calls the AgentCore review agent, **copies** the result into a brand-new `Question` item using the same deterministic id (never updates a `Question` in place from a draft), then flips `promoted: true` on the draft via `UpdateItem` — the draft itself is not deleted (lets the review screen show "already generated" rows), TTL is the real cleanup. `DELETE /data/imports/{id}` additionally batch-deletes a job's `DRAFT#` rows as defense in depth on top of TTL.

## Table: `${project_prefix}-questions`

| pk | sk | `data` payload |
|----|----|-----------------|
| `USER#{sub}` | `QUESTION#{id}` | `Question` v2 (below) |

Billing: `PAY_PER_REQUEST`. Keys: `pk` (S, hash), `sk` (S, range). Same partitioning as the general table (still one `Query` per user on login), just a separate table.

### `Question` v2 shape

Replaces the v1 shape (a single free-text `review: string` Markdown blob). v2 is fully structured — no question content lives in an unparsed blob anymore, and there is no v1 fallback kept in the app.

```ts
export interface QuestionAlternative {
  letter: string;        // 'A', 'B', 'C'... — stable, matches how it reads in the UI
  text: string;          // alternative statement (inline markdown: **bold**/*italic*/![alt](key))
  isCorrect: boolean;
  comment: string;       // rationale for THIS alternative, correct or not — always present
                          // (inline markdown, same subset as `text`)
}

export interface QuestionMetadata {
  topics: string[];          // key concepts/themes this question tests
  relatedServices: string[]; // AWS/vendor services or products referenced (generic name — not AWS-only, other certs use this too)
}

export interface Question {
  id: string;
  packId: string;
  bankId: string;                   // the QuestionBank (source) inside the certification
  title: string;
  domain: string;
  stem: string;                     // scenario + question text (inline markdown: **bold**/*italic*/![alt](key))
  alternatives: QuestionAlternative[];
  metadata: QuestionMetadata;
  createdAt: number;
  updatedAt: number;
  starred?: boolean;   // persistent "revisit this later" flag — independent of
                        // any per-attempt quiz state; optional/absent = false
  generalComment?: string; // overall explanation for the question as a whole,
                        // distinct from any one alternative's own comment;
                        // shown alongside the alternatives' comments (review
                        // viewer) or gated behind the same reveal-after-
                        // answering state (quiz runner) — never before them
  correctedByUser?: boolean; // set by POST /data/questions/{id}/correction
                        // (the "Suggest correction" flow); absent = never corrected
  // Exam-paper imports only (absent on every other question):
  status?: 'valid' | 'annulled' | 'outdated' | 'answer-changed'; // absent = valid;
                        // annulled questions are left out of mock exams
  answerSource?: 'official-key' | 'student' | 'inferred'; // only the first two show as official
  disregarded?: 'outdated' | 'out-of-scope' | 'other'; // set by the student: the question does not
                        // count (left out of scores, new mock exams and, by default, exports); absent = counts
  source?: {
    paperFile?: string; paperPage?: number;        // 'source/{jobId}/paper.pdf' and 1-based page
    answerKeyFile?: string; answerKeyPage?: number; answerKeyKind?: 'preliminary' | 'final' | 'rectified';
    questionNumber?: number;                       // number of the question on the paper
  };
}
```

Whether a question is single- or multiple-answer is never stored as a flag — it's always derived from `alternatives.filter(a => a.isCorrect).length`.

**Source PDFs.** `source.paperFile` / `source.answerKeyFile` are 3-segment asset keys `source/{jobId}/{file}.pdf`, presigned by `GET /data/assets/presign` to `sources/{sub}/{jobId}/{file}` in the private assets bucket (no lifecycle expiry). They are deleted with the bank, the container, or an import job that never produced a question.

**Image references.** `![alt](key)` in `stem`/`text`/`comment` is a relative S3 key, always `{jobId}/{questionId}/{filename}` (3 segments — validated server-side on every read), resolved to a presigned GET URL at render time. `jobId` is the actual import job for bulk-imported images, or a freshly minted id standing in for both segments for a manually-attached image (see [import pipeline doc](./question-import-pipeline.md)) — the app never distinguishes the two once the reference is written into a question.

Example item (`data` attribute, pretty-printed):

```json
{
  "id": "0224d231-a07f-480e-b6fe-713ea2f46591",
  "packId": "4afdbcac-4f45-4eba-8652-a702cb8b17f1",
  "title": "Trusted Identity Propagation with IAM Identity Center",
  "domain": "AI Safety, Security, and Governance",
  "stem": "A developer is building a custom web application that calls Amazon Q Business on behalf of authenticated enterprise users...",
  "alternatives": [
    { "letter": "A", "text": "Federate directly with AssumeRoleWithSAML...", "isCorrect": false, "comment": "Produces a plain IAM role session with no sts:identity_context claim, so Amazon Q Business can't enforce per-user ACLs and CloudTrail only logs the shared role." },
    { "letter": "B", "text": "Exchange the JWT for an IAM Identity Center token via CreateTokenWithIAM, then AssumeRole with sts:identity_context...", "isCorrect": true, "comment": "This is trusted identity propagation end to end: the identity-enhanced role session lets Amazon Q Business apply per-user ACLs and CloudTrail auto-populates OnBehalfOf." }
  ],
  "metadata": {
    "topics": ["IAM Identity Center trusted token issuer", "Trusted Identity Propagation", "CreateTokenWithIAM"],
    "relatedServices": ["Amazon Q Business", "AWS IAM Identity Center", "AWS CloudTrail", "AWS STS"]
  },
  "createdAt": 1787956104368,
  "updatedAt": 1787956104368
}
```

### Where each field comes from

- `stem`, `alternatives[].text`, `alternatives[].isCorrect`, `alternatives[].comment`, `metadata.topics`: parsed deterministically from the Markdown a model streams back (or a manually pasted "ready-made" review) — see `frontend/src/app/core/utils/question-parse.util.ts`. The parser locates the four content sections (question / alternatives / correct / incorrect) **by position** (the last four `#`-headings in the document, in that order), not by matching specific heading text — this is what makes it tolerant of prompt/heading wording changing over time.
- `metadata.relatedServices`: a small, non-streaming Bedrock call over the parsed stem + alternatives (`question-enrichment.service.ts`, `extractRelatedServices`) — the same code path used both live (every new question) and by the one-time migration script.

## Table: `${project_prefix}-quiz-attempts`

| pk | sk | `data` payload |
|----|----|-----------------|
| `USER#{sub}` | `ATTEMPT#{examSlug}#{startedAt:013d}#{id}` | `QuizAttempt` (below). `examSlug` is the certification's pack id (it used to be a slug of the pack name, which broke when two certifications shared a name or one was renamed) |

Billing: `PAY_PER_REQUEST`. Keys: `pk` (S, hash), `sk` (S, range). The sk embeds `examSlug` + a zero-padded 13-digit `startedAt` + `id` so listing a user's attempts newest-first (`GET /data/attempts`, optionally filtered to one exam) is a cheap `begins_with` prefix `Query` with `ScanIndexForward: false` — no GSI needed. `examSlug`/`startedAt` are fixed once at quiz-start time and never change for the life of a session, so repeated `PUT /data/attempts/{id}` calls with the same triple overwrite the exact same item — **this is how one row serves both the in-progress autosave and the eventual finished record**; only the `status` field (and everything that changed since the last save) differs between calls.

### `QuizAttempt` shape — resumable in-progress + finished, one record

```ts
export type QuizAttemptStatus = 'IN_PROGRESS' | 'FINISHED';

export interface QuizAttemptAnswer {
  questionId: string;
  title: string;
  domain: string;
  selected: string[];
  correctLetters: string[];
  score: number;             // 0..1, fractional only under partial credit
  answeredAt?: number;       // epoch ms of the last selection change
  checked: boolean;          // instant-mode "Check answer" already clicked
  stemSnapshot: string;      // frozen at save time — highlight/strikethrough
  alternativesSnapshot: { letter: string; text: string; sourceLetter?: string }[];
                             // offsets are only valid against this exact frozen
                             // text; no `comment` text is ever frozen here (see
                             // resume caveat below). In the order shown: with
                             // "Shuffle answer options" (settings.shuffleAlternatives)
                             // `letter` is the letter shown — the one `selected`,
                             // `correctLetters` and annotations use — and
                             // `sourceLetter` the question's own letter.
  highlights: Partial<Record<string, TextRange[]>>;  // keyed by 'stem' or a letter
  strikethroughs: Partial<Record<string, TextRange[]>>;
  note: string;
  timeSpentSeconds: number;
  markedForReview: boolean;
  tutor?: { role: 'user' | 'assistant'; content: string; at: number }[]; // AI tutor Q&A about this question
  scoreOverride?: 'correct' | 'incorrect' | 'unanswered'; // set when the question was fixed with "Suggest
                        // correction" during the attempt; wins over grading by letters
  excluded?: boolean;   // the student disregarded the question during the attempt:
                        // left out of totalScore and maxScore
  feedback?: {          // the student's self-assessment, absent when nothing was marked
    confidence?: 'sure' | 'doubt' | 'guess';
    doubtLetters?: string[];  // with 'doubt': other letters hesitated over, as shown
    causes?: ('unknownConcept' | 'couldNotApply' | 'confusedConcepts' | 'detailSlip' | 'trickUnderstood' | 'rushed')[];
    exportDecision?: 'include' | 'exclude';  // overrides the Export filters
  };
}

export interface QuizAttempt {
  id: string;
  status: QuizAttemptStatus;
  packId: string;            // the specific pack — examSlug/examName alone can't
                              // distinguish two packs sharing one exam name
  examSlug: string;          // slugify(pack.name) — the sk grouping key
  examName: string;
  scope: QuizScope;
  mode: QuizMode;
  partialCredit: boolean;
  settings: QuizSettings;    // full snapshot, needed to reconstruct the session on resume
  answers: QuizAttemptAnswer[];
  currentIndex: number;      // which question the runner reopens on
  totalScore: number;        // always computed from `answers` as-is — "score so
  maxScore: number;          // far" while IN_PROGRESS, final once FINISHED —
  scorePercent: number;      // never optional, so readers don't need null-guards
  startedAt: number;
  finishedAt?: number;       // only present once status is FINISHED
  timeLimitReachedAt?: number; // epoch ms — set once if the exam clock ever hit zero
  passingScorePercent?: number; // pass mark snapshot, so the verdict survives edits to the certification
  bankIds?: string[];           // banks the questions were drawn from (empty = all)
}
```

- **Legacy rows** saved before `status` existed have no `status` field at all (full-JSON-passthrough backend, so old items are simply missing new keys) — the frontend treats a missing status as `FINISHED`, since they can only ever have been finished attempts.
- **Resume caveat**: `alternativesSnapshot` never carries each alternative's rationale (`comment`) text — only `letter`+`text`. Resuming normally reconstructs questions from the live `Question` rows (full fidelity, including comments), falling back to this frozen snapshot only if the live question was deleted since the attempt was saved — in that rare fallback path, an already-checked question's rationale is not shown. This is an accepted, documented degradation, not a bug.
- **Delete**: `DELETE /data/attempts/{id}?examSlug=&startedAt=` discards a session (the setup screen's "Discard" on an in-progress attempt, and the trash button in Quiz history and Performance for a finished one). Both query params are required and must be exact — they're how the Lambda reconstructs the sk to delete, since DynamoDB deletes are by full key, not by an arbitrary attribute filter.
- **Several open sessions**: a user may keep up to `MAX_IN_PROGRESS_ATTEMPTS` (5, in `quiz-attempt.model.ts`) `IN_PROGRESS` attempts at once, including several of the same exam, and switch between them with the runner's "Save and exit" (`QuizService.leave()`). Nothing in the key design needed to change for this, since every attempt already has its own sk; the limit is enforced client-side at quiz start. Because the list `Query` is eventually consistent, `QuizAttemptsService` lays this device's own latest writes over the fetched list, so a session the user just left never shows up stale or missing on the setup screen.

## Related docs

- [Question ingestion pipeline](./question-ingestion.md) — how `stem`/`alternatives`/`metadata` get produced for a single pasted question
- [Bulk exam import pipeline](./question-import-pipeline.md) — how the same `Question` shape gets produced in bulk from an uploaded exam file, and the `IMPORTJOB#` lifecycle
- [Backend documentation](./backend.md)
- [Architecture overview](./architecture.md)
