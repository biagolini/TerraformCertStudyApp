# Frontend

Angular 21 standalone SPA (Signals, no NgModules), TypeScript with SCSS, plus Angular Material for a few dialogs and spinners. It is a purely static build: `ng build` emits static assets uploaded to S3 and served through CloudFront. There is no SSR and no backend logic in the frontend, so every dynamic operation is an authenticated call to API Gateway.

## Bootstrap and Shell

`src/main.ts` bootstraps `AppShellComponent` with `appConfig`. The shell is deliberately thin: `<router-outlet />` plus a blocking "Refreshing session" overlay driven by `AuthService.reauthenticating()`.

`src/app/app.config.ts` provides the router with `withComponentInputBinding()` (route params bind straight into component inputs), global browser error listeners, and async animations.

The authenticated layout lives in `AppComponent`: a sticky header (brand linking to Home, a breadcrumb to the open certification, the contextual offline and import indicators, the user's optional shortcuts, and Settings) and a nested `<router-outlet />`. The optional shortcuts (`HEADER_ACTIONS` in `core/models/header-action.model.ts`: home, costs, profile, theme, sync, sign out) come from `AppSettings.headerActions`, which lists the visible ones in order and is empty by default; Settings is always rendered last and is not configurable, and the sync button still appears while a sync is failing even when it is turned off. `.shell` uses `overflow-x: clip` because any child wider than the viewport made iOS Safari zoom out and show a dark strip on the right. There are no overlay drawers any more: Settings is a route, opened and closed by the same header gear (closing steps back in history to the page it was opened from, or goes Home when Settings was opened directly), and switching certification happens from Home or the workspace header. The shell also hosts the app-wide image lightbox (`LightboxComponent`, driven by `LightboxService`), which every rendered Markdown image opens on click.

## Routing

Routes live in `src/app/app.routes.ts`. Every page is lazy-loaded with `loadComponent`.

| Path | Component |
|------|-----------|
| `/login` | `LoginComponent` (`loginGuard`) |
| `/` | `HomePageComponent`: my certifications, catalog, add/edit certification, starter kit |
| `/profile` | `ProfilePageComponent` |
| `/settings` | `SettingsPageComponent` (wraps `SettingsComponent`) |
| `/costs` | `CostsPageComponent` |
| `/notes[/:noteId]` | `NotesPageComponent` in global mode: every note, with filters by provider, certification and missing association (same component as the workspace tab, see Study Notes) |
| `/exam/:packId` | `ExamWorkspaceComponent`, the certification workspace; children below |
| `…/banks` | `BanksPageComponent` (banks grouped by author; ordered through `bank-sort-menu.component.ts`: name in natural order, number of questions or last updated, ascending or descending, `sortBanks` in `core/models/bank.model.ts`; saved in `AppSettings.bankSort`, default name A to Z) |
| `…/banks/:bankId[/:questionId]` | `QuestionsPageComponent` (`bankId` = `all` for every bank) |
| `…/import[?author=]`, `…/import/:bankId` and `…/import/:bankId/:jobId` | `ImportHubPageComponent` (pick author + practice exam, import history), `ImportExamPageComponent` (upload and process files of that one exam), `ImportReviewPageComponent` |
| `…/quiz` | `QuizComponent` (setup, runner, results, history) |
| `…/performance` | `PerformancePageComponent` |
| `…/notes[/:noteId]` | `NotesPageComponent` / `NoteEditorComponent`, the notes shown in that certification |
| `…/transcripts[/:scriptId]`, `…/chat[/:chatId]`, `…/export` | transcripts, tutor chat, export, all scoped to the certification |

The `/exam/:packId` route runs `packIdResolver`, which waits for the first pack load and then makes the URL's pack the active one (`SettingsService.activePackId`) before any child renders, so every pack-scoped service (questions, banks, notes, chats, scripts, quiz) already points at it. An unknown id redirects to Home. A bare `/exam/:packId` (no tab) hits `firstWorkspaceTabGuard`, which redirects to the first tab the user has visible in their chosen order (`SettingsService.orderedNavItems` minus `hiddenNavTabs`), not a hardcoded `banks`, so a student who put Mock exams first and hid Question banks lands on Mock exams. The router uses `paramsInheritanceStrategy: 'always'`, so child pages receive `packId` as a component input. `core/utils/routes.util.ts` builds these URLs.

The workspace tab bar is user-configurable: `SettingsService.orderedNavItems()` drives which tabs show and in what order (`NAV_ITEMS` in `core/models/nav-item.model.ts`: `banks`, `quiz`, `performance`, `notes`, `transcripts`, `chat`, `export`).

The quiz question toolbar is configurable the same way, through `QUIZ_TOOLS` in `core/models/quiz-tool.model.ts` plus `hiddenQuizTools` / `quizToolOrder` / `quizToolbarRows` in `AppSettings`: Settings picks which buttons show, their order, and how many rows (up to 3) they are split over on phone-width viewports (desktop always renders one row), and `splitQuizToolRows` only materializes a row when there is at least one button for it. Every tool renders regardless of scroll position (`checkAnswer` only in instant-feedback mode); `pauseExam` parks the session as IN_PROGRESS and returns to the mock exam list. The default is 2 rows, and `migrateSettings` (keyed on `AppSettings.layoutVersion`) applies changed layout defaults once to settings saved before them, because every save writes the whole settings object.

In instant-feedback mode every question has its own clock whenever the certification has a duration and an official question count. The budget is `QuizService.perQuestionSeconds`: (exam duration + accommodation, if the session uses it) / the exam's official question count, never the session's own count, so two 75-question exams with different durations get different budgets. The header pill counts down the question's total time (earlier visits included) and, past zero, counts the overtime up with a `+`. The `+` keeps a hidden slot and the digits a minimum width of the full budget, so the pill does not widen (and shift the layout) when it turns to overtime. The moment a watched clock crosses zero (this question's clock in instant mode, the exam clock in exam simulation), the screen edge blinks red for one second (`.time-up-flash`, a steady border under reduced motion) and nothing else stays on screen. The question toolbar is always `position: sticky` under the header, so it pins the moment its top edge reaches the header and unpins when scrolling back up; an IntersectionObserver (root shrunk by the header height) only tracks that state for the shadow and the scroll rule below. The Next buttons (the floating toolbar's and the ones under the question) scroll the page back to the top only when the toolbar is floating, so a long question that was scrolled down opens at its start. The scroll runs after the next question renders and is instant, not smooth: a smooth scroll started before the render was dropped by WebKit when the page height changed, and the page stayed down. After "Check answer" in instant-feedback mode, a centered badge (green check, amber check for partial credit, red X) pops in for about a second and fades (`.verdict-flash`, never blocks taps, announced to screen readers); Settings can turn it off (`AppSettings.quizVerdictFlash`, on by default). In instant-feedback mode a header button shows or hides the item navigator; the choice is saved in the user's settings (`AppSettings.quizNavigatorOpen`, shown by default) and synced like the rest of them. It stops at the check, and revisiting a checked question adds nothing. Clicking the pill asks for confirmation and then `resetCurrentQuestionTime` zeroes that question's time, which is the value saved in the attempt and shown in Performance. After the check, the time spent appears between the verdict dot and the domain badge: green within the budget, red over it. Exam simulation keeps its optional whole-exam clock.

While a session is running on the `quiz` tab, `ExamWorkspaceComponent.focusMode` hides the certification header and tab bar so the question gets the screen. In the runner, a clearly horizontal swipe on the question moves to the next or previous question with a carousel slide (ignored while text is selected, inside inputs, code blocks and tables), and the left/right arrow keys do the same on a keyboard.

`authGuard` does two things: `AuthService.ensureTokenValid()` and then waits (up to 10s) for `StorageService.ready()`, so a page never renders against a half-loaded local store.

## Data Hierarchy

**Certification (`Pack`) → Question banks (`QuestionBank`) → Questions.** A bank is one practice exam of the certification, identified by `author` (instructor, vendor or the user) and `version`, with an optional source link and notes; there is no separate bank name, the UI label is "author · version" (`bankLabel`). The certification is never typed by the user: it comes from the workspace URL. Transcripts, chats, import jobs and mock-exam attempts also belong to a certification through `packId`; notes use a `scope` instead and can show in several (see Study Notes). Adding a question or importing a file always targets a bank; if a certification has none yet, `BanksService.ensureDefault` creates one. Mock exams draw from the selected banks (none selected = all). `QuestionsService.visible` is what the question browser lists: the active certification narrowed by `bankFilter` and `domainFilter`.

## Project Structure

```
frontend/src/app/
├── app-shell.component.ts    # bootstrapped root: router-outlet + reauth overlay
├── app.component.ts          # authenticated layout: header, tabbar, overlays
├── app.routes.ts / app.config.ts
├── core/
│   ├── services/             # injectable state + API access (see below)
│   ├── models/               # question, pack, quiz-attempt, import-draft, settings, ...
│   ├── utils/                # prompt builders, question parsing, text-range (annotations)
│   ├── i18n/                 # en/pt/es/it dictionaries + i18n.service
│   ├── guards/               # authGuard, loginGuard
│   └── resolvers/            # packIdResolver
├── features/                 # home, workspace, banks, questions, question-input, question-list,
│                             # review-viewer, quiz, tutor, performance, notes, profile,
│                             # chat, transcripts, import-exam, import-review, export, settings,
│                             # packs (certification editor), costs, login
└── shared/                   # reusable components (dialogs, badges, pills) + pipes
```

Convention: a feature folder owns its page component plus the components only it uses; anything reused by two or more features moves to `shared/`. Components are standalone, use `ChangeDetectionStrategy.OnPush`, and keep template and styles inline in the `.ts` file.

## Key Services

All services live in `core/services/` and are `{ providedIn: 'root' }` singletons holding state in Signals.

| Service | Purpose |
|---------|---------|
| `AuthService` | Cognito SRP login, token refresh, session restore, offline retry |
| `BedrockService` | Streams reviews/refinements, chat, the mock-exam tutor and the note copilot via `POST /converse`, plus `/review` and translation (translations cached per content and target language for the session) |
| `StorageService` | Offline-first data layer: device copy in IndexedDB (dataset, note bodies, attempts), a durable outbox of per-item writes pushed to `/data/*`, sync (push then pull) on boot, foreground, `online`, retry timer and "Sync now"; `apiFetch` for other authenticated calls. See [data-loading.md](./data-loading.md) |
| `SyncLogService` | Diagnostic log of boot and sync events (counts only), kept in IndexedDB; "Copy diagnostic log" in the sync pill |
| `AppUpdateService` | Service worker lifecycle: update checks on start and foreground, new version used from the next start |
| `ModelsService` | Fetches available models from `GET /data/models` with static fallback |
| `QuestionsService` | Local state for questions (CRUD, selection, domain breakdown); `applyCorrection` stores a "Suggest correction" fix through `POST /data/questions/{id}/correction` and swaps the local copy |
| `PacksService` | Certification (pack) CRUD, active certification, `lastStudiedAt`; deleting purges the local copy of everything it owns (the API cascades) |
| `BanksService` | Question bank CRUD, grouping by author, default bank on demand |
| `CatalogService` | Reads `public/examples/index.json` and turns a catalog entry into a certification draft |
| `NotesService` | Note metadata (synced) plus body load/save and image upload through `/data/notes/*`; `notes` is what the active certification shows (by `scope`), `all` is every note, `planPackDeletion` previews a certification delete |
| `ProfileService` | Student profile and per-certification track status |
| `StarterKitService` | One-click sample certification, bank, questions and welcome note |
| `BackupService` | Full JSON export of the account |
| `LightboxService` | App-wide image viewer state |

Icons: every icon is `<app-icon name="…">` (`shared/components/icon.component.ts`, outline SVGs); emojis and Unicode pictographs are not used (`scripts/check-no-emoji.mjs`, see `.kiro/steering/ui-icons.md`).
| `QuizService` / `QuizAttemptsService` | Quiz run state (bank selection, clock, answers, annotations, flags, tutor Q&A, pass mark) and persisted attempts; up to 5 in-progress attempts can be open and switched between via "Save and exit". A session left open in one certification is parked when another certification's mock-exam tab opens. The resume list, history, results, performance history and export all name the banks each session draws from (`QuizAttempt.bankIds`, or "All banks"), resolved through `core/utils/attempt-bank-label.util.ts` |
| `ChatService` | Chat session CRUD, message append/streaming, summary management |
| `ScriptsService` | Transcript CRUD |
| `SettingsService` | User preferences (interface language, nav order, quiz toolbar layout, translation target) |
| `UsageService` | Token usage / cost records for the Costs page |
| `ImportExamService` / `ImportReviewService` | Bulk import upload, job polling, draft review |
| `ExportService` | Build Markdown content, download files, ZIP for multi-file exports |
| `ImageAssetService` | Presigned GET URLs for question images |
| `SourcePdfService` | Opens an imported question's original exam paper or answer key PDF on its page (`#page=N`); each file is downloaded once per session and kept as a Blob URL, and a mock exam prefetches the PDFs of the questions it drew |
| `QuestionEnrichmentService` | On-demand enrichment of an existing question |
| `ThemeService` / `ViewportService` | UI concerns (theme toggle, viewport queries) |

## Internationalization

`I18nService` exposes `lang` as a computed signal over `SettingsService.interfaceLanguage()` and picks a dictionary from `{ en, pt, es, it }`.

Translation is called directly in templates as `i18n.t('some.key')`, deliberately not through a pipe: reading a signal inside a template expression is what OnPush change detection tracks, so switching language re-renders every consuming view automatically. `t()` supports `{{param}}` placeholders via a params object and falls back from the active language to English to the raw key, so a missing translation degrades instead of breaking.

When adding user-facing text, add the key to all four dictionaries (`core/i18n/en.ts`, `pt.ts`, `es.ts`, `it.ts`). `core/i18n/i18n.spec.ts` fails if a dictionary is missing an English key or a dynamic enumeration key, and `node scripts/check-i18n-keys.mjs` (from `frontend/`) fails if a literal `i18n.t('…')` or `i18n.tt('…', track)` key used in code is missing from English.

**Study-track wording.** Where the wording differs between a certification and a concurso, templates call `i18n.tt('some.key', track)` instead of `t()`. For the concurso track it returns the `some.key.concurso` entry when one exists and the plain key otherwise; for the certification track it is exactly `t()`. Inside a workspace the track is the container's (`PacksService.activeTrack`, exposed to components as `studyTrack`); on Home and Profile it is the profile's goal (`ProfileService.goal`). Add an override only where the text actually changes, in all four dictionaries; `i18n.spec.ts` fails on an override without a base key, so never give a regular key a name ending in `.concurso`. The track model and its per-track config live in `core/models/study-track.model.ts`; see `docs/study-tracks.md`.

## Cognito Authentication

Auth uses `amazon-cognito-identity-js` directly against the User Pool, with no hosted UI in the normal flow. `AuthService` builds a `CognitoUserPool` from `environment.cognito.userPoolId` and `clientId`, and `login(email, password)` runs the SRP flow via `authenticateUser`. A sign in the shared pool refuses for lack of access (`ACCESS_DENIED`) shows "This account does not have access to Studium". A first-login `newPasswordRequired` challenge is surfaced so the UI can call `completeNewPassword`.

`getValidToken()` is the single entry point for a usable JWT. It calls `user.getSession()`, which transparently refreshes the id token with the refresh token when needed. Studium's app client in the shared user pool issues 12-hour access/ID tokens and a 30-day refresh token (see `aws_cognito_shared.tf`), so a normal study session does not need a refresh round trip. State is exposed as signals: `isAuthenticated`, `ready`, `reauthenticating`, `offline`, `nextRetryAt`, `currentUserEmail`.

Offline handling matters here: a failure to reach Cognito is distinguished from a genuine auth rejection (the library throws a literal `Network error`, or `navigator.onLine` is false). On a network failure the app stays on the current screen, flips `offline`, and retries silently every 30 minutes or immediately on the browser `online` event. Only a genuinely invalid session redirects to `/login`.

`AuthService` also registers a token provider into `StorageService` (`setTokenProvider(() => this.getValidToken())`), so background sync always fetches a fresh token instead of reusing a cached one that may have expired.

## API Gateway Integration

`environment.apiUrl` is the API Gateway stage URL. Every authenticated request is a `fetch` carrying the Cognito **id token** as `Authorization: Bearer <idToken>`; there are no API keys in the client.

On the infrastructure side, API Gateway declares a `COGNITO_USER_POOLS` authorizer bound to the shared pool's ARN (the Lambdas additionally require `aud` to be Studium's client id), and protected methods set `authorization = "COGNITO_USER_POOLS"` with that authorizer id (CORS preflight methods stay `NONE`). The token is therefore verified by API Gateway before any Lambda runs, which is why the frontend never validates signatures itself: `decodePayload()` is used only to display the logged-in email.

Endpoints consumed: `/converse` (streaming NDJSON, read incrementally), `/review`, and `/data/*` for CRUD plus imports, presigned upload/download URLs, model discovery, usage, and budget.

## Environment Configuration

`src/environments/environment.ts` holds `apiUrl` and the `cognito` block. It is **gitignored** because it contains real deployed identifiers; `environment.example.ts` is committed with placeholders. For local development, copy the example and fill it in. During deploy the file is generated automatically, so never hand-edit it expecting the value to survive an apply.

## Local Development

```bash
cd frontend
npm install --legacy-peer-deps   # see README for the ERESOLVE reason
npm start                        # ng serve on http://localhost:4200
npm run build                    # production build
npm test                         # vitest unit tests
```

Tests run on Vitest with jsdom (`ng test`, builder `@angular/build:unit-test`), with specs colocated as `*.spec.ts`.

## Review Prompt Engineering

The review system prompt is built in [`core/services/bedrock.service.ts`](../frontend/src/app/core/services/bedrock.service.ts) for the interactive "Generate with AI" flow. Bulk-import extraction uses a separate, server-side prompt (see [`backend/infrastructure/lambda/import_extract/prompt.py`](../backend/infrastructure/lambda/import_extract/prompt.py)), and the final explanations are written by the AgentCore review agent. Key characteristics of the interactive prompt:

- **Input parsing instructions:** a structured approach teaching the model to identify question text, options (in original order), and correct answers from raw pasted practice exam text
- **Status marker handling:** explains source-export artifacts (past-attempt status labels) that must be ignored
- **Output format:** fixed Markdown template with Key Concepts, Question, Alternatives, Correct answer, Incorrect answers
- **Language support:** translations in "Question" and "Alternatives" sections; explanations only in the selected language
- **Ordering rules:** alternatives in original order, correct/incorrect in ascending letter order

## Study Notes

**Where a note shows up (`Note.scope`).** A note is not owned by one certification: its scope combines `all` (every certification), `providers` (every certification of a provider, from `Pack.provider`) and `packIds` (specific certifications), and it shows in a certification when any part matches (`core/utils/note-scope.util.ts`). A new note always gets one (inside a certification it starts with that certification, on the All notes page with `all`), and the data Lambda refuses a new note without one. A note with no usable association (no scope, an empty one, the legacy `packId` only, or only links to deleted certifications) behaves as `all` and is flagged: a "No association" badge in lists and an alert in the editor until a scope is saved. The editor edits the scope with `note-scope-editor.component.ts`; opened inside a certification, the scope always keeps covering it (`keepCovering`), so a note cannot be taken out of the certification it is open in. `note-scope-badges.component.ts` shows the scope read-only.

**Only the highest level counts.** A higher level makes the lower ones redundant: `all` covers every provider and certification, and a provider covers its own certifications. In the editor, whatever a higher level already covers is shown as included and disabled (turning on `all` disables every provider and certification; turning on AWS disables the AWS certifications). The badges show only the highest level (a note scoped to AWS and to an AWS certification shows just AWS), and the editor saves the scope without the redundant entries (`simplifyScope`), which also cleans up an older note the next time it is saved. Where the note shows up never changes; the backend accepts a redundant scope, so this rule lives only in the frontend.

**One page, two contexts.** `NotesPageComponent` serves `/exam/:packId/notes` (the notes shown in that certification, `NotesService.notes`) and `/notes` (every note; title, filters and links switch on whether `packId` is set). The editor gets the certification it is open in (`contextPack`, null on `/notes`): inside a certification it cannot delete a note shared with all or a provider (that is done from All notes), and the copilot describes that certification, or on `/notes` the first certification the scope names.

**Deleting a certification.** What happens to its notes is a user setting (`AppSettings.noteDeletion`, Settings, "When a certification is deleted"): by default every note is kept and only loses the link; with "delete the notes that belong only to that certification" those go; with "also delete notes linked to other certifications" shared ones go too, either only when none of their other certifications still exists or always. Notes shared with all or a provider are never deleted this way. The data Lambda applies the rules from the stored settings (`_plan_note_deletion`), `planPackDeletion` mirrors them for the confirmation summary and the local copy, and both have tests for the same cases.

The notes list (`notes-page.component.ts`) filters by search text and tag and sorts through `note-sort-menu.component.ts`: last modified, date created, title (locale-aware, ignoring case and accents) or word count, ascending or descending (`sortNotes` in `core/models/note.model.ts`). The choice is saved in `AppSettings.noteSort` (default last modified, newest first, the order before sorting existed). A toggle beside it shows the list as cards (default) or as a table (title with excerpt, tags, words, created, modified; tags and created are hidden on a narrow phone, and the table scrolls sideways if needed); that choice is saved in `AppSettings.noteListView`. Both settings sync with the rest of the user's settings, so they follow the user across browsers.

`features/notes/note-editor.component.ts` opens a note in reading mode (rendered Markdown with an optional sticky heading index, `note-outline.component.ts`). Its action bar (back, outline, theme, export, copy, history, edit, upload .md, copilot, delete) is sticky under the workspace tabs, like the mock-exam toolbar, so the actions stay in reach on a phone while a long note scrolls; the component measures the bar's height into `--note-bar-height` so the heading index and the review bar stick just below it. "Edit" switches to the Markdown editor; nothing is written until "Save", since every save of the body is an S3 object version listed and restorable in `note-history.component.ts` (newest 250 kept).

- **Images:** the toolbar's "Insert image" button, pasting a screenshot, or dropping image files into the text uploads each image (`NotesService.uploadImage`) and inserts `![name](note/{noteId}/{file})` at the cursor, the same reference syntax question images use. File names are sanitized before upload (`core/utils/upload-filename.util.ts`) because screenshots are often named with spaces and accents.
- **Text theme:** `note-theme-picker.component.ts` sets `AppSettings.noteReadingTheme` (site, light, dark, sepia), applied as a `.reading-theme-*` token class on the note body only.
- **Export** (`note-export-menu.component.ts`, `note-export.ts`): Markdown downloads a `.md`, or a `.zip` with the `.md` and an `img/` folder the links point to when the note has images. Word builds a `.docx` with the images embedded, in Word's "Office" theme with green banded headings. The `docx` library is imported on demand, so it is a lazy chunk and not part of the initial bundle.
- **Upload .md** replaces the note body with a Markdown file (`.md`, `.markdown` or `.txt`, 1 MB max like the API) and saves it at once as a new version, so the previous text stays restorable in History. A new note starts empty and takes its content this way; a note without a title takes the file name. With unsaved edits open, the upload asks first, since it discards them. Relative image links in the file (an exported `img/` folder) are not uploaded and stay as written.
- **Copy** puts the note body on the clipboard as Markdown (the same text the Markdown export writes), to paste in another app or browser. Images keep their stored keys, so they only resolve inside this app.

## AI Assistants in the Workspace

Both use `/converse` streaming and record usage like every other call (`action` = `tutor` or `noteCopilot`, shown on the Costs page). Prompts are in `core/utils/assistant-prompt.util.ts`.

- **Mock-exam tutor** (`features/tutor/tutor-dialog.component.ts`): opened per question from instant-feedback mode and from results. The first user turn carries the full question, the answer key, stored explanations and the student's selection; the system prompt treats the key as authoritative. The conversation is saved on the attempt's answer (`QuizAttemptAnswer.tutor`).
- **Add to summary note** is offered on every mock-exam question, in both modes and before answering, as well as inside the tutor: it pauses the exam, lets the student pick a note (or create one) and opens that note's copilot with the question. Until the answer is shown (an unchecked instant-mode question, or any strict-mode question) the request is built by `buildConceptProposalRequest(..., answerHidden = true)`, which sends the stem and alternatives only: no answer key, stored explanations, selection or tutor conversation, so the copilot cannot reveal what it was never given.
- **Suggest correction** (`features/quiz/question-correction.component.ts`): a button at the end of every mock-exam question (runner and results review) that opens an inline panel, without leaving the page or touching the session. "Copy for AI" copies a fixed instruction, the student's optional description and the question exactly as stored (`QuestionsService.getById`, never the shuffled copy), with a selectable text field as the fallback when the Clipboard API fails. The pasted answer (code fences allowed) is checked by `core/utils/question-correction.util.ts` (parseable, same keys and types, same id, valid alternatives), shown as field-by-field differences, and the student picks how the question counts (correct, incorrect, unanswered). Only "Confirm and save" writes: `QuestionsService.applyCorrection` calls `POST /data/questions/{id}/correction`, then swaps the question in the local copy (`StorageService.replaceQuestionLocal`, no second write) and `QuizService.applyCorrection` swaps it in the session and applies the score choice (`QuizAnswer.scoreOverride`, saved on the attempt answer and honored by `finish()`; in a finished attempt the result is recomputed and saved). Export, banks and later mock exams read the stored question, so they see the corrected text. Attempt snapshots of other, already finished mock exams are not rewritten. Scoring with an override: "correct" counts 1 point and answered, "incorrect" 0 points and answered, "unanswered" clears the selection, so it adds no points and is left out of the answered total (the question still counts in the exam's total). Answers are keyed by question id, so correcting the same question again replaces the choice instead of counting it twice.
- **Note copilot** (`features/notes/note-copilot.component.ts`): side panel of the note editor. The current note is re-sent with every request, one-click actions (polish, exam summary, flashcards, practice questions, explain, outline) are fixed instructions, and replies are only applied to the note when the user clicks insert, append or replace.
  - **Changing the note** never asks the model for the whole note: a long note does not fit in one reply, and a reply cut at the output limit once replaced a note with its first quarter. Whenever a change is asked for (a one-click action such as polish, a request in the student's own words, or a mock-exam concept), the system prompt has the model answer with a short explanation plus targeted edit blocks: `replace_text` (an exact passage of the note and its replacement), `insert_after` a heading, `replace` one section, or `append`. A `replace_text` that names its target in `SECTION` instead of copying it under `OLD` (smaller models do this) replaces that heading's section body, or the one paragraph containing those words. Any reply that carries edit blocks is applied by `core/utils/note-edit.util.ts` to the note text, leaving everything else byte for byte, and handed to the editor as a proposal; the chat shows only the explanation. While a proposal waits for approval, the copilot is given the note with it applied (and told so), so a follow-up such as "shorter" or "in Portuguese" revises the proposal in place; the editor merges it and keeps diffing against the saved note. Each request also carries a short reminder of the edit format (`NOTE_EDIT_REMINDER`), since smaller models drift back to pasting text in a code block over a long conversation. When the last reply has no edit blocks, "Apply to note" (`CONCEPT_APPLY_REQUEST`) asks for the change it described as edits, and a notice says if the note still shows an earlier proposal. New text follows the note's language unless the student asks otherwise. A mock-exam concept sent to a note is not sent on its own: the copilot pre-fills its composer with the request, and the student edits it or just presses Enter; the question, their answer and the tutor conversation go along with that first message.
  - **Reviewing a change:** the editor shows the whole note rendered as formatted text with the changed blocks highlighted (`core/utils/markdown-diff.util.ts`: paragraphs, headings, list items, tables and code fences are compared as whole blocks), removed in red and struck through, added in green, scrolled to the first change. A "Markdown" toggle shows the same change as a raw line diff (`core/utils/line-diff.util.ts`). Nothing changes until the user clicks Approve in the sticky review bar; after approving, Undo puts the previous text back. "Edit before approving" opens the proposed text in the Markdown editor beside the preview, scrolled to the first change, and nothing is saved until Save (Cancel returns to the saved note). In that side-by-side layout each pane scrolls on its own within the viewport.
  - **Truncation guard:** `/converse` reports Bedrock's stop reason in its END event. `BedrockService` passes it to the copilot (`onStop`), and a reply that stopped at `max_tokens` is never applied: the reply is marked as incomplete and its "replace note" button is hidden. Without an explicit `max_tokens`, Bedrock uses a dynamic default that can be much lower than the model's maximum.

## Certification Templates and Catalog

Certification templates are in [`frontend/public/examples/`](../frontend/public/examples/). Home and the certification editor read `index.json`, generated by `frontend/scripts/build_catalog_index.py` from the templates plus the catalog fields kept in that script (`code`, `provider`, `level`, duration, question count, pass mark, accommodation, official URL). Run the script after adding or editing a template; it fails if a template has no catalog metadata.

The catalog covers AWS, Anthropic, HashiCorp Terraform, MongoDB, Kubernetes (CKA), Google Cloud, Azure, CompTIA and LPI certifications.

### Template JSON structure

```json
{
  "name": "Certification full name",
  "description": "Short description (used in AI prompt for classification)",
  "version": "Optional label",
  "color": "#hex",
  "domains": [
    { "name": "Domain Name", "description": "...", "order": 1 }
  ],
  "exportIntroQuestions": "Markdown intro for exported question files",
  "exportIntroTranscripts": "Markdown intro for exported transcript files",
  "exportIntroChat": "Markdown intro for exported chat files"
}
```

## Export System

- **Source of the questions:** always the live questions (`QuestionsService`), also when the source is mock exams: an attempt only contributes which questions and answers to include, never its frozen copy of the text, so a question fixed with "Suggest correction" exports corrected.
- **Single file:** downloads a `.md` with title + `exportIntroQuestions` + questions grouped by domain. When the source is mock exams, it also lists each selected practice exam (`author · version`, date) and, with answers included, attributes every answer to its practice exam
- **Split mode:** toggle "Split into multiple files" → generates a `.zip` containing balanced `.md` parts (each with full title + intro)
- **By domain:** download all questions from selected domains
- **File naming:** `{certification-name}-{suffix}.md` or `{certification-name}-N-parts.zip`
- **Mock exams source, which questions:** `collectAttemptQuestions` (`core/utils/export-plan.util.ts`) merges the chosen attempts into one entry per question (oldest attempt first), converting shown letters back to bank letters (`toSourceLetters`, needed when alternatives were shuffled) and keeping the most recent self-assessment. `ExportComponent` then narrows in this order: the source pool; questions disregarded or opted out by the student are dropped unless their checkbox is on; with the filters on, the status select ("All", "Wrong", "Marked for review", "Wrong or marked") is combined with the self-assessment chips by `matchesFeedbackFilters`; then the exam domains; a hand-picked list, when set, replaces the result. Everything except the hand-picked list is saved per certification in `AppSettings.exportPresets` (`ExportPreset`), with every newer field optional so older presets still load.
- **Mock exams source, what is written per question:** `answerAppendix` appends up to three blocks after each question, each only when asked for and non-empty: "#### Student performance" (`describeAnswerResult`), "#### Student self-assessment" (`describeSelfAssessment`) and "#### Student note" (`describeNotes`), all in `core/utils/answer-result.util.ts`. These blocks are in English on purpose, whatever the interface language: they are written for the AI that turns the file into a podcast, not for the student. See "Self-assessment in mock exams" below.

## Hosting and Deployment

The built site is static and lives in a private S3 bucket named `${project_prefix}-frontend-${account_id}` (`aws_s3.tf`). All four public-access blocks are on, so the bucket is never publicly readable. CloudFront is the only reader: it uses an Origin Access Control with sigv4 signing, and the bucket policy grants `s3:GetObject` to `cloudfront.amazonaws.com` restricted by the distribution's ARN (`aws_cloudfront.tf`).

CloudFront serves `index.html` as the default root object, forces HTTPS, and terminates TLS with the ACM certificate for the custom domain. Client-side routing works because 403 and 404 responses are rewritten to `/index.html` with status 200, so a deep link such as `/exam/<packId>/banks` reaches the Angular router instead of failing at S3.

Deployment is part of the Terraform run. `frontend_deploy.tf` gates it behind `frontend_deploy_enabled` (default `false`, set to `true` in the production environment). When enabled, running `terraform apply` from `backend/environments/production` also updates the site: a `null_resource` whose trigger is `timestamp()` (so it runs on every apply) invokes `scripts/deploy_frontend.sh`, then a second `null_resource` issues a CloudFront invalidation for `/*`.

`deploy_frontend.sh` does three things:

1. Generates `src/environments/environment.ts` from Terraform outputs passed as env vars (API stage URL, Cognito user pool id, client id, Cognito domain, frontend domain).
2. Runs `npm install --legacy-peer-deps` and `npx ng build --configuration=production --base-href="/" --define "BUILD_TIME='<UTC now>'"`. `BUILD_TIME` is read by `core/build-info.ts` and shown in Settings ("App version") as a fixed English line, "Built on 2026-11-09 at 10:26 (Brasília time)", so a phone can tell a stale cached copy from the latest deploy; builds that do not define it (`ng serve`, tests, a plain `ng build`) show "Development build".
3. Syncs `dist/` to the S3 bucket with `--delete`, giving hashed assets a one-year immutable `Cache-Control`, then uploads `index.html` separately with `no-cache, no-store, must-revalidate` so a new release is picked up immediately.

In short: `terraform apply` provisions infrastructure and, with `frontend_deploy_enabled = true`, rebuilds the SPA, replaces the S3 contents, and invalidates the CDN cache in the same run.

## Related docs

- [Question ingestion pipeline](./question-ingestion.md) — how a pasted or generated review becomes a structured `Question`
- [AWS services inventory](./aws-services.md)
- [DynamoDB schema](./dynamodb-schema.md)
- [Architecture overview](./architecture.md)
- [Backend documentation](./backend.md)
- [Mobile Safari touch/click pitfall](./mobile-safari-touch-click-pitfall.md)

## Exam-paper sources

Questions imported from an official exam paper (public-exam containers, see `docs/question-import-pipeline.md`) carry `source`, `status` and `answerSource`. `shared/components/source-links.component.ts` (`<app-source-links>`) renders "Open original question (page N)" and "Open answer key (page N)" plus the official-answer and status badges, and renders nothing for a question without a source. The import review, the question viewer and the mock-exam runner use it; the runner and the viewer show the answer-key link and the official-answer badge only after the answer is checked or revealed. Annulled questions are left out of mock exams (`QuizService.scopePools`).

## Disregarded questions

### Downloading an old version

The version history (`note-history.component.ts`) has "Download" next to "Restore": it downloads the selected version without restoring it, through the same `exportNoteMarkdown` as the note's own export (a `.md`, or a `.zip` with an `img/` folder when it has images). The file name is the note title plus the version's save time (`my-note-2026-12-27-1530.md`), so several versions can be kept side by side. It works for the current version too. Uploading that file back over the note restores its images like any export (see below).

### Exporting every note

The notes list (a certification's notes and the All notes page) has an "Export all (N)" button next to "New note". It exports the notes listed at that moment, so a search, tag or filter narrows it, and N says how many. It loads each body from S3 (four at a time, with "Exporting 3/36…" on the button), then `exportNotesZip` (`features/notes/note-export.ts`) builds one .zip with the same layout as a single-note Markdown export: one `.md` per note at the root, named after its title (numbered when two titles match), and a shared `img/` folder. An image used by several notes is downloaded and stored once. An image that cannot be downloaded keeps its original link; a body that cannot be loaded stops the export with an error rather than leaving that note empty. The file is named after the certification code (or "All notes").

Uploading a .md back over a note ("Replace with .md") undoes the export's image links: `restoreStoredImagePaths` points each `![alt](img/<file>)` at the image the note already stores (taken from its current body), matching the exact export name first and then the name without the export's `-2` numbering. So a note exported, edited elsewhere (for example by an AI assistant) and uploaded again keeps its images, as long as the `img/...` links are kept. Any `img/...` link left after that refers to an image the note does not store (for example one an AI assistant added, or a renamed file). Before saving, the editor lists those (`missingLocalImages`) with their file name and alt text, and offers "Add image" for each: an attached file is uploaded to the note's images and the link points at it. Every image not attached is replaced by a short quoted notice in the text, in the interface language ("Image xyz.png referenced in the import was not found in storage." plus "Description provided for the image: ..." from the alt text), so the saved note never keeps a link that cannot load (`resolveMissingImages`). Cancel leaves the note unchanged.

### Page width inside a workspace

Everything under `/exam/:packId/...` is as wide as the workspace header and tabs above it (`exam-workspace.component.ts` caps the workspace at 1280px). Pages built on `.ui-page` get that through the `.ws-body .ui-page { max-width: none }` rule in `_ui.scss` (the 1180px cap still applies to global pages such as Home, Settings and Profile, which have nothing wide above them), and the workspace screens with their own card (mock-exam setup, runner and results, import hub, upload and review, note editor) set no max-width of their own. Only modals and individual controls keep a fixed width.

### Mock-exam results and history

The results screen (also opened from the history) lists every question collapsed; expanding one shows its stem first, then the student's note on that question ("Your note", only when there is one), the alternatives with their comments, the general comment, the correction panel and the self-assessment ("How sure were you?" / "Tell what happened"). The stem and the alternatives show the highlights and strike-throughs made during the exam (`<app-annotated-text>`, saved on each attempt answer); since those offsets only fit the text they were made on, they are applied only while the text still matches the attempt's snapshot (`stemSnapshot` / `alternativesSnapshot`). The highlighter colors are the `--mark-bg` / `--mark-fg` tokens, shared with the runner. The results and history cards take the workspace's full width, like the header above them.

### Choosing alternatives in a mock exam

`nextSelection` (`core/utils/answer-selection.util.ts`) decides what a click on an alternative does, and `QuizService.toggleOption` applies it with the rules from Settings (Mock exam section, in this order): "Single-answer questions: block a second choice" (`AppSettings.quizLockSingleSelect`, off by default, so a new pick replaces the old one) and "Multiple-answer questions: block choosing more alternatives than the question asks for" (`quizLimitMultiSelect`, on by default). Clicking a selected alternative always unselects it, and picking fewer than required is always allowed; scoring does not change. A refused click shows a short message above the alternatives for a few seconds ("This question allows only N choices..." or "This question has a single answer...").

The question copy (`formatQuestionForCopy`, the runner's copy button) ends with a "Student note" section holding the student's note on that question, only when there is one. It is added whether or not the answer is revealed, since it is the student's own text.

### Keyword filter

The question bank search and the mock-exam setup share one keyword filter: the logic is `core/utils/search.util.ts` (`filterByKeywords`, `searchQuestions`) and the control is `<app-keyword-filter>` (`shared/components/keyword-filter.component.ts`). Keywords are separated by commas; matching ignores case and accents and never looks at image file names. Two options, stored once in `AppSettings.keywordOptions` so both screens behave the same: all keywords or any keyword, and whether a multi-word keyword ("vpc endpoint") is searched word by word anywhere in the question or as an exact phrase. The text searched is the title, domain, stem, alternatives with their comments, the general comment and the metadata. Once something is typed, a count line under the box shows how many questions pass out of how many were considered ("5/75", with "5 of 75 questions match", announced to screen readers through `role="status"`): in the bank, out of the questions being searched (the bank view, or every certification); in the mock exam, out of the selected banks' questions before the domain filter. In the bank, results are ranked by how many terms were found; in the mock exam the filter narrows the pool before the domain filter and the count, and is saved on the attempt as `QuizSettings.keywords`.

### Hiding images

`AppSettings.hideQuestionImages` replaces every image of a question with an "Image hidden" placeholder (and skips fetching it), for studying without the visual hint. It is toggled from the question viewer header and from the mock-exam toolbar (`hideImages` in `QUIZ_TOOLS`, so it can be hidden or reordered in Settings like the other tools); both read the same setting. `MarkdownRendererComponent` takes it as its `hideImages` input.

A student can mark a question as not counting, with a reason (outdated content, not on the exam, other), from the mock-exam runner or the question viewer (`<app-disregard-control>`). In the runner it sits in the feedback area under the toolbar and, in an instant-feedback exam, appears only once the answer is checked (see "Self-assessment in mock exams"). The reason is stored on the question (`Question.disregarded`) and, in the running attempt, as `excluded: true` on that answer. `QuizService` leaves excluded answers out of the live score, the domain breakdown and the saved `totalScore`/`maxScore` (`attemptTotals`), and leaves disregarded questions out of new mock-exam draws; resuming a paused attempt also stops counting a question disregarded meanwhile. Finished attempts are not rescored. Performance (`domainMastery`) skips excluded answers. The Export page leaves disregarded questions out by default, with "Include disregarded questions (N)" shown whenever the source has any; the choice is kept in the export preset (`includeDisregarded`).

## Archived certifications

A certification can be archived instead of deleted, to take it off Home without losing anything. The three-dot button on its Home card opens the certification dialog; an active certification shows "Archive" in the footer, after "Delete". `PacksService.setArchived` sends any pending edit first (`flushPendingSync`), then writes `archivedAt` and flushes again, so no edit reaches the server after the certification became read-only. It then pulls `/data` again (`StorageService.refresh`), because `GET /data` leaves an archived certification's questions and its exclusive notes out: archiving drops them from memory, and unarchiving loads them back. Home shows their counts from `StorageService.archivedQuestionCounts` / `archivedNoteCounts` (sent by the server), and the backup fetches them on demand (`fetchArchived`), so it stays complete. Its workspace opens without them until it is unarchived. The whole loading flow is in [data-loading.md](./data-loading.md).

An archived certification is left out of Home's list and of the workspace switcher (except the one open now). "Show archived (N)" on Home lists them after the active ones, muted. Its dialog opens read-only: a notice says it is archived, every control sits in a disabled `<fieldset>` (collapsed sections still open, so everything stays readable), and the footer offers only Close and "Unarchive", which unlocks the form at once. Its workspace still opens by URL, with a notice and an "Unarchive" button above the tabs' content. Opening it does not update `lastStudiedAt`, and reordering certifications leaves archived ones untouched, since the server refuses any write to them.

The data Lambda refuses every write to an archived certification and its content with `409 PACK_ARCHIVED` (see `docs/backend.md`). `StorageService.checkArchived` recognizes that answer on every write path (per-item sync, the explicit deletes and saves, `apiFetch`, and the import services' calls): it shows the global `<app-archived-notice>` ("Action blocked because this exam is archived. Unarchive it and try again.", closes by itself after 10 seconds) and pulls `/data` again, so a refused local edit does not stay on screen as if it had been saved. It is not counted as a sync error. "Suggest correction" shows the same message. Notes are not blocked, because one note can belong to several certifications.

## Deleting a mock exam

A finished mock exam can be deleted from the Quiz history and from the Performance history table (trash icon). Both call `confirmDeleteAttempt` (`features/quiz/confirm-delete-attempt.ts`), which asks for the same small sum as discarding a paused session (`ConfirmMathDialogComponent`), since there is no undo short of restoring a backup, and then `QuizAttemptsService.discard`, the same `DELETE /data/attempts/<id>` the paused-session discard uses. The attempt leaves the history, Performance and the Export source list; the questions are untouched, and an export preset that named it simply ignores the missing id. A failed request shows an error above the list and keeps the attempt.

## Self-assessment in mock exams

The goal of a mock exam is to find what the student does not know, and the export feeds an AI-generated podcast, so the student can say how each answer went (`<app-answer-feedback>`, `shared/components/answer-feedback.component.ts`, model in `core/models/answer-feedback.model.ts`). Everything is optional, and it appears only once the result is known: in an instant-feedback exam right after "Check answer", in a strict exam on the results screen. It asks "How sure were you?" (I was sure, I was in doubt with the other letters the student hesitated over, I guessed), and under "Tell what happened" (folded by default) the causes (do not know the concept, could not apply it, confused two similar concepts, slipped on a detail, trick or misread and understood now, out of time or rushed) and one export decision whose visible option follows the result: "Include, even though I got it right" for a right answer, "Don't include, even though I got it wrong" for a wrong one. "Mark for review" stays a separate control (runner action bar and results screen): it marks a question the student wants to come back to, for example after a shaky answer, and feeds the navigator and results filters as well as the Export "marked for review" filters.

In the runner the panel sits in a feedback area right under the toolbar (and the note), not below the question: revealing the comments makes the page longer, and up there it stays in place next to "Next". "Disregard this question" lives in the same area and, in an instant-feedback exam, also waits for the result; a strict exam shows it from the start, because its runner never reveals anything and a finished attempt is not rescored. "Suggest correction" stays below the question but only appears once the answer is revealed, since it copies the question with its answer key (a strict exam offers it on the results screen).

The question note has a "Save note" button. It sends the in-progress session at once (`QuizService.saveNow`) instead of waiting for the debounced sync, is disabled while that request is out and whenever the server already confirmed this exact text (`currentNoteUnsaved`, fed by every confirmed in-progress save, automatic ones included), shows "Saved" once confirmed, and on failure shows an error and becomes clickable again.

It is stored on the attempt's answer (`QuizAttemptAnswer.feedback`, doubt letters as shown), not on the question, because the same question can be taken again and felt differently. `QuizService.updateCurrentFeedback` saves it with the debounced in-progress sync and `updateFinishedFeedback` patches and saves a finished attempt. All of it happens after the question clock froze (instant mode) or the exam ended (strict mode), so it costs no exam time.

On the Export page (mock exams source), a question left out by the student stays out whether or not the filters are on, with "Include questions you chose to leave out (N)" to bring them back (`includeOptedOut`). With the filters on, each self-assessment tag found in the source is a chip that cycles through neutral, add (its questions join even when the status filter leaves them out) and drop; drop beats add, and the student's own "include" beats both (`matchesFeedbackFilters`). When several attempts are merged, the most recent self-assessment counts. Step 3 adds "Include my self-assessment" (on by default, a "#### Student self-assessment" paragraph written for the podcast AI, such as "The student said they were torn between their answer and C and D") and "Include my note" (off by default, the note typed in the runner, verbatim under "#### Student note"); before this, the note was never exported. All of it is kept in the export preset (`feedbackFilters`, `includeFeedback`, `includeNote`).

