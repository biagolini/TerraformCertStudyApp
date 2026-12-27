# Study tracks (study goal modes) and the rename to Studium

Status: design approved. Implemented: phase R (rename and domain switch) and phase B (track model, goal chooser, goal in Profile, track in the container editor, concurso wording, Home without catalog in concurso mode). Phase E (exam paper and answer key as separate PDFs) is implemented too, with the question `status`, `answerSource` and `source` fields it needs, ahead of phases C and D (see `question-import-pipeline.md`). Not yet: phases C and D.

The app is being renamed from Cert Study Assistant to **Studium**, because it is gaining a second study goal: public-service exams (civil service and other public selection exams, in any country), next to IT certification exams. In code and data this track is called `concurso` (the value is already stored, so it is not renamed); in the UI it is "public exam" in English and the usual local term in each language (concurso in Portuguese and Spanish, concorso in Italian). This document covers both: the study track model (sections 1 to 8) and the rename plan (section 9).

## 1. The track model

A **study track** says what kind of exam a container prepares for. It is one typed union with one config object per value, defined in a single file, `frontend/src/app/core/models/study-track.model.ts`:

```ts
export type StudyTrack = 'certification' | 'concurso';
export const STUDY_TRACKS: readonly StudyTrack[] = ['certification', 'concurso'];

/** Unset, unknown or malformed values all mean 'certification' (today's behavior). */
export function resolveTrack(value: unknown): StudyTrack;
export function trackOf(pack: Pick<Pack, 'track'> | null | undefined): StudyTrack;

export interface StudyTrackConfig {
  id: StudyTrack;
  /** '' for certification, so every existing key is used as is; 'concurso' selects `<key>.concurso` overrides. */
  i18nVariant: '' | 'concurso';
  showCatalog: boolean;            // Home catalog of suggested certifications
  showStarterKit: boolean;         // certification starter kit
  showEcosystemInterests: boolean; // Profile "ecosystems of interest"
  questionTypes: QuestionType[];   // offered in the question editor
  defaultQuestionType: QuestionType;
  scoringRules: ScoringRule[];     // offered in the container editor
  defaultScoringRule: ScoringRule;
  /** Used when the student left Output language on "Same as input". */
  defaultOutputLanguage: '';
  /** Review agent: AWS documentation grounding (mcp_aws_docs through the Gateway). */
  awsDocGrounding: boolean;
  /** Related-services extraction (vendor services/products a question is about). */
  relatedServices: boolean;
  maxDomains: number;
}

export const STUDY_TRACK_CONFIG: Record<StudyTrack, StudyTrackConfig>;
```

| Setting | `certification` | `concurso` |
|---|---|---|
| `i18nVariant` | `''` (existing keys) | `'concurso'` |
| `showCatalog`, `showStarterKit`, `showEcosystemInterests` | true | false |
| `questionTypes` | multiple choice | multiple choice, Certo/Errado |
| `scoringRules` (default first) | percent | percent, net (each wrong answer cancels a right one) |
| `defaultOutputLanguage` | `''` | `''` (same as input) |
| `awsDocGrounding`, `relatedServices` | true | false |
| `maxDomains` | 20 (today's `MAX_PACK_DOMAINS`) | 40 (an official exam notice often lists more subjects than a certification has domains) |

Components never test `track === 'concurso'`. They read `STUDY_TRACK_CONFIG[trackOf(pack)]`, so a third track is a new union member plus one config entry, one i18n variant and, where it needs one, one prompt variant. The Python side has a matching small helper (`resolve_track(pack)`) in each Lambda or agent module that needs it (no shared layer exists, see root `CLAUDE.md`), with the same rule: anything other than the literal `"concurso"` is `"certification"`.

### Which track applies where

The container's own `track` drives everything inside its workspace (`/exam/:packId/...`): labels, question types, scoring, prompts, import. The profile's `studyGoal` is the default for new containers and drives the global screens (Home, Profile, All notes, Backup, Settings), where there is no single container. A student can hold both kinds of container; Home lists all of them and shows a small track chip on each card only when both kinds exist.

## 2. New optional fields and their defaults

Every field below is an optional property inside the existing JSON `data` blob of an existing item. No table, GSI or key pattern changes. `lambda/data/app.py` stores `PUT /data/profile`, `/data/packs/{id}` and `/data/questions/{id}` bodies as is (verified: no field whitelist), so the write path needs no change for them. The places that do rebuild payloads field by field are listed in section 2.5.

### 2.1 `StudentProfile` (`PROFILE`)

| Field | Type | Missing means |
|---|---|---|
| `studyGoal` | `StudyTrack` | Not chosen yet. Read as `'certification'` everywhere except the first-login check. |

### 2.2 `Pack` (`PACK#{id}`)

| Field | Type | Missing means |
|---|---|---|
| `track` | `StudyTrack` | `'certification'` |
| `examBoard` | string, the organization that runs the exam | none |
| `agency` | string, the public agency holding the exam | none |
| `position` | string, the position the exam selects for | none |
| `examDate` | ISO date `yyyy-mm-dd` | none |
| `scoringRule` | `'percent' \| 'net'` | `'percent'` (today's rule) |
| `netScoreFloor` | `'none' \| 'zero'` | `'none'` (see 4.2) |
| `annulledPolicy` | `'exclude' \| 'credit'` | `'exclude'` |
| `PackDomain.minScorePercent` | number 0..100 | no minimum for that discipline |

Existing fields are reused rather than duplicated: `examTotalQuestions`, `examDurationMinutes`, `passingScorePercent` (overall minimum under the net rule), `allowPartialCredit` (percent rule only), `domains` (the disciplines). `PacksService.normalizeDomains` rebuilds each domain as `{ name, description, order }` and would drop `minScorePercent`; it must copy it.

### 2.3 `Question` (`QUESTION#{id}`, questions table)

| Field | Type | Missing means |
|---|---|---|
| `questionType` | `'multiple-choice' \| 'true-false' \| 'essay'` | `'multiple-choice'` |
| `examBoard`, `agency`, `position` | string | none |
| `examYear` | number | none |
| `examId` | string (which paper: "Prova objetiva 2024, caderno tipo 1") | none |
| `status` | `'valid' \| 'annulled' \| 'outdated' \| 'answer-changed'` | `'valid'` |
| `legalReference` | string, typed or confirmed by the student | none |
| `answerSource` | `'official-key' \| 'student' \| 'inferred'` | no claim (today's behavior: the answer is whatever is marked) |

`'essay'` is reserved only. No editor, runner or scoring UI is built for it, and a question of that type is skipped by the quiz draw.

**Certo/Errado representation.** A `true-false` question is stored with exactly two alternatives, `{ letter: 'C', text: 'Certo' }` and `{ letter: 'E', text: 'Errado' }`, in that order, one of them `isCorrect`, plus `questionType: 'true-false'`. Every alternatives-based path keeps working unchanged: `correctLetters`, `scoreAnswer`, the attempt snapshot, the review Markdown template (`*C. Certo*` matches `OPTION_LINE`), the correction validator (unique letters, at least two alternatives, one correct) and the export. The letters C and E were chosen over A and B because they are the notation answer keys and answer sheets use for these items: when phase E reconciles a key that says "C" for item 51, the value maps to the alternative letter directly, while with A/B a "C" from a key could be silently read as "alternative C" of a multiple-choice question. The statement itself lives in `stem`. The displayed label comes from i18n by type and letter (`question.trueFalse.C`, `question.trueFalse.E`), and the stored text stays "Certo"/"Errado" so any code path that ignores the type still shows something meaningful. Two consequences need code: `shuffleAlternatives` must return a `true-false` question unchanged (otherwise it would relabel them A/B), and `withValidLetters` already accepts C/E (it checks capitals and uniqueness, not sequence).

**Official answer.** In a concurso container the answer is shown as official ("Gabarito oficial") only when `answerSource` is `official-key` or `student`. `inferred` (set by AI extraction, phase D/E) and missing show the answer as "not confirmed" with a one-click "Confirm as official" that sets `student`. AI explanations are commentary and never change `isCorrect` (the tutor and review prompts already say so for certifications; the concurso prompts repeat it). In certification containers nothing changes and no badge is shown.

### 2.4 `QuizAttempt` (`ATTEMPT#...`)

Like `passingScorePercent` today, the rule in force is snapshotted when the attempt starts, so editing the container later never changes a past verdict.

| Field | Type | Missing means |
|---|---|---|
| `track` | `StudyTrack` | `'certification'` |
| `scoringRule`, `netScoreFloor`, `annulledPolicy` | as on `Pack` | percent, none, exclude |
| `domainMinimums` | `Record<string, number>` | none |
| `QuizAttemptAnswer.excluded` | boolean | false (scored) |

### 2.5 Write paths that rebuild payloads and must carry the new fields

| Where | What to change |
|---|---|
| `PacksService.create/update`, `PackDraft` | add the new pack fields; `update` spreads the old pack first, so nothing is lost meanwhile |
| `PacksService.normalizeDomains` | keep `minScorePercent` |
| `lambda/data/app.py` `_CORRECTION_OPTIONAL` | add the new question fields; otherwise "Suggest correction" rejects them as unknown keys |
| `lambda/data/app.py` `update_draft`, `create_draft`, `save_drafts_as_is` | carry `questionType` (and later `answerSource`) from draft to question |
| `lambda/import_explain/app.py` promotion and `_pack_context` | carry `questionType`; pass `track` and the concurso fields to the agent |
| `lambda/review/app.py` | already forwards `pack` as received; the frontend adds `track` to `PackContext` |
| `toPackContext` / `PackContext` | add `track`, `examBoard`, `agency`, `position`, `scoringRule` |
| `export.component.ts` (line ~937) | re-scores with `scoreAnswer`; must use the scoring module of section 4 |

Backup needs no change: it serializes whole items, so new fields travel with them. `BACKUP_FORMAT` stays `'cert-study-backup'` (section 9).

## 3. Screens and texts that change per track

### 3.1 Vocabulary through i18n variants

`I18nService` gets one method, `tt(key, track, params?)`. For a track whose `i18nVariant` is `'concurso'`, it returns the `<key>.concurso` entry when the active dictionary has it, and otherwise the plain `<key>`, through the same English fallback `t()` uses. For the certification track it is exactly `t(key, params)`. So:

- No existing key is removed or renamed; only override keys are added, and only for strings whose wording actually changes.
- An override must exist in all four dictionaries. `scripts/check-i18n-keys.mjs` is extended to scan `i18n.tt(` calls and to fail when a `.concurso` key has no base key; `i18n.spec.ts` already checks that every dictionary has the same keys.
- The variant suffix replaces separate names such as `home.addConcurso`: the call site stays one call with the track as an argument, which is what lets a third track add dictionary entries without touching templates.

Terms in concurso mode (pt / en / es / it), kept free of any one country's legal vocabulary in English, Spanish and Italian: Concurso / Public exam / Concurso público / Concorso pubblico; Disciplina / Subject / Materia / Materia; Banca / Exam board / Tribunal examinador / Commissione; Nota / Score; Gabarito oficial / Official answer key; Certo, Errado / True (Certo), False (Errado). The exact strings are settled in phase B with all four dictionaries.

About 70 strings in `en.ts` mention "certification" and about 40 mention "domain". Not all of them need a variant; phase B lists the ones that do. The areas are:

| Area | Changes in concurso mode |
|---|---|
| Home (`home-page.component.ts`) | title, empty state, "Add concurso"; catalog and starter kit hidden; first-login goal chooser (3.2) |
| Container editor (`certification-dialog.component.ts`) | track control; concurso fields (banca, órgão, cargo, exam date) instead of code, provider, level and catalog; disciplines with optional minimum; scoring rule section |
| Workspace shell and switcher | "Switch concurso", section labels |
| Banks | "Banca" where the bank author is shown, "Prova" for version |
| Questions, question editor, review viewer | "Disciplina"; Certo/Errado editor and rendering; concurso question fields; official-answer badge |
| Quiz setup, runner, results, history | "Disciplina"; Certo/Errado buttons; verdict by rule (section 4) |
| Performance | "Nota" wording, net score axis, discipline minimums |
| Import hub and review | labels; Certo/Errado drafts in the review screen |
| Chat, transcripts, notes copilot | hint texts |
| Profile | goal control; ecosystems hidden; tracker wording |
| Global screens (All notes scopes, Backup, Settings note deletion, quiz "every certification") | follow the profile goal |
| Login, header brand, browser title | "Studium" in both modes (section 9) |

### 3.2 First-login goal chooser

Shown on Home only when `storage.ready()` is true, `profile.studyGoal` is unset and the student has no container. It is an inline step that replaces the empty state (two option cards using the existing card and `ui-*` primitives, plus the existing interface-language segmented control so a Portuguese speaker can switch before reading further), not a modal: Home's empty state is where a new user lands, and a dialog over an empty page would add a step and a new component. Choosing writes `studyGoal` to the profile (creating the `PROFILE` row from `EMPTY_PROFILE` if there is none). The chooser shows the interface-language segmented control above the two options, so the student can switch to Portuguese before choosing; it does not switch the language on its own.

An existing user with data never sees it: with containers present and `studyGoal` unset, the goal reads as certification and nothing is written. A user who once had data but deleted every container would see it again; that matches the stated rule and is harmless.

### 3.3 Where the goal is changed later

Profile, as a `ui-segmented` control at the top ("Study goal"), because the goal describes the student and Profile already holds per-certification status. Settings is about the app's behavior and is not used for it. Changing the goal changes Home's catalog and the default for new containers; it never rewrites the `track` of existing containers (each container's track is changed in its own editor).

## 4. Scoring rules

All scoring moves into one pure module, `core/utils/scoring.util.ts`, used by `QuizService` (live score, `finish()` grading, `snapshotAttempt`, `attemptScoreAtTimeLimit`), `quiz-results.component.ts`, `performance-page.component.ts`, `performance.util.ts` and `export.component.ts`. `scoreAnswer` stays exported with its current signature and behavior, and the percent rule calls it, so the certification path is the same arithmetic as today.

### 4.1 `percent` (default, today's rule)

Per item: 1 for an exact match, 0 otherwise, fractional under `allowPartialCredit` for multi-select. Blank is 0. Total over every scored item; percent = total / scored items. Verdict: pass when percent is at least `passingScorePercent` (default 70). This is today's formula unchanged.

### 4.2 `net` (wrong answers cancel right ones)

Per item: +1 right, -1 wrong, 0 blank. Total = rights minus wrongs. Percent = total / scored items, so it can be negative. `allowPartialCredit` does not apply.

Whether the total may go below zero differs between boards and editais, so it is a container setting, `netScoreFloor`: `'none'` (default) keeps negative totals, which is the arithmetic of the rule and what makes a guessing strategy visible in practice; `'zero'` clamps the final total (and each discipline total) at 0. The floor is applied to totals, never per item.

Verdict: "within the minimums" when the overall percent is at least `passingScorePercent` (when set) and every discipline with a `minScorePercent` reaches it; otherwise the results list the disciplines below their minimum. A mock exam draws a subset of questions, so discipline minimums are expressed as a percentage of that discipline's maximum in the attempt, not as raw edital points; the editor help text says so.

Storage: under the net rule a wrong answer stores `score: -1` in the attempt. Sums, per-domain breakdowns and `domainMastery` then produce net values without a second code path, and `correct` stays `score === 1`. Legacy attempts never contain -1, so they read exactly as before.

### 4.3 Annulled and outdated questions

`status: 'annulled'` items are excluded from scoring by default (`annulledPolicy: 'exclude'`: not counted in total or maximum, marked `excluded` in the attempt, shown as "Anulada"). `'credit'` counts them as right for everyone, which some boards do. `outdated` and `answer-changed` are scored normally; the runner shows a notice so the student knows the key may not reflect current law. Excluded items are still shown in the runner with the notice, because seeing them is part of studying.

### 4.4 Where results show

| Screen | percent rule | net rule |
|---|---|---|
| Results ring and verdict | percent and Pass/Fail against the pass mark (unchanged) | net score "X of Y" and percent, overall and per-discipline minimums met or not |
| Results domain table | unchanged | net per discipline, minimum marker |
| History and Performance | unchanged | net values; chart axis extends below 0 only when a plotted attempt is negative (`scoreChartPoints` clamps to 0..100 today) |
| Performance "pass rate" | unchanged | share of attempts within the minimums |

## 5. AI behavior per track

### 5.1 Rule for every prompt

Each prompt builder gets the track from the `PackContext` of the container the prompt is about (never from the active pack). For `certification` it calls today's builder, unchanged. For `concurso` it calls a separate builder in the same file. Before any prompt file is touched, a golden test records today's certification output for a fixed fixture container, and the same test must pass after the change; that is how "byte for byte unchanged" is verified rather than asserted.

| Prompt | File | Concurso variant |
|---|---|---|
| Question review (generate, refine, import explain) | `agent/review_agent/app.py` + skill | new skill, see 5.3 |
| Mock-exam tutor, note copilot | `core/utils/assistant-prompt.util.ts` | concurso exam context (banca, órgão, cargo, rule), Certo/Errado handling, official key rule |
| Tutor chat and chat summary | `core/utils/chat-prompt.util.ts` | same context |
| Transcript summary | `core/utils/transcript-prompt.util.ts` | takes no pack today; gains an optional track argument |
| Translation | `core/utils/translate-prompt.util.ts` | keep Certo/Errado labels, keep law and court names |
| Suggest correction | `core/utils/question-correction.util.ts` | keep `questionType`, letters C/E and the concurso fields |
| Related services extraction | `enrichment-prompt.util.ts`, agent | not called in concurso (`relatedServices: false`); vendor services mean nothing there, and skipping it saves one model call per question |
| Import extraction | `lambda/import_extract/prompt.py` | concurso variant (phase D): Certo/Errado items, "Questão N" numbering, board layouts |
| Draft title | `lambda/data/app.py` `generate_draft_title` | language default only |

Every one of these calls keeps going through `/converse`, `/review` or the import Lambdas, which already record usage in the costs table and check the monthly budget; no new call path is added.

### 5.2 Concurso rules carried by every concurso prompt

Output in the language of the question when Output language is "Same as input" (the student's explicit choice still wins); awareness of the exam board's style taken from `examBoard`, without assuming any one country's boards; for true/false items, explain why the statement as written is right or wrong, naming the exact word or clause that decides it; the official answer key wins over the model's opinion; and **no invented legal references**: cite a law, article, regulation, court decision or case number only when it appears in the material given (stem, alternatives, stored comments, `legalReference`, the note, the student's message); otherwise say the reference should be checked in the current legislation. The prompts must not assume Brazil: board names such as Cebraspe or FGV and Brazilian citation forms are handled as examples of a general rule, never as the only case.

The concurso track has no default output language of its own (an earlier draft defaulted it to Brazilian Portuguese; that was dropped when the track became country-neutral), so `defaultOutputLanguage` is `''` in both tracks and the existing "same language as the input" rule applies.

### 5.3 Deterministic safety net for legal references

The model is told not to invent references, and code checks anyway, following the project's rule. A small extractor (`core/utils/legal-refs.util.ts`, with a Python twin in the agent) finds citations by pattern: `art.`/`artigo` + number, `Lei` (`complementar`) + number with optional year, `Decreto`/`Decreto-Lei`, `Súmula` (`vinculante`), `Emenda Constitucional`, `Tema`, `Informativo`, and case classes (`RE`, `REsp`, `ADI`, `ADPF`, `HC`, `MS`, `ARE`) + number. It normalizes them (case, `nº`/`n.`, dots in numbers) and compares the citations in the output with those in the source material.

- Streaming paths (review, tutor, chat, copilot): text is never altered mid-stream. When the stream ends, any citation not found in the source is listed under the response in a warning callout ("These references were not in the source material; check them before relying on them"). Removing them could break the sentence, and the student is the reviewer.
- Structured import explain (agent `_explain_structured`): `_problems()` gains a check that returns ungrounded citations as a problem, which triggers the existing one-retry-with-feedback loop. If they persist, the explanation is kept and the draft carries `unverifiedLegalRefs`, shown on the import review screen before promotion.

The check runs only on concurso containers. Its known limit: it cannot tell a correct citation from memory apart from a wrong one, so it flags both; that is the intended trade-off.

### 5.4 Review agent decision (section 3, item 8)

**Decision: concurso reviews go through the same AgentCore review agent, with a mode-specific system prompt and no AWS grounding.**

When `pack.track` is `concurso`, `_build_agent()` builds the system prompt from a new `concurso-question-review` skill (same Markdown template and headings as `cert-question-review`, so `question-parse.util.ts` and the structured explain schema are reused unchanged), does not include `aws-doc-grounding`, does not call `_make_mcp_tools()` (no Gateway handshake, no `mcp_aws_docs` invocation) and skips `_extract_related_services`. The certification path keeps today's code and prompt. The new skill lives outside `skills/` (for example `skills_concurso/`), because `AgentSkills(skills=SKILLS_DIR)` registers every skill folder it finds and would otherwise change what the certification agent sees.

The plain `/converse` path was rejected. Its only saving is the AgentCore Runtime compute, which is billed by consumed vCPU and memory per second with no CPU charge while the agent waits on the model ([AgentCore pricing](https://aws.amazon.com/bedrock/agentcore/pricing/)), so for a review that is mostly model streaming it is a small fraction of the Bedrock token cost, and the tokens are the same on both paths. Against that, it would mean a second copy of the review template in client code, and bulk import explanations (structured output with validation and retry, now also the legal-reference check) exist only in the agent, so concurso imports would need the agent anyway and the two review paths would drift. Skipping the MCP tools in concurso also removes the Gateway calls and the documentation Lambda from those reviews, so concurso reviews end up slightly cheaper than certification ones. The cost of the decision is one container image rebuild when the agent changes, which `terraform apply` already does.

## 6. Home, catalog and starter kit

With the goal set to concurso, Home hides the certification catalog, the quick-start strip and the starter kit, and the empty state offers "Add concurso", which opens the container editor in concurso track with the fields of 2.2 and the scoring rule. No concurso catalog is built (out of scope), and no concurso starter example is added in phase B: it is optional in the brief, it would be one more set of made-up data to keep translated in four languages, and the editor is short enough without it. It can be added later with neutral data ("Concurso de exemplo", "Banca A").

## 7. Backward compatibility

An existing user who never touches the new setting sees the same app with the same data, for these reasons:

1. No stored item is migrated or rewritten. Every read path resolves a missing field to today's value: `trackOf()` and `resolveTrack()` give `certification`, `questionType` gives multiple choice, `scoringRule` gives percent, missing attempt snapshots give today's verdict formula.
2. The goal chooser needs both `studyGoal` unset and zero containers, so a user with data never sees it, and nothing is written for them.
3. `I18nService.tt` with the certification track is exactly `t()`; no existing key changes text.
4. Certification prompts are guarded by golden tests taken before the change.
5. The percent rule is today's `scoreAnswer` and today's totals; the net rule only runs for containers that opt into it.
6. The data Lambda already stores blobs without a whitelist, and the backup format id is unchanged, so old backups and old items stay valid.

## 8. Test plan

Unit tests (Vitest, colocated):

- `study-track.model.spec.ts`: `resolveTrack`/`trackOf` for missing, unknown, wrong-type and valid values; every track has a complete config.
- Compatibility fixture: a dataset shaped like today's (packs, questions and attempts without any new field) asserting certification labels via `tt`, percent scoring, today's verdicts and certification prompts.
- `scoring.util.spec.ts`: percent with and without partial credit (same results as the existing `scoreAnswer` tests); net with all right, all wrong, blanks, mixed; floor `none` vs `zero` on totals and per discipline; annulled `exclude` vs `credit`; discipline minimums met and missed; time-limit re-scoring under both rules.
- Certo/Errado: creation shape, `correctLetters`, shuffle leaves it unchanged, parse and export round trip, correction validation keeps it.
- Prompt golden tests: certification output of every builder in 5.1 equal to the recorded output; concurso builders contain the official-key and legal-reference rules and no AWS wording.
- `legal-refs.util.spec.ts`: extraction and normalization of each citation kind, grounded vs ungrounded comparison, no false hit on plain numbers.
- `i18n`: every `.concurso` key has a base key and exists in the four dictionaries.

Python: `py_compile` for every changed module, plus temporary local checks of the agent's track switch, `_problems()` legal-reference check and `_CORRECTION_OPTIONAL` (deleted after use). Phase E adds real unit tests for reconciliation.

Manual, after deploy: an existing account sees no difference (Home, a workspace, a mock exam, Performance); a fresh concurso account goes through the chooser, creates a concurso container, adds a Certo/Errado question, runs a net-scored mock exam and gets a Portuguese review with no AWS grounding in the agent logs.

## 9. Rename to Studium and domain switch (phase R)

Phase R is committed separately from the track work so either can be reverted alone.

### 9.1 Files that change

| File | Change |
|---|---|
| `frontend/src/index.html` | `<title>` "IT Certification Study App" to "Studium" |
| `features/login/login.component.ts` | heading "Cert Study Assistant" to "Studium" |
| `app.component.ts` | header brand "Cert Study" to "Studium" |
| `core/i18n/{en,pt,es,it}.ts` | `login.subtitle`, `app.tagline` and any string naming the app or describing it as certification-only |
| `core/services/starter-kit.service.ts` | "Cert Study" in the welcome note and the sample bank author |
| `core/services/backup.service.ts`, `features/backup/backup-page.component.ts` | downloaded file names `studium-backup-...`; `BACKUP_FORMAT` unchanged |
| `backend/infrastructure/templates/cognito-{invite,verify,reset}/email.html` | brand and footer |
| `backend/infrastructure/aws_cognito.tf` | invite and verification email subjects |
| `aws_apigateway.tf`, `aws_cloudfront.tf` | descriptions and comment, only if the plan shows them in place |
| `variables.tf`, `environments/production/terraform.tfvars.example`, `backend/README.md` | placeholder `studium.yourdomain.com` |
| `README.md` | name, both modes, one line saying it was formerly Cert Study Assistant |
| `CLAUDE.md`, `.kiro/steering/{product,workflow,design-system}.md` | name, purpose, domain placeholder rule |
| `.kiro/agents/local-agent.json` | description and prompt |
| `docs/*.md` | name, `cert.yourdomain.com` placeholders in `architecture.md` |
| `design-system/README.md`, `design-system/styles.css` | name in the header comment and title |
| `agent/review_agent/app.py` | module docstring name only |

`.vscode/settings.json` does not mention the name (checked), so it is not touched. The real `terraform.tfvars` `domain_name` line changes only after the user approves the exact line.

### 9.2 What deliberately stays

The resource prefix `study`, `project_id` and `default_tags` (changing them retags every resource), every bucket, table, function, role, log group, user pool, ECR repository and AgentCore name, the state key `cert-study-app/...` in `backend.hcl`, the Angular project name `it-cert-study-app` (the deploy script reads `frontend/dist` and does not depend on it, but renaming buys the user nothing), the data model names (`Pack`, `packId`, routes, i18n keys), `BACKUP_FORMAT = 'cert-study-backup'`, the GitHub repository name and remote, and the local folder name (renaming it is the user's choice; the parent-folder `CLAUDE.md` reference works either way).

The design-system project on claude.ai/design is looked up by its name, "Cert Study Assistant". Its documented name changes only when the user renames that project; until then the lookup name in the `design-system-update` skill (`.kiro/skills/`) and `design-system/README.md` stays.

### 9.3 Expected `terraform plan` for the domain switch

| Resource | Action |
|---|---|
| `aws_acm_certificate.frontend` | replace, create before destroy (new hostname) |
| `aws_route53_record.cert_validation["<new>"]` / `["<old>"]` | create / destroy (`for_each` keyed by hostname) |
| `aws_acm_certificate_validation.frontend` | replace (new certificate ARN) |
| `aws_cloudfront_distribution.frontend` | update in place (alias, certificate, comment) |
| `aws_cloudfront_origin_access_control.*` | update in place (description), else left unchanged |
| `aws_route53_record.frontend` | replace (record name is part of its identity) |
| `aws_cognito_user_pool_client.web` | update in place (callback and logout URLs) |
| `aws_cognito_user_pool.main` | update in place (email subjects and bodies only) |
| `aws_api_gateway_rest_api.main`, `aws_api_gateway_stage.main` | update in place (descriptions), else left unchanged |
| frontend build/deploy `null_resource`s | replaced, as on any frontend change (their triggers include the domain and the source hash) |

The user pool update is a consequence of renaming the emails; it changes message templates only, not the pool's identity or its users. Anything else that replaces or destroys a resource stops phase R. The old hostname stops serving after the apply; with fewer than 3 users no second alias or redirect is added.

## 10. Findings in the existing code

1. Steering (`workflow.md`, "AI Prompts Are Product Surface") still says the review prompt lives in `bedrock.service.ts`; it moved to the agent skill `skills/cert-question-review`. Update the steering and `CLAUDE.md`.
2. `templates/cognito-reset/email.html` is not referenced by any Terraform file. Cognito's forgot-password email uses the verification template, so this file is dead. Recommend deleting it or wiring it in deliberately.
3. `StudentProfile.tracks` (the certification status tracker) and the new `Pack.track` share a word for different things. The names are fixed by the brief; the type is called `StudyTrack` and the doc comments say which is which. A rename of `tracks` is a recommendation only.
4. `shuffleAlternatives` would relabel a Certo/Errado pair as A/B; it must skip `true-false` questions.
5. The extraction prompt tells the model to ignore "Correto/Incorreto" style labels near options, which would erase Certo/Errado items; the concurso extraction prompt (phase D) must not carry that rule.
6. `import_preprocess` splits PDFs only on "Pergunta N"/"Question N". Typical concurso papers number items differently ("Questão N", bare item numbers under a shared base text), so PDF import of a real paper will not chunk until phase E.
7. `export.component.ts` recomputes scores with `scoreAnswer` instead of reading the stored score, so it would disagree with any other rule; it moves to the scoring module.
8. `scoreChartPoints` clamps scores to 0..100, which hides negative net scores.
9. `MAX_PACK_DOMAINS = 20` is a global constant; it becomes the per-track `maxDomains`.
10. The monthly AI budget is per user (`USER#{sub}` in the costs table) and unset means no limit, so a newly created account has no spending cap until its owner sets one on the Costs page.
11. `index.html` title ("IT Certification Study App") does not match the in-app name; fixed by phase R.
