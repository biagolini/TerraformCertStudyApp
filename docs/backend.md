# Backend

Terraform-managed AWS infrastructure. Two Flask + Lambda Web Adapter Lambdas behind API Gateway (converse, data) handle everything request/response; three plain-Python Lambdas orchestrated by Step Functions (`import_preprocess`, `import_extract`, `import_finalize`) handle the [bulk exam import pipeline](./question-import-pipeline.md) — see that doc for why the import pipeline needed its own async workflow instead of another API Gateway route. The pipeline is only ever started explicitly (`POST /data/imports/{id}/process`), never automatically on upload — see that doc's "Upload and processing are two separate, explicit steps" section for why.

## Project Structure

```
backend/
├── infrastructure/              # Reusable Terraform module
│   ├── aws_apigateway.tf        # API Gateway REST API + Cognito authorizer
│   ├── aws_lambda.tf            # Converse Lambda (streaming)
│   ├── aws_lambda_data.tf       # Data Lambda (CRUD + model discovery + imports)
│   ├── aws_lambda_import_preprocess.tf  # Import pipeline: chunking Lambda
│   ├── aws_lambda_import_extract.tf     # Import pipeline: per-question extraction Lambda
│   ├── aws_lambda_import_finalize.tf    # Import pipeline: result-aggregation Lambda
│   ├── aws_sfn_import.tf        # Step Functions state machine (Preprocess -> Map -> Finalize)
│   ├── aws_iam.tf               # IAM roles and policies
│   ├── aws_cognito.tf           # User Pool + client
│   ├── aws_dynamodb.tf          # Two tables: general/config + questions
│   ├── aws_s3.tf                # Frontend bucket
│   ├── aws_s3_assets.tf         # Private bucket: uploaded exams + question images
│   ├── aws_cloudfront.tf        # Distribution + OAC
│   ├── aws_route53.tf           # DNS alias
│   ├── aws_acm.tf               # TLS certificate
│   ├── locals.tf                # Shared locals
│   ├── variables.tf             # Module inputs
│   ├── outputs.tf               # Module outputs
│   ├── frontend_deploy.tf       # Build + sync + invalidation
│   ├── lambda/
│   │   ├── converse/app.py      # Bedrock converse_stream endpoint
│   │   ├── data/app.py          # DynamoDB CRUD + model listing + import jobs/presign
│   │   ├── import_preprocess/app.py  # Splits an uploaded file into per-question chunks
│   │   ├── import_extract/app.py     # One Bedrock vision/tool-use call per chunk
│   │   ├── import_extract/prompt.py  # Extraction system prompt + tool schema
│   │   └── import_finalize/app.py    # Aggregates Map results into a final job status
│   ├── scripts/
│   │   └── deploy_frontend.sh   # S3 sync script
│   └── templates/
│       ├── cognito-*/           # Cognito email templates
│       └── step-functions/      # Import workflow ASL definition
└── environments/
    └── production/              # Production config
        ├── config.tf            # Provider + backend "s3" {}
        ├── main.tf              # Module instantiation
        ├── backend.hcl.example  # Backend config template
        └── terraform.tfvars.example
```

## Lambda: Converse

**Purpose:** Stream Bedrock model responses to the client via NDJSON.

**Endpoint:** `POST /converse`

**Key behaviors:**
- Validates `model_id` format via regex (no static allowlist — IAM is the security boundary)
- Automatically enables **reasoning** (`reasoningConfig` with effort `low`) for Amazon Nova 2 models
- Streams `TOKEN`, `END`, `METADATA`, and `ERROR` events
- Reasoning tokens (`reasoningContent`) are not streamed to the client

**Request body:**
```json
{
  "model_id": "us.amazon.nova-2-lite-v1:0",
  "system_prompt": "You are...",
  "messages": [{"role": "user", "content": [{"text": "..."}]}]
}
```

## Lambda: Data

**Purpose:** CRUD for user data (certifications, banks, questions, notes, scripts, chats, settings, profile) + model discovery. `GET /data` returns `{url, etag}`: the data Lambda writes `{packs, banks, questions, scripts, chats, notes, settings, profile}` as gzip JSON to the snapshots bucket (`snapshots/{sub}/data.json.gz`, `Content-Encoding: gzip`) and returns a 5-minute presigned GET for it, because the dataset outgrew the 6 MB hard limit of a buffered Lambda response. `etag` is a hash of the serialized dataset; `GET /data?since=<etag>` answers `{unchanged: true, etag}` with no S3 write when nothing changed. Archived certifications' questions, and the notes shown only in archived certifications, are left out of that payload (only their counts travel); `GET /data/archived[?packId=]` returns them through the same snapshot mechanism (`snapshots/{sub}/archived.json.gz`), used by the backup. See [data-loading.md](./data-loading.md).

**Endpoints:**

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/data` | Fetch all user data |
| PUT | `/data` | Batch write all entities |
| PUT | `/data/settings` | Update settings |
| PUT | `/data/packs/{id}` | Upsert a certification (pack) |
| DELETE | `/data/packs/{id}` | Delete a certification, cascading to banks, questions (+ images), transcripts, chats, import jobs and attempts. Notes follow the stored `SETTINGS.noteDeletion` (default: keep them, removing the link with a conditional write); deleted ones lose their S3 prefix, and notes shared with all certifications or a provider are never deleted here |
| PUT | `/data/banks/{id}` | Upsert a question bank (`packId` required) |
| DELETE | `/data/banks/{id}` | Delete a bank and its questions (+ images) |
| PUT | `/data/profile` | Upsert the student profile |
| PUT | `/data/notes/{id}` | Upsert note metadata. `scope` (`{ all, providers, packIds }`) is validated; a new note needs at least one association; the legacy `packId` is dropped once a scope is written |
| DELETE | `/data/notes/{id}` | Delete a note and its S3 prefix |
| GET / PUT | `/data/notes/{id}/content` | Read / write the note's Markdown body in S3 (1 MB cap; the metadata row must exist) |
| POST | `/data/notes/{id}/images` | Presigned PUT for a note image; returns the `note/{noteId}/{filename}` reference |
| PUT | `/data/questions/{id}` | Upsert a question |
| POST | `/data/questions/{id}/correction` | Apply a user-approved correction to an existing question (see below) |
| DELETE | `/data/questions/{id}` | Delete a question |
| PUT | `/data/scripts/{id}` | Upsert a script |
| DELETE | `/data/scripts/{id}` | Delete a script |
| PUT | `/data/chats/{id}` | Upsert a chat session |
| DELETE | `/data/chats/{id}` | Delete a chat session |
| PUT | `/data/attempts/{id}` | Upsert a mock-exam attempt (in-progress autosave and the finished record share one row, see `docs/dynamodb-schema.md`) |
| DELETE | `/data/attempts/{id}?examSlug=&startedAt=` | Delete an attempt: discard a paused session, or remove a finished one from the history |
| GET | `/data/attempts` | List the user's attempts, newest first (optional `?examSlug=`) |
| GET | `/data/models` | List usable Bedrock models |
| POST | `/data/imports` | Validates the pack and the target bank (`bankId`, must belong to the pack), creates an `IMPORTJOB#` record (`AWAITING_UPLOAD`), returns a presigned S3 PUT URL |
| POST | `/data/imports/{id}/confirm-upload` | Marks a job `UPLOADED` once the browser's presigned PUT resolves |
| POST | `/data/imports/{id}/answer-keys` | Exam-paper jobs only: adds one answer-key PDF (`{filename, kind}`, at most 3) before processing and returns its presigned PUT |
| POST | `/data/imports/{id}/answer-key/apply` | Exam-paper jobs only: applies another version of the key(s) (`{versionId}`) to every unpromoted draft, matched by question number in code |
| POST | `/data/imports/{id}/process` | Explicitly starts the Step Functions extraction for one uploaded (or previously failed) job |
| GET | `/data/imports/{id}` | Poll one import job's status |
| GET | `/data/imports` | List the user's import jobs |
| GET | `/data/assets/presign` | Presigned GET URL for one question image (`?key={jobId}/{questionId}/{filename}`) or note image (`?key=note/{noteId}/{filename}`) |
| POST | `/data/assets/upload` | Presigned PUT URL for a single hand-attached image (Add ready-made / edit mode) — mints its own id for the `{jobId}/{questionId}/{filename}` key shape, since a manual image isn't tied to any import job |

Saving a question (`PUT /data/questions/{id}`, the correction route) or an import draft (`PUT /data/imports/{id}/drafts/{index}`) also deletes the images that edit left unreferenced, through the shared `_sweep_orphan_images` (see [question-import-pipeline.md](./question-import-pipeline.md), "Orphan image cleanup").

**Archived certifications.** A certification whose stored `PACK#` row has `archivedAt` set is read-only. A Flask `before_request` hook (`_reject_writes_to_archived_packs`) runs before every non-GET route and answers `409 {"error": "...", "code": "PACK_ARCHIVED"}` when the write targets an archived certification. It reads the certification from the request body for `PUT /data/banks|questions|scripts|chats|attempts/{id}` and `POST /data/imports`, and from the stored row for `DELETE /data/banks|questions|scripts|chats/{id}`, `POST /data/questions/{id}/correction`, `DELETE /data/attempts/{id}` and every write under `/data/imports/{id}/...`. On the certification itself, `PUT /data/packs/{id}` is refused unless it clears `archivedAt` (that write is the unarchive) and `DELETE /data/packs/{id}` is refused. Reads are never blocked. Not covered on purpose: notes (a note can show in several certifications), authors, settings, profile, the one-time `PUT /data` migration, and the hand-attached image presign (it is tied to no certification, and the question save that would use it is refused). The check costs one or two `GetItem` per write, which at this app's scale is negligible.

**Question corrections.** `POST /data/questions/{id}/correction` takes `{ "question": {...} }` and never creates an item: it reads the stored row (404 when missing), checks the pasted question against it (every stored key present with the same type, no unknown keys, `id`/`packId`/`bankId`/`createdAt` unchanged, valid alternatives; 400 otherwise), then writes with `UpdateItem` under `attribute_exists(pk) AND #data = :old`, so a concurrent edit answers 409 instead of being overwritten. The id always comes from the URL. Fields the correction leaves out keep their stored value, and the Lambda sets `updatedAt` and `correctedByUser: true`. This is the only route that uses `dynamodb:UpdateItem`.

**Model discovery (`GET /data/models`):**
- Calls `ListFoundationModels(byOutputModality=TEXT)` + `ListInferenceProfiles(SYSTEM_DEFINED)`
- Filters for text-in/text-out, streaming-supported, ACTIVE models
- Prefers inference profile IDs over base model IDs
- Marks models with reasoning capability (`"reasoning": true`)
- Caches results for 1 hour (Lambda execution environment reuse)

## Bulk Exam Import Pipeline

Two independent Step Functions Standard workflows with a human review step between them — a structure-extraction phase, a review screen, then an explanation-generation phase. Four plain-Python Lambdas, not behind API Gateway:

1. **`import-preprocess`** — splits the uploaded PDF/Markdown/ZIP into per-question chunks (text + candidate images), no AI involved. Part of Phase 1 (`study-import-exam`), started explicitly by `POST /data/imports/{id}/process`.
2. **`import-extract`** (Phase 1's Map state, `MaxConcurrency: 3`, also invoked directly for a single-question re-extract) — one Bedrock Converse call per chunk, forcing structured JSON via tool-use — structure only (stem/alternatives/domain/title), no explanation. The model is a per-import choice from the frontend's "Exam import model" setting (default Nova Pro), not hardcoded — see the pipeline doc's "Model selection" for how a stronger model's much tighter Bedrock quota is absorbed. Writes a draft row per chunk, always — even on failure.
3. **`import-explain`** (Phase 2's Map state, concurrency chosen by the user (1-10, default 4), `study-import-exam-explain`; named-error retries, see the pipeline doc's "Phase 2 reliability") — one AgentCore Runtime review-agent call per human-approved draft, writing the final `Question` and flipping that draft's `promoted` flag. Started explicitly by `POST /data/imports/{id}/generate-explanations` once the user reviews and submits drafts from `features/import-review`.
4. **`import-finalize`** — shared by both phases (`event["phase"]` selects the status vocabulary) — aggregates a Map's results into the job's status.

See [Bulk exam import pipeline](./question-import-pipeline.md) for the full design, including why extraction needs a vision-capable model instead of a deterministic parser, how images get associated with the right question, and why `import-finalize` checks the whole job's remaining drafts rather than just the current batch before ever reporting `SUCCEEDED`.

## DynamoDB Schema

Four single-table-design tables, all partitioned per user (`pk = USER#{sub}`): a general/config table (settings, packs, scripts, chats, import jobs), a dedicated questions table, a quiz-attempts table, and an import-drafts table (transient, human-review-pending structure-extraction results, TTL-expired). See [DynamoDB schema](./dynamodb-schema.md) for the full `pk`/`sk` layout, the structured `Question` v2 item shape, and why each gets its own table.

## IAM Permissions

| Role | Permissions |
|------|-------------|
| Lambda converse | `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream` on foundation-models + inference-profiles |
| Lambda review | `bedrock-agentcore:InvokeAgentRuntime` on the review agent's Runtime |
| Lambda data | DynamoDB CRUD (`UpdateItem` only for question corrections) + `bedrock:ListFoundationModels`, `bedrock:ListInferenceProfiles` + S3 `PutObject` on `uploads/*`, `GetObject`/`PutObject`/`DeleteObject` on `images/*` and `notes/*`, `ListBucket` limited to `uploads/`, `scratch/`, `notes/` (assets bucket) + `states:StartExecution` on both `study-import-exam` and `study-import-exam-explain` + `lambda:InvokeFunction` on `import-extract` (per-question re-extract, async) + `PutObject`/`GetObject` on `snapshots/*` (snapshots bucket, `GET /data`) |
| Lambda import-preprocess | S3 `GetObject` on `uploads/*`, `PutObject` on `scratch/*`; DynamoDB `GetItem`/`PutItem` on the general table |
| Lambda import-extract | S3 `GetObject` on `scratch/*`, `PutObject` on `images/*`; DynamoDB `UpdateItem` (general table) + `GetItem`/`PutItem` (import-drafts table); `bedrock:InvokeModel` |
| Lambda import-explain | DynamoDB `GetItem`/`UpdateItem` (general + import-drafts tables), `PutItem` (questions table); `bedrock-agentcore:InvokeAgentRuntime` on the review agent's Runtime |
| Lambda import-finalize | DynamoDB `GetItem`/`PutItem` (general table), `Query` (import-drafts table — checks remaining unpromoted drafts before reporting a phase="explain" job SUCCEEDED) |
| Step Functions (`study-import-exam`) | `lambda:InvokeFunction` on `import-preprocess`/`import-extract`/`import-finalize`; CloudWatch Logs delivery (for `logging_configuration`) |
| Step Functions (`study-import-exam-explain`) | `lambda:InvokeFunction` on `import-explain`/`import-finalize`; `dynamodb:UpdateItem` on the general table (RecordFailure state); CloudWatch Logs delivery |
| API Gateway | `lambda:InvokeFunction`, `lambda:InvokeFunctionUrl` |

## Related docs

- [DynamoDB schema](./dynamodb-schema.md)
- [Bulk exam import pipeline](./question-import-pipeline.md)
- [Architecture overview](./architecture.md)
- [Frontend documentation](./frontend.md)

## Shared Lambda module: `lambda/shared/exam_paper.py`

The exam-paper import (see [question-import-pipeline.md](./question-import-pipeline.md), "Exam paper and answer key as separate PDFs") needs the same deterministic logic in three Lambdas: `import_preprocess` splits the paper and parses the keys, `import_extract` applies the official answer to each draft, and `data` re-applies another version at review time. It lives in one plain module, standard library only, that each of those Lambdas' build step copies next to its `app.py` (and lists in its `filesha256` trigger). It is not a Lambda layer. Its unit tests sit next to it: `python3 -m unittest test_exam_paper -v` from `backend/infrastructure/lambda/shared/`. The test file is not packaged.

