# Bulk exam import pipeline

How a whole practice exam file (PDF, Markdown, HTML, or a ZIP bundling Markdown/HTML with an image folder) becomes many structured `Question` records (see [DynamoDB schema](./dynamodb-schema.md)) without the user adding them one at a time. Unlike the single-question [ingestion pipeline](./question-ingestion.md) — which is deterministic parsing plus one small AI enrichment call — this pipeline asks a vision-capable model to do the whole structural extraction per question, because the source material is too messy and visually-coded (see "Why vision, not a parser" below) for a fixed rule to handle reliably.

## Why two phases, with a human review step between them

The pipeline used to do structure extraction and AI explanation generation back-to-back in one Bedrock+AgentCore round trip per question, writing a final `Question` straight to the database. That meant an extraction error (a misread correct answer, a truncated multi-paragraph stem) was only discoverable *after* the more expensive explanation step had already run on the bad data, and after the question was already sitting in the real question list — with no way to fix just that one question without re-running the whole import. The pipeline now splits into two independently-triggerable phases with a review screen in between:

- **Phase 1 — structure extraction** (`import-preprocess` → `import-extract`, Step Functions `study-import-exam`): reads the source file, chunks it, and extracts stem/alternatives/domain per question — no explanation yet. Writes one **draft** row per chunk (see [DynamoDB schema](./dynamodb-schema.md)'s `import-drafts` table) instead of a final `Question`.
- **Review** (`features/import-review`): the user sees every extracted draft, ticks the ones that look right, re-extracts (optionally with a correction hint) the ones that don't, then submits some or all of them.
- **Phase 2 — explanation generation** (`import-explain`, Step Functions `study-import-exam-explain`): reads each approved draft, calls the AgentCore review agent, writes the final `Question`, and flips the draft's `promoted` flag.

Both phases keep the same Map-based, per-item-fault-isolated shape the original single-phase pipeline had — this is a seam inserted into an existing design, not a rebuild.

## Why an async pipeline

A single exam file can contain 75+ questions spread over hundreds of pages. Extracting or explaining all of them means one Bedrock/AgentCore call per question, which can take minutes in total — too slow for a synchronous HTTP request, and too much work to safely fit inside one Lambda's execution ceiling as files grow. Each phase is its own **Step Functions Standard workflow** with a **Map state** fanning out one call per item, with retries and per-item failure isolation built in.

## Upload, processing, review, and generation are separate, explicit steps

A "simulado" can be more than one file (e.g. several PDFs), so every step is deliberately decoupled: uploading a file only gets it onto S3 and marks it ready; processing it only extracts structure; nothing is sent for explanation until the user reviews and submits it. This also means a page reload never has to guess whether a half-finished step is still "active" — an early version of this feature auto-resumed polling for any non-terminal job on load, which meant a job that never got its upload confirmed (e.g. a network drop) stayed stuck forever and kept reappearing as if it were in progress.

0. **Choose the target.** The import hub (`/exam/:packId/import`) asks for the author and the practice exam (bank) first, creating either when missing, then opens `/exam/:packId/import/:bankId`. Every file uploaded on that page goes into that one bank, so the same file can't silently land in two different banks; picking a file whose name was already imported (here or into another bank) shows a warning. The hub also lists every import of the certification grouped by bank.
1. **Create + upload.** Frontend calls `POST /data/imports` with `{packId, filename, expectedQuestions?}`. The backend (`lambda/data/app.py`) validates the pack belongs to the caller, creates an `IMPORTJOB#{jobId}` record (`status: AWAITING_UPLOAD`) in the general `study-data` table, and returns a presigned S3 PUT URL for `uploads/{sub}/{jobId}/{filename}` in the private `study-assets-<account_id>` bucket. `expectedQuestions` is an optional soft hint — never validated, just shown back as a mismatch warning on the review screen. The frontend `PUT`s the raw file straight to S3 via `XMLHttpRequest` (tracking real upload progress), bypassing API Gateway's ~10MB payload limit entirely — large PDFs wouldn't fit through it.
2. **Confirm.** Once the PUT resolves, the frontend calls `POST /data/imports/{id}/confirm-upload`, which flips the job to `status: UPLOADED`. The file now shows up in the "Ready to process" list — nothing else happens automatically.
3. **Process (Phase 1).** The user selects one or more `UPLOADED` files and clicks "Process selected". The frontend calls `POST /data/imports/{id}/process` once per selected job. That handler resets the job's counters, sets `status: EXTRACTING`, and calls `states:StartExecution` on `study-import-exam` directly — with an input shaped exactly like the S3 event `import-preprocess` originally expected (`{"detail": {"bucket": {"name": ...}, "object": {"key": ...}}}`), so that Lambda needed no changes when the trigger moved from an automatic S3 event to an explicit API call. Retrying a previously `FAILED` job (one that never produced any drafts) reuses this same endpoint.
4. **Review.** Once Phase 1 finishes, the job lands on `status: AWAITING_REVIEW` and a "Review N questions" link takes the user to `features/import-review` (`/exam/:packId/import/:bankId/:jobId`). Each draft shows its extracted stem/alternatives/domain with a checkbox; a per-row re-extract button re-runs Phase 1's extraction Lambda directly for just that one chunk, optionally with a typed correction hint.
5. **Generate explanations (Phase 2).** The user clicks "Process selected (N)" (just the checked drafts) or "Process all (M)" (every successfully-extracted, not-yet-explained draft). The frontend calls `POST /data/imports/{id}/generate-explanations` with the chosen draft indices (or none, meaning "all"). That handler resets the job's counters, sets `status: GENERATING`, `explainTotal`, and starts `study-import-exam-explain`.

## Phase 1 — structure extraction

### 1. `import-preprocess` — chunk the file (no AI)

Reads the uploaded file and splits it into one **chunk per question**, using dumb boundary detection only:

- **ZIP** — extracts the bundled `.md` or `.html`/`.htm` file plus any image files anywhere in the archive, uploads each image to `scratch/{jobId}/raw/img/{basename}`, and splits on numbered Markdown headings (`#### 1. Question`, tolerating the ground truth's 3x-repeated headings per question) or, for HTML, on each `<span>Pergunta N</span>` / `<span>Question N</span>` anchor (the same per-question status header a browser-saved quiz-results page renders — the same "Pergunta N"/"Question N" convention the PDF path already relies on). The HTML branch strips `<script>`/`<style>` first, converts `<img src>` tags to the same `![]()` syntax the Markdown path uses, and inserts line breaks at block-tag boundaries (`</p>`, `</div>`, `</li>`, `<br>`) so adjacent alternatives don't run together into one wall of text — both paths converge on the same `kind: "markdown"` chunk shape, so `import-extract` doesn't need to know which source format produced it.
- **Markdown** (no ZIP) — same splitter, no images (a bare `.md` upload has nowhere to source external image files from).
- **PDF** — opens with PyMuPDF, searches each page's text for `Pergunta N` / `Question N`, and rasterizes every page in that question's range to `scratch/{jobId}/pages/{pageNum}.png` at 150 DPI.

Chunking deliberately does **not** try to exclude unrelated content (e.g. a full page of an unrelated linked article interleaved between two questions in a browser-printed PDF export) — that's left to the extraction model in step 2, since telling "this is the question" from "this is supplementary reference content" often requires actually reading it.

Sets the job's `status` to `EXTRACTING` and `totalQuestions` to the chunk count.

### 2. `import-extract` — one Bedrock call per chunk (the Map state)

For each chunk, one **non-streaming** `bedrock-runtime.converse()` call with a **forced tool call** (`toolChoice: {tool: {name: "emit_question"}}`) — the model has no choice but to return a structure-only JSON object directly (stem, alternatives, domain, title — no explanation content). This Lambda is invoked two ways: once per chunk from the Phase 1 Map, and directly (single-shot, asynchronous `Event` invoke, Lambda retries off) by `lambda/data/app.py`'s per-question re-extract route — the same code path handles both, since it's already a complete, self-contained single-chunk unit of work. The re-extract route is asynchronous because API Gateway's REST integration timeout is a hard 29 s, while a vision call on a question with images can take minutes. The Bedrock client uses a 120 s read timeout (botocore's default of 60 s failed questions with two images on Nova Pro with "Read timeout on endpoint URL") and retries a timed-out call once.

**Re-extraction with a hint.** The review screen's re-extract action can carry an optional `hint` string — a human correction ("the correct answer is C, not B", "the stem continues after the diagram reference"). It's appended to the prompt as an authoritative correction and threads straight through to the same extraction call; the resulting draft overwrites the same `DRAFT#{jobId}#{index}` row (same id convention as the original pipeline's idempotent retries), never creates a duplicate.

**Model selection.** The model is a per-request choice, not hardcoded: the frontend Settings screen has a dedicated **"Exam import model"** picker (`AppSettings.importExtractionModel`, default `us.amazon.nova-pro-v1:0` — distinct from "Default model", which only affects the interactive Generate-with-AI flow). The chosen model id travels with the job — stored on the `IMPORTJOB#` record when the user clicks "Process", forwarded through `import-preprocess`'s output alongside `packId`, and read by `import-extract` off the event (`event.get("modelId")`, falling back to the `BEDROCK_EXTRACTION_MODEL_ID` env var only if absent). A stronger model trades cost/latency for fewer extraction failures, but isn't free of tradeoffs: Nova Pro's Bedrock requests-per-minute quota can be far lower than Nova Lite's (for example 25 vs. 200 per minute cross-region; check the deploying account's Bedrock quotas), so `_converse_with_retry` uses a longer exponential backoff with jitter (up to 5 attempts, 3s/6s/12s/20s capped) to absorb the throttling a stronger-but-slower-quota model produces under the Map's 4-way concurrency.

**Why vision, not a parser.** The real source formats all hide signal a deterministic parser would need:

- A browser-printed PDF marks the correct option only with a **colored border** around its box — a layout/visual cue, not extractable from text.
- All formats can include **irrelevant status labels** (`Incorreto`, `Correto`, `Ignorado` — what some earlier test-taker answered) sitting right next to the real content, which a naive parser could easily mistake for the answer key.

The system prompt (`lambda/import_extract/prompt.py`) explicitly tells the model to ignore those status labels and interleaved unrelated content, to identify the true answer only from explicit "correct answer" prose or the bordered/labeled box, and to copy the stem **completely and verbatim** — a real multi-paragraph stem (scenario context, then the actual question sentence) was observed being truncated down to just its last sentence, discarding scenario details the correct answer depended on; the prompt now explicitly calls this out as a critical extraction failure, not an acceptable summary.

**Images**: the model never writes image Markdown. For every image it was given (PDF page images, or the images resolved from `![alt](ref)` in a Markdown/HTML chunk, in order) it returns one entry in a separate `images` array classifying where the image belongs: `stem`, `alternativeText`/`alternativeComment` (with the alternative's letter), `generalComment`, or `unplaced` when it cannot tell. Every supplied image is copied from `scratch/` to its permanent `images/{sub}/{jobId}/{questionId}/` key and listed on the draft with that classification; the reviewer can reassign or remove it, and promotion appends it to the chosen field. Models often put an explanation's diagram in the stem, following phrasing such as "as shown below" inside the explanation (on real imports, 58 of 60 images classified `stem` sat after the source's explanation). Two layers address it. For a Markdown/HTML chunk, `_image_sections` finds where each image is referenced relative to the first explanation marker (an `Explanation` box or `Overall explanation`, also in Portuguese, Spanish and Italian, matched at the start of a line), and the user message lists that position per image; the prompt states that an image after the explanation started is never `stem` or `alternativeText`. As the deterministic safety net, an image after the marker that the model still classifies `stem` is moved to `generalComment` (logged as `image_stem_demoted`). Images before the marker, and chunks without a marker, keep the model's classification. Before use, `_load_images` sniffs each image's real format from its magic bytes rather than trusting the file extension — a real HTML export was found to serve some `.jpg` files that are actually PNG-encoded, which Bedrock rejects with a MIME-mismatch error if told they're JPEG.

**Known limitation, not a bug**: the model frequently doesn't bother referencing an image at all, even when one clearly illustrates the question or its explanation — confirmed by tracing a real chunk end to end (correct images, correctly resolved, correctly sent as vision input) and by two separate attempts at strengthening the prompt/tool-schema wording, neither of which moved a real 0-image-in-7-questions result. See the README's "Adding Questions" section for the user-facing mitigation (attach the image by hand via `POST /data/assets/upload`, then paste the generated `![alt](key)` snippet into the question).

Any failure (model refusal, malformed output, validation failure) is caught internally and **still produces a draft row** (`extractStatus: "FAILED"`, with `error`/`preview` set) rather than leaving that chunk's slot empty — the review screen is the single place both "wrong" and "outright failed" extractions get fixed, via the same re-extract action. `processedCount`/`failedCount` are incremented via a genuinely atomic DynamoDB `UpdateItem ADD` on native top-level attributes (not inside the JSON `data` blob most other item types use) — this is what lets several Map iterations update the same job record concurrently without racing.

## Review

`features/import-review/import-review-page.component.ts`, routed at `/exam/:packId/import/:bankId/:jobId`. Loads that job's drafts (`GET /data/imports/{id}/drafts`), renders one row per draft (`import-draft-item.component.ts`) with a checkbox, domain badge, truncated stem preview, and alternative count — or, for a `FAILED` draft, its error and a source-text preview in place of the stem, checkbox disabled until a re-extract succeeds. A mismatch banner appears if `expectedQuestions` was supplied and differs from `totalQuestions`. Re-extracting a row (optionally with a hint) calls `POST /data/imports/{id}/drafts/{index}/re-extract`, which answers 202 with the draft's current `updatedAt`; `ImportReviewService` then polls `GET /data/imports/{id}/drafts/{index}` every 4 s until `updatedAt` changes (import-extract rewrites the draft on success and on failure) and patches that one row in place. "Process selected (N)" sends the checked indices; "Process all (M)" sends every successfully-extracted, not-yet-promoted draft regardless of checkbox state — both call `POST /data/imports/{id}/generate-explanations` and navigate back to the questions list, where `ImportExamService`'s existing poller picks up Phase 2's progress on its next tick.

**Coherence warnings.** A successfully-extracted draft can still be wrong in ways a schema can't catch, so `core/utils/draft-checks.util.ts` runs cheap code-only checks and the review screen shows them in amber (an amber dot in the Item Navigator, a warning list on the draft): the stem asks for a number of answers ("Select THREE", "Selecione DUAS", …) that differs from the number marked correct; two options share the same text; an option is empty; or `lettersRelabeled` is set. `import-extract` always renumbers alternatives A, B, C… by position, because sources sometimes list options as bullets ("-") or lowercase letters and the app identifies an option by its letter; when that renumbering changed anything it sets `lettersRelabeled`, which `PUT …/drafts/{index}` clears once the reviewer saves an edit.

## Phase 2 — explanation generation

### `import-explain` — one AgentCore call per approved draft (the Map state)

For each approved draft index, reads the draft, calls the AgentCore Runtime review agent (`mode: "explain_structured"`, the same call the pipeline used to make from inside `import-extract` before this split — see [architecture](./architecture.md) for the agent itself), builds the final `Question` item (copying `title`/`domain`/`stem`/`alternatives` from the draft, adding `comment` per alternative plus `generalComment`/`metadata` from the agent's response), and **copies** it into `study-questions` using the same deterministic id the draft's index implies — never updates a `Question` in place. On success, flips the draft's `promoted` flag via `UpdateItem` (the draft itself is not deleted; TTL handles eventual cleanup). On failure, the draft is left un-promoted and reachable again from the review screen — nothing about a failed explanation call is terminal.

### `import-finalize` — aggregate into a final status (shared by both phases)

Counts `SUCCEEDED` vs `FAILED` results for whichever phase just ran (`event["phase"]` selects the status vocabulary) and decides:

- **Phase 1** (`phase: "extract"`): `AWAITING_REVIEW` if at least one draft succeeded, `FAILED` if none did.
- **Phase 2** (`phase: "explain"`): first checks whether *any* successfully-extracted draft for the whole job is still unpromoted — not just from this batch, but across the job's entire draft set. If so, status stays `AWAITING_REVIEW` regardless of how this batch itself went, since there's still actionable work on the review screen (a deliberate partial submission and a failed explanation call both leave a draft unpromoted, and both should route back to review rather than get silently stranded behind a `SUCCEEDED` label). Only once nothing remains does it fall through to the original `SUCCEEDED`/`PARTIAL`/`FAILED` logic.

## Phase 2 reliability: retries, limits and logs

Phase 2 is asynchronous end to end: `POST /data/imports/{id}/generate-explanations` starts `study-import-exam-explain` and returns immediately. The workflow, the Lambda and AgentCore are all billed per use, nothing runs while idle, so no SQS queue is needed (the Map state already is the queue and the concurrency limiter).

**User-set run options.** Settings, "AI import review", holds the review model (default Nova 2 Lite), the max wait per question (60 to 840 seconds, default 300) and how many questions run in parallel (1 to 10, default 4). They are sent with the request, stored on the job as `reviewOptions`, and passed to the workflow: `MaxConcurrencyPath` drives the Map, the Lambda uses the max wait as its AgentCore read timeout, and `TimeoutSecondsPath` (max wait + 60s) is the Step Functions task timeout. The Lambda's own timeout is 900s; billing follows actual duration, so a large cap costs nothing when calls finish early.

**Named errors and retries.** `import-explain` raises a named exception instead of returning a failure: `ReviewAgentMalformedOutput`, `ReviewAgentThrottled`, `ReviewAgentTimeout`, `ReviewAgentError`, `BudgetExceeded`. The task retries by name: throttling (and transient Lambda errors) up to 4 times with exponential backoff and full jitter; malformed output and timeouts once. After retries, the Catch runs `RecordFailure` (a direct DynamoDB `UpdateItem`, no Lambda) to count the failure on the job, and `FailedItem` hands `{index, errorType, cause}` to `import-finalize`. Counting the failure only after retries means a retried question is never counted twice.

**Malformed structured output.** Nova 2 Lite sometimes ends a turn with stopReason `malformed_model_output`, or fills the schema but skips an alternative. The review agent (`agent/review_agent/app.py`, `_explain_structured`) validates every answer twice: the Pydantic schema, then deterministic letter checks (`_problems`: every option explained exactly once, on the side the answer key puts it). If either fails, it makes up to two corrective calls following the Amazon Nova guidance for structured output ("Specify a tool to use"): a plain Converse call whose only tool is the `ReviewExplanation` schema, `toolChoice` forcing it, temperature 0, and a user turn that lists the exact problems ("field `correct_answers.0.why_correct`: Field required", "incorrect_answers is missing an entry for option D") plus the rejected output. Token usage of every attempt is added to the call's usage, so the Costs page stays accurate.

**Call ids and the log viewer.** Each `import-explain` invocation creates a `callId`, logs JSON lines carrying it (plus its request id), passes it to the agent, and appends `{callId, requestId, at, timeoutSeconds}` to the draft's `explainCalls`. The agent logs that same `callId` on every line. `GET /data/imports/{id}/drafts/{index}/logs` reads the draft's last 5 calls and, for each, queries both log groups (the Lambda's by request id, the Runtime's by `callId`) bounded to the call's own time window, following `nextToken` pages. The unbounded, single-page query used before often came back with an empty first page and a `nextToken`, which is what showed "No log lines found".

## Idempotency

`questionId` is always `{jobId}-{chunkIndex}` — deterministic, never random, for both a draft and its eventual `Question`. Retrying Phase 1 (re-extracting one question, or re-running the whole job) overwrites the same `study-import-drafts` item; Phase 2 overwrites the same `study-questions` item and the same `images/...` S3 keys rather than creating duplicates.

## Frontend

Images are rendered by `markdown-renderer.component.ts` resolving each `![alt](key)` reference through `ImageAssetService` (presigned GET, cached per session). A key that fails to resolve — a since-deleted image, a bad key from hand-editing — renders a small dashed-border placeholder with the image's own alt text rather than silently showing nothing; the previous behavior (calling the presign fetch directly from the template) hit Angular's `NG0600` guard against writing a signal mid-render and failed silently every time, which is why this needed a constructor `effect()` instead of a template-level call. The same `ImageAssetService` also backs manual image attachment (`POST /data/assets/upload`) — see the README's "Adding Questions" section.

**Orphan image cleanup.** Removing an image (the X on a draft image, or deleting an `![alt](key)` reference from a text) deletes it from S3 when the edit is saved. One function in `lambda/data/app.py`, `_sweep_orphan_images`, does it for every edit route: `PUT /data/imports/{id}/drafts/{index}` (import review), `PUT /data/questions/{id}` (editing a bank question) and `POST /data/questions/{id}/correction`. Each route passes the candidates: the keys the previous version referenced plus everything in the question's own image folder (`images/{sub}/{jobId}/{questionId}/`, shared by a draft and its promoted question), minus what the new version references. A candidate is deleted only if no question and no unpromoted draft of the user still references it, since a snippet can be pasted into another question; that check reads the user's questions and drafts, so it only runs when there is a candidate. The cleanup is best-effort (a failure never fails the save) and the bucket is versioned, so a deleted image stays recoverable for a day. A hand-attached image that is uploaded but never saved into any question is not covered, because no edit ever references it.

`core/services/import-exam.service.ts` owns one `jobs` signal (the user's full job list, refreshed via `GET /data/imports`) that both `features/import-exam/import-exam.component.ts` (grouped into "Ready to process" / "Processing" / "Ready to review" / "Recent") and the header `ImportStatusPillComponent` read from — no per-component polling. The service centrally polls every ~15s **only while at least one job is `EXTRACTING` or `GENERATING`** (`isImportJobRunning`), stopping automatically once none are, and calls `StorageService.refresh()` when a job just reached `SUCCEEDED`/`PARTIAL` — new questions were written directly by backend Lambdas, bypassing this app's own debounced push path entirely, so a pull is the only way they appear in `QuestionsService`. `core/services/import-review.service.ts` is a separate, non-polling service backing only the review page — a human reviewing a static list doesn't need it to change under them, unlike the always-on job list.

## Flow diagram

```mermaid
flowchart TD
    A["User picks a file\n(features/import-exam)"] --> B["POST /data/imports\ncreates IMPORTJOB# (AWAITING_UPLOAD), returns presigned PUT URL"]
    B --> C["Browser PUTs file directly to S3\nuploads/{sub}/{jobId}/{filename} (XHR, tracks % progress)"]
    C --> D["POST /data/imports/{id}/confirm-upload\nstatus -> UPLOADED"]
    D --> E["Shown in 'Ready to process'"]

    E -->|"user selects file(s), clicks Process"| F["POST /data/imports/{id}/process\nresets counters, status -> EXTRACTING"]
    F --> G["states:StartExecution\n(study-import-exam, Phase 1)"]

    G --> H["import-preprocess\nsplit into per-question chunks (no AI)"]
    H --> I{"Map state\nMaxConcurrency 3"}
    I --> J["import-extract (per chunk)\nBedrock Converse + forced tool-use, structure only"]
    J --> K["PutItem study-import-drafts\n+ atomic ADD processedCount"]
    K --> M["import-finalize (phase=extract)"]
    M --> N["Job status: AWAITING_REVIEW / FAILED"]

    N --> R["features/import-review\nGET /data/imports/{id}/drafts"]
    R -->|"per-row re-extract, optional hint"| J
    R -->|"Process selected/all"| S["POST /data/imports/{id}/generate-explanations\nresets counters, status -> GENERATING"]
    S --> T["states:StartExecution\n(study-import-exam-explain, Phase 2)"]

    T --> U{"Map state\nMaxConcurrency from the user, 1-10"}
    U --> V["import-explain (per approved draft)\nAgentCore review agent (explain_structured)"]
    V -->|success| W["PutItem study-questions\n+ UpdateItem draft.promoted=true\n+ atomic ADD processedCount"]
    V -->|"named error, after retries"| X["RecordFailure: atomic ADD processedCount, failedCount\n(DynamoDB task), draft stays unpromoted"]
    W --> Y["import-finalize (phase=explain)"]
    X --> Y
    Y --> Z["Job status: AWAITING_REVIEW (drafts remain)\nor SUCCEEDED / PARTIAL / FAILED"]

    Z --> O["Frontend polls GET /data/imports\nevery ~15s while EXTRACTING or GENERATING"]
    O --> P["StorageService.refresh()\non terminal SUCCEEDED/PARTIAL"]
```

## Exam paper and answer key as separate PDFs (design, awaiting approval)

Status: implemented, awaiting the first deploy. One change from the design below: the version is chosen on the review screen, not at upload. The pipeline applies the version printed on the paper's cover when the key has it; the review screen shows the applied version with a selector to change it, and shows a warning when none could be chosen. It extends this pipeline for public-exam papers, which usually come as two PDFs: the exam paper (questions only) and an answer key published separately, often covering many positions and several versions of the same paper. See `docs/study-tracks.md` for the concurso track this belongs to.

### What the sample papers showed

A local study of seven sample papers from one exam board (kept under the gitignored `.temp/`, never committed) gave the facts this design rests on:

- Every paper and every answer key has a real text layer; none is a scanned image. Questions are numbered `N.` with alternatives `(A)` to `(E)`, and a deterministic split found all 50 questions and all 250 alternatives of the paper tested.
- The text layer breaks what is not prose: in that paper 7 of 250 alternatives lost their fractions (`1/2` came out as `1 (C) 2`) and two formulas were flattened. Figures are not in the text at all.
- An answer key is a list of `NNN - L` per position (`Cargo ou opção A08 - BIÓLOGO`) and version (`Tipo gabarito 1`). One key file held 44 positions. The paper names its own booklet and type on its cover (`Caderno de Prova 'A08', Tipo 001`), so code picked the right block and all 50 answers without any model call.
- Amazon Bedrock Data Automation (standard output, about USD 0.01 per page, 24 s for 13 pages) returned the same text with the same broken fractions, rendered one question as a table, returned no figure crops without a custom project, and does not know what a question or an answer is. It added cost and a new service without fixing the problem the text layer has. It is not used; it stays an option for scanned papers, which none of the samples were.

### Approach: text extraction plus the original PDF one click away

Questions are extracted from the text layer, and the original PDF travels with every question. When the text cannot carry something (a figure, a formula, a table), the student opens the source page instead of trusting a model's reconstruction of it. This keeps extraction cheap and predictable, and it answers the most common failure honestly instead of hiding it.

The four problems stay separate, each with its own step and tests:

1. **Classify each file** as paper or answer key. The student says which is which at upload; code checks it (a key is mostly `NNN - L` lines) and warns on a mismatch.
2. **Extract questions from the paper.** `import-preprocess` reads the text per page with PyMuPDF (already a dependency), removes download-site watermarks and running headers by pattern, splits at question numbers, attaches shared base texts ("Para responder às questões 1 a 12, considere o texto abaixo") to every question they cover, skips essay prompts, and records each question's first page. `import-extract` then structures each chunk from text only (no page images), which costs far less than the vision call used for quiz-results exports.
3. **Extract the answer list from the key.** Deterministic parsing of `NNN - L` blocks by position and version, with annulled markers (`*`, `X`, `Anulada`) mapped to an annulled status. A model is used only when the parser finds no block, and then its result is marked inferred.
4. **Reconcile in code** (see below), never in the model.

Every draft that looks damaged is flagged for review with "Check against the PDF": an alternative that is empty, only digits, or holds a stray letter marker; a stem that mentions a figure, graph, table or "abaixo" with nothing after it; a question whose alternative count differs from its neighbors. The model is not asked to repair these.

### Versions (cadernos, tipos)

The student picks the paper's version on the review screen, from the versions found in the key (booklet or position code plus type). Code applies the version printed on the paper's cover first; the student confirms it or picks another. Choosing at review instead of at upload avoids reading the key in the browser or in the data Lambda (PyMuPDF lives only in `import-preprocess`), and the reviewer sees the applied answers right away. A key with no readable blocks leaves every answer for the reviewer to mark. One import job holds one paper and one or more keys, so a key can never be attached to a different paper. When the paper's question count, numbering or version does not match the chosen block, every draft is flagged instead of guessing.

Several keys for the same paper (preliminary, final, rectified) are kept, and the student sets which kind each one is. The most authoritative one wins (rectified, then final, then preliminary); an answer that changed between keys sets `status: 'answer-changed'`, and one annulled in the winning key sets `status: 'annulled'`.

### Provenance on each question

New optional fields inside the question JSON (no schema change), set only by this import:

| Field | Meaning |
|---|---|
| `source.paperKey`, `source.paperPage` | asset key of the stored paper PDF and the 1-based page the question starts on |
| `source.answerKeyKey`, `source.answerKeyPage` | asset key of the key PDF that decided the answer, and its page |
| `source.version` | the version the student confirmed (for example `A08 / tipo 1`) |
| `source.answerKeyKind` | `preliminary`, `final` or `rectified` |
| `answerSource` | `official-key` when reconciliation found the answer, `inferred` when a model guessed it (never shown as official), `student` once the student confirms it |

### Storing and opening the PDFs

Uploads live today under `uploads/`, which the lifecycle rule deletes after 2 days. Papers and keys that questions link to move, on promotion, to a permanent prefix `sources/{sub}/{jobId}/` in the same private bucket, reachable only through presigned URLs like every other asset. Deleting the bank or the container deletes the prefix with it, the same cascade images use, and AWS Backup already covers the bucket. A paper plus its key is a few MB, so storage is a negligible cost.

The question viewer, the quiz runner (after the answer is shown) and the import review screen get "Open original question" and "Open answer key" links. The browser fetches the PDF once through a presigned GET, keeps it as a Blob in memory for the session (one copy per file, shared by every question of that paper, the same idea `ImageAssetService` uses for images), and opens it from a `blob:` URL with `#page=N`. Chrome, Edge and Firefox open on that page; Safari, especially on iPhone, may ignore the page number and open at the start, so the link also shows "page N".

Fetching is lazy: the first click downloads, later clicks reuse memory. A mock exam prefetches in the background the PDFs of the questions it drew, so the first click during the exam is instant. Nothing is downloaded at login, because a student with many banks would otherwise pull every paper on every visit, which costs mobile data for files that are mostly never opened. Even without the cache the AWS cost would be tiny (an S3 GET plus about 1 MB of transfer per open); the cache is for speed, not cost.

### Human in the loop

Nothing changes in the promotion rule: every draft, flagged or not, is reviewed by the student before it becomes a question. The review screen shows the PDF link next to each draft and lists flagged drafts first.

### Test plan

Unit tests (Python, with fixtures built from made-up text, never from the real papers): splitting by question number, shared base texts, essay skip, watermark removal, damage flags, key-block parsing by position and version, annulled markers, choice of the winning key, reconciliation with matching and mismatched counts, numbering and versions. Frontend tests: the Blob cache (one fetch per file, reuse, release), the link URL with `#page`, and the review flags. Manual: the seven sample papers end to end, with the result compared to the keys.

### Upload screen and processing order (second version)

The first version asked for the key only after a PDF was chosen and needed a separate "Process selected" step, and its stems kept every printed line break. The upload form of a public-exam bank is now one numbered form:

1. **How the material comes**: paper and key in one PDF (default), separate files, paper only (answers marked at review), or another format (the regular import).
2. **Files**: the PDF, plus the key PDFs (with their kind) when separate, or the kind of the key inside a combined PDF.
3. **Paper version, optional**: booklet or position code, type, position (cargo) and number of questions. Blank fields are detected from the cover and the key.
4. **Upload and process**: one button; the job starts right away.

`import-preprocess` then works in this order:

1. **Answer key first.** In a combined PDF, the pages dense with `NNN - L` entries are the key and the rest is the paper (`find_key_pages`). Code parses the key; when it finds no answer list at all (another board's layout), import-extract reads the key text with the model (`mode: "answer-key"`, forced tool use, usage and budget recorded as `importAnswerKey`), the result is checked again in code, and every answer applied from it carries the `answer-read-by-ai` flag and `source.answerReadBy: "ai"`. The version is chosen from what the student typed (code, type, or the position name), else from the cover.
2. **Paper, bounded by the key.** The number of questions typed by the student, else the last number of the chosen key block, bounds the split, so an essay or case study after the last question is never glued to it.
3. **Paragraphs rebuilt from line geometry.** Lines come from PyMuPDF `get_text("dict")` with their left and right edges. `exam_paper.reflow` joins a line to the one before it unless it starts a question, an alternative or a numbered item, is indented, or the line before it ends a sentence well short of the column edge; a lone "Atenção:" joins the instruction after it. Base texts keep their paragraphs, separated by a blank line.

### Where the code lives

- `lambda/shared/exam_paper.py`: splitting, cleaning, damage flags, key parsing, version choice, merging several keys and applying an answer, all pure functions with unit tests (`test_exam_paper.py`). Copied into `import_preprocess`, `import_extract` and `data` at build time.
- `import_preprocess/app.py` `_chunk_exam_paper`: reads page text with PyMuPDF (`get_text()` for the paper, `get_text(sort=True)` for keys, whose grid layout otherwise lists every header before any answer), copies the paper and keys to `sources/`, stores the parsed keys on the job, and attaches the official answer to each chunk.
- `import_extract/prompt.py` `EXAM_PAPER_SYSTEM_PROMPT` and `app.py` `_paper_fields`: the model structures the question text only and marks no answer; code prepends the shared base text, applies the answer and adds flags. The certification prompt is unchanged.
- `data/app.py`: `POST .../answer-keys`, `POST .../answer-key/apply`, promotion carrying `source`/`status`/`answerSource` (also in `import_explain`), a promotion rule that waits for an answer (`_promotable`), and the `sources/` cleanup.
- Frontend: the answer-key section of `import-exam.component.ts` (public-exam containers, PDF files), the version panel and paper flags on the review screen, `SourcePdfService` and `<app-source-links>`.

Second run, one set at a time with the new upload form and processing order: 370 of 370 questions with 5 alternatives each, 370 of 370 answers equal to the key, no base text starting mid-sentence and no paragraph left broken by printed line breaks except inside tables and numbered items. Set 03 was imported as one combined PDF (paper plus key), set 04 with its key rewritten in a layout the code does not parse, which sent it to the AI fallback: 40 of 40 answers read correctly, each flagged for a check. First run, before these changes, (papers not committed): 370 of 370 questions extracted with 5 alternatives each, the cover version found in the key for every paper (keys with 1 to 51 positions), 370 of 370 answers equal to the key, 367 stems at least 90% identical to the PDF text (the other 3 have a figure), and 47 questions flagged for a check against the PDF. About 1,000 tokens of model output per question with Nova Pro, roughly USD 1 for the 370. The first run also showed two fixes, now in code: the model sometimes copied the alternatives into a lead-in stem (`strip_alternatives_from_stem`), and the word "abaixo" made the figure flag fire on a quarter of the questions.

Known limits: processing many papers at the same moment hits the Bedrock rate limit (7 papers at once, 28 parallel calls, left 129 of 370 questions failed with `ThrottlingException` in the first version; extraction now retries up to 7 times with a 30 s cap and the Map runs 3 questions at a time), so still prefer one or two papers at a time; tables are joined into one paragraph and keep the PDF link as their real source; a word split at a real compound hyphen at the end of a line loses the hyphen; a paper without a cover booklet code needs the reviewer to pick the version when the key has several; scanned papers (no text layer) are rejected with a message; "Refine with AI" still uses the certification review agent until the concurso prompts (phase D in `docs/study-tracks.md`) exist, so "Save as is" is the right choice for papers for now.

### Rejected alternatives

- **Amazon Bedrock Data Automation**: see the findings above; more cost, a new service, same text defects.
- **Vision extraction of every page** (the current PDF path): reads fractions and figures better, but sends whole page images to the model for every question (more tokens and a slower call, not measured here) and still cannot store a figure inside the text; the PDF link covers that case for every question at no extra model cost.
- **Downloading every PDF at login**: wastes data and time for files that are rarely opened.

## Related docs

- [DynamoDB schema](./dynamodb-schema.md) — the `IMPORTJOB#`, `import-drafts`, and `Question` (`starred` field) shapes
- [Question ingestion pipeline](./question-ingestion.md) — the single-question flow this one deliberately does NOT reuse for extraction, and why
- [Backend documentation](./backend.md)
- [Bulk-import Markdown format](./question-markdown-format.md) — the target
  Markdown shape a non-standard export should be converted to, plus a
  copy-paste AI-assistant prompt for doing that conversion
