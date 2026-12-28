# Studium — project instructions

AI-powered study app for IT certification exams and public-service exams
(civil service and other public selection exams, in any country). Formerly called Cert Study Assistant; the
repository, the resource prefix `study` and other internal identifiers keep
their names (see `docs/study-tracks.md`, section 9). Paste an exam question, get a structured Markdown review via Amazon
Bedrock (streamed token-by-token); paste a lesson transcript, get a layered
summary; or hold an open tutor chat. Angular 21 SPA on CloudFront/S3, Cognito
auth, Python Lambdas behind API Gateway (chat/review streaming, data CRUD,
plus a Step Functions pipeline and a review agent for AI exam import),
single-table DynamoDB — all provisioned with Terraform. See `README.md` and
`docs/architecture.md` for the full picture.

This project is worked on with both Kiro and Claude Code. The rules live in
two mirrored places, and a rule changed in one is changed in the other (both
100% in English; if they disagree, this file wins): this file for Claude
Code, and `.kiro/steering/` for Kiro. Procedures used now and then (deploy and
verify, design-system update, bulk note sync) are **skills**, kept once in
`.claude/skills/` (real folders, no symlinks, so a clone works on any OS) and
shared by both tools: Claude Code reads that folder natively, Kiro through
`skill://.claude/skills/*/SKILL.md` in `.kiro/agents/local-agent.json`.
A skill loads only when a task needs it, so this file keeps the rules and the
skill keeps the steps. It also inherits the shared conventions in the parent
folder's `CLAUDE.md`, outside this repo (state bucket, account profiles,
project layout); this file only covers what's specific to this project.

## What this project is (and is not)

A free, independent study tool. It is **not affiliated with, endorsed by, or
built for any course provider, training company, practice-exam vendor, or
instructor**, and it must never recommend, cite, or name one — not in code,
comments, tests, i18n strings, docs, examples, design-system files, or commit
messages. The author names users give their own question banks are user
data: when real screens or user examples end up in the repo (design-system
captures, fixtures, test values), replace them with generic placeholders
("Instructor A", "my-export"). The same goes for the certification a user
happens to be studying: use neutral examples, never one taken from their
data. The repo is public.

The goal is an open study companion with several features: writing study
notes, building and taking mock exams from your own questions, and
creating, importing, and sharing those questions.

**Self-hosted, self-managed.** Each student deploys it to their own AWS
account and owns everything in it — their notes, questions, attempts, and
the infrastructure itself. That makes keeping the environment secure,
updated, backed up, and within budget the student's own responsibility.
The project's maintainers provide the code as is and take no responsibility
for failures, bugs, data loss, or costs arising from it.

**Vibe-coded, so expect inconsistencies.** The code was generated with more
than one AI coding tool and models from many different vendors, so
conventions, patterns, and quality vary across the codebase. Whenever you
(the AI working here) notice an inconsistency, a bug, or a risky pattern —
even outside the task at hand — tell the user: explain what the problem is,
why it matters, and what you recommend, then suggest going ahead with the
improvement. Don't fix unrelated things silently, and don't stay silent
about them either.

## Authentication

The Cognito user pool is shared with the owner's other apps and owned by the
shared accounts project (TerraformSharedCognitoAccounts). Studium reads the pool
and its own app client from SSM (`/auth/...`, `aws_cognito_shared.tf`); accounts
and access (group `app-studium`) are managed in that project's console. The REST
authorizer accepts any client of the pool, so the HTTP Lambdas also require the
id token's `aud` to be Studium's client id. Never add a user pool back here.

## Offline-first

The student opens the app, finds their data and studies, with or without a
connection; airplane mode on an iPhone home-screen app is the reference case
(about 60% of use is iPhone Safari). The device copy is the source of reads
and writes, AWS is where it syncs. Never put a network call on the boot path
or in a route guard, never make a study action depend on the API being
reachable, and choose browser APIs by how they behave on iOS Safari (no
Background Sync, `online` not always fired). Online-only features (AI,
imports, backup) fail with a clear message offline. Design, iOS limits and
the offline tests: `docs/data-loading.md`.

## Personal use, cost first, and reporting decisions

This application is for personal use. Expect fewer than 3 users in total, and
expect it to sit unused for days at a time. So:

- **Cost comes first.** When the instructions do not settle a choice, prefer
  the cheapest option that works. Serverless, pay-per-use services and other
  low-cost options are always preferred over anything with a standing hourly
  charge (always-on instances, provisioned capacity, NAT gateways, and the like).
  Do not add scale, redundancy or high-availability machinery for a load this
  small.
- **You may decide.** When something is not specified, do not stop to ask:
  take the decision, using the cost priority above and the project conventions.
  Ask only when the choice is hard to reverse or changes what the user gets.
- **Always report decisions.** At the end of every task, tell the user each
  decision you made and why (what you chose, what you rejected, and the
  reason, including cost when it mattered). A task with no decisions says so.

## Never commit a real domain

`docs/architecture.md`, `README.md`, and `variables.tf` descriptions use a
masked placeholder (`studium.yourdomain.com` / `yourdomain.com`) for the
CloudFront custom domain — never the actual production hostname. The real
value lives only in `terraform.tfvars` (gitignored). If you ever need to
reference the live domain in a commit, doc, or design-system file, mask it
first.

## Layout

```
backend/
  infrastructure/        Reusable Terraform module — one aws_<service>.tf per service
    lambda/converse/      Flask + Lambda Web Adapter, Bedrock converse_stream, NDJSON
    lambda/data/           Flask + Lambda Web Adapter, DynamoDB CRUD + model discovery
    lambda/review/         Streams /review (generate/refine) from the AgentCore review agent
    lambda/import_*/       AI exam import pipeline steps (preprocess, extract, explain,
                            finalize), orchestrated by Step Functions — see
                            docs/question-import-pipeline.md
    lambda/mcp_aws_docs/   AWS documentation lookup used by the review agent
    agent/review_agent/    AgentCore Runtime review agent (uses lambda/mcp_aws_docs)
    scripts/deploy_frontend.sh
  environments/production/  Module instantiation + backend config
frontend/                 Angular 21 SPA
  src/app/core/            Models, services (auth/storage/bedrock/etc.), guards, utils
  src/app/features/        Global pages: home, profile, settings, costs, backup, notes (/notes), login.
                            Certification workspace (/exam/:packId, workspace/)
                            tabs: banks, questions, import-exam, import-review,
                            quiz, performance, notes, transcripts, chat, export.
                            Shared pieces: question-input, question-list,
                            review-viewer, packs (certification dialog), tutor
  src/app/shared/           Reusable components (theme-toggle, sync-status, domain-badge…) + pipes
  src/styles/_variables.scss  The single source of truth for all design tokens
  public/examples/          Pack template JSONs (13 certifications), served by the app
design-system/            HTML mirrors of the tokens, components and screens above,
                           published to claude.ai/design — see "Design system" below
docs/                      architecture.md, backend.md, frontend.md, dynamodb-schema.md,
                           question-import-pipeline.md and other topic notes
```

## Commands

```bash
# Frontend
cd frontend
npm start                 # ng serve on :4200
npm run build
npm test
node scripts/check-i18n-keys.mjs     # every en.ts key in pt/es/it
node scripts/check-no-emoji.mjs      # icons only through <app-icon>
node scripts/check-layout-width.mjs  # workspace screens never cap their width

```

Deploying (validate, plan, apply, imports, production checks) is the
`deploy-and-verify` skill. Never run `terraform apply` without the user asking.

## Terraform conventions

Same as the root CLAUDE.md: `required_providers` pins `hashicorp/aws` to
`~> 6.0` in `environments/production/config.tf`; the module itself declares
no version. `backend "s3" {}` is empty — real values are in `backend.hcl`
(gitignored). Never commit `backend.hcl` or `terraform.tfvars`, only their
`.example` counterparts.

Lambdas: Python 3.13, arm64, Flask behind the AWS Lambda Web Adapter layer —
not a container image, not API Gateway proxy integration directly to a
handler function. Both `converse` and `data` follow the same shape; add a new
one the same way (own `aws_lambda_*.tf`, own `lambda/<name>/app.py`).

## Frontend conventions

Angular 21, standalone components, Signals, `OnPush` everywhere, plain SCSS
(no Tailwind). New control flow only — `@if` / `@for`, never `*ngIf`/`*ngFor`.

- **Theming**: every color/spacing/radius value is a CSS custom property from
  `styles/_variables.scss`, switched by an `html.theme-light` /
  `html.theme-dark` class (`ThemeService`). Never hardcode a hex color or a
  raw pixel value in a component's `styles` — use the existing `--bg-*`,
  `--text-*`, `--color-*`, `--space-*`, `--radius-*` tokens. `LoginComponent`
  used to be the one known holdout on this — it's now on tokens too, so there
  are no remaining exceptions.
- **Page width**: every screen under `/exam/:packId/...` is as wide as the
  workspace header and tabs; only `exam-workspace.component.ts` caps it. A
  page or card inside it never sets its own `max-width` (use `.ui-page`, whose
  cap `.ws-body .ui-page` lifts). Global pages, modals and controls keep fixed
  widths. `scripts/check-layout-width.mjs` enforces it.
- **Fix every copy**: when an inconsistency is reported on one screen, grep
  the app for the same pattern and fix all occurrences in the same change.
- **i18n**: the interface ships in English, Portuguese, Spanish, and Italian.
  `core/i18n/i18n.service.ts` (`I18nService`) exposes `lang` (a signal
  derived from `SettingsService.interfaceLanguage`) and `t(key, params?)`;
  every component that renders user-facing text injects it and calls
  `i18n.t('some.key')` directly in the template — never a pipe, since a
  signal read inside a template expression is what Angular's OnPush change
  detection tracks, so a language switch re-renders every consuming view
  automatically. String tables live in `core/i18n/{en,pt,es,it}.ts`, one flat
  `Record<string, string>` per language keyed by dot-path
  (`'settings.title'`, `'questionInput.generateReview'`, …); `en.ts` is the
  authoritative key list — `I18nService.t()` falls back to it for any key
  missing from the active language, and every key added there must be added
  to the other three too (nothing enforces that at build time yet). The
  `Settings` drawer's "Interface language" control is a separate setting
  from the pre-existing "Output language" one — the first controls the
  app's own chrome, the second only controls AI-generated text (reviews,
  explanations, chat replies) and is unaffected by this. Backend/SDK error
  strings (Cognito auth errors, uncaught exceptions surfaced verbatim from
  `/data` calls) are intentionally NOT translated — translating only the
  fallback case while the common case still comes back in English from AWS
  would be more confusing than leaving both in English.
- **Sync architecture** (`StorageService`): offline-first. The device copy
  (IndexedDB) is the source of reads and writes and the API is where it
  syncs; boot reads the stored Cognito session and the stored dataset with no
  network call (never put a remote call on the boot path or in a guard).
  Every data write goes into a durable outbox through a `StorageService`
  method (never a direct `fetch` from a feature), one entry per item, pushed
  oldest first as full-object PUTs or DELETEs by id, so a resend is
  idempotent. A sync pushes the whole outbox before pulling `GET /data` (a
  presigned gzip snapshot in S3, `?since=<etag>` skips an unchanged one) and
  reports success only after the pull is applied and stored. The service
  worker (`ngsw-config.json`) keeps the app shell on the device. Sync events
  go to `SyncLogService` (counts only, no user content). Full design, iOS
  limitations and the offline tests: `docs/data-loading.md`.

## AI prompts are product surface

Prompts under `backend/infrastructure/lambda/import_extract/` and the review
prompt in `bedrock.service.ts` are product, not incidental strings. Quality of
output beats speed or cost when choosing a model or setting. Never trust the
model to obey an instruction that matters: back it up with a deterministic
safety net in code (the model is told to drop source-export UI chrome from a
stem, and `_strip_chrome_prefix` strips it anyway; image placement is checked
against the source position). Bulk-imported questions are drafts for human
review before promotion; keep that step intact.

## UI consistency

Reuse before creating: before writing a control, find the same kind of
control in `features/` or `shared/components/` and copy its structure, and use
the `ui-*` primitives in `src/styles/_ui.scss`. Shared controls already in the
app (sort menu, `<app-keyword-filter>` with `search.util.ts`,
`<app-source-links>`, `<app-disregard-control>`, `<app-answer-feedback>`) are
listed in `.kiro/steering/ui-consistency.md`. No native `<select>` in toolbars
or headers. Icons only through `<app-icon>`, never emojis or Unicode
pictographs. How data loads (the `GET /data` snapshot, what archiving leaves
out) is in `docs/data-loading.md`.

## Design system

`design-system/` mirrors `frontend/src/styles/_variables.scss` and the real
component CSS 1:1. When a token changes, update `design-system/styles.css` in
the same change; when `_ui.scss` changes, update
`components/ui-primitives.html`. Captured screens are recaptured from the
running app with neutral sample data, never hand-edited. **This repo is
public: never commit the claude.ai/design project's URL or id.** Captures and
publishing are the `design-system-update` skill.

## File naming

README files are always named `README.md`, in capitals, never `readme.md`
or `Readme.md`, in every folder.

## Git workflow

Work directly on `main`. No feature branches and no pull requests unless the
user asks: one person works on this repository, and reverting a few commits is
the recovery plan. That makes small, focused commits matter, so prefer several
of them over one large one.

- **Commit on `main`** as soon as a change is verified. Stage only the files
  that belong to the change, never `git add .`, and flag any file that may
  contain secrets before including it.
- **Never push** unless the user asks. Pushing is done by the user with their
  own credentials (hardware-key MFA). Do not push through the `gh` token, a
  credential helper, or any other route.
- Prefer a new commit over `--amend`. Never use destructive git commands
  (`reset --hard`, `push --force`, `clean -f`, `branch -D`) without explicit
  approval, and do not rewrite history that was already pushed.
- Leave git config and hooks untouched (no `--no-verify` unless asked).
- Before a `terraform apply` that deploys the frontend, check `git status`:
  the working tree is what gets built, so commit or mention anything
  uncommitted first.

### Commit messages

These rules apply to commit messages (and to a PR title, if the user asks for a PR). The convention
lives in `.vscode/settings.json`
(`github.copilot.chat.commitMessageGeneration.instructions`) — this is the
same rule; if one changes, update the other.

- One subject line, imperative mood, **max 72 characters**, no body, no
  bullets, no `Co-Authored-By` or other trailer. Add a short body only when
  the change is genuinely too complex for the subject alone.
- Conventional Commits prefix: `feat`, `fix`, `docs`, `style`, `refactor`,
  `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- Optional scope = the top-level area that changed: `frontend`, `backend`
  (Terraform and Lambda code — never `infra`/`terraform`), `design-system`,
  `docs`. Several areas join with `+`: `feat(frontend+backend): …`.
- Summarize the essence; split unrelated changes into separate commits
  rather than listing them in one subject.

Examples: `feat(frontend): add backup page with one JSON per table`,
`fix(frontend+design-system): show the active certification in the switcher`.
