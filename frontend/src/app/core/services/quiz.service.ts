import { nextSelection, SelectionResult, SelectionRules } from '../utils/answer-selection.util';
import { filterByKeywords, KeywordFilter } from '../utils/search.util';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { DisregardReason, Question, isAnnulled, isDisregarded, correctLetters as questionCorrectLetters } from '../models/question.model';
import { DEFAULT_PASSING_SCORE_PERCENT, Pack } from '../models/pack.model';
import { QuizAttempt, QuizAttemptAnswer, QuizAttemptStatus, TutorMessage } from '../models/quiz-attempt.model';
import { AnswerFeedback, normalizeFeedback } from '../models/answer-feedback.model';
import { DEFAULT_QUIZ_SETTINGS, QuizAnswer, QuizPhase, QuizScope, QuizSettings, ScoreOverride } from '../models/quiz.model';
import { slugify } from '../utils/file-splitter.util';
import { TextRange, toggleRanges } from '../utils/text-range.util';
import { applyAlternativeOrder, shuffleAlternatives } from '../utils/alternative-shuffle.util';
import { PacksService } from './packs.service';
import { QuestionsService } from './questions.service';
import { QuizAttemptsService } from './quiz-attempts.service';

interface ScopePools {
  examPacks: Pack[];
  counts: Record<QuizScope, number>;
  questions: Record<QuizScope, Question[]>;
}

export interface QuizClock {
  remainingSeconds: number;
  overtime: boolean;
}

export interface QuestionAnnotations {
  /** Keyed by block id: `'stem'` or an alternative's letter. */
  highlights: Partial<Record<string, TextRange[]>>;
  strikethroughs: Partial<Record<string, TextRange[]>>;
  note: string;
}

const EMPTY_ANSWER: QuizAnswer = { selected: [], checked: false, correct: false, score: 0 };
const EMPTY_ANNOTATIONS: QuestionAnnotations = { highlights: {}, strikethroughs: {}, note: '' };

/** Exact match -> 1/0. Under partial credit, a multi-select question scores the
 * fraction of required correct letters actually selected (never > 1). Single-answer
 * questions always score 0 or 1 either way. */
export function scoreAnswer(correct: string[], selected: string[], partialCredit: boolean): number {
  if (selected.length === 0 || correct.length === 0) return 0;
  const exact = sameSet(selected, correct);
  if (!partialCredit) return exact ? 1 : 0;
  const correctSet = new Set(correct);
  const hits = selected.filter((l) => correctSet.has(l)).length;
  return Math.min(1, hits / correct.length);
}

/** Whether a pack has enough info configured to run the exam clock. */
export function hasTimerConfig(pack: Pack): boolean {
  return !!(pack.examTotalQuestions && pack.examDurationMinutes);
}

/** Formats seconds as `M:SS` — minutes are NOT zero-padded or capped (e.g. `208:35`). */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/** Re-scores an attempt as if it had ended the moment the time limit was reached:
 * any answer last touched AFTER that moment is treated as wrong/unanswered. This is
 * an approximation — only the latest selection per question is stored, not a full
 * change history, so an answer touched both before and after the buzzer can't be
 * split into "what it was at the buzzer" vs. "what it became after". */
export function attemptScoreAtTimeLimit(
  attempt: QuizAttempt,
): { totalScore: number; maxScore: number; scorePercent: number } | null {
  if (!attempt.timeLimitReachedAt) return null;
  const cutoff = attempt.timeLimitReachedAt;
  const totalScore = attempt.answers.reduce((sum, a) => {
    const disqualified = a.answeredAt !== undefined && a.answeredAt > cutoff;
    return sum + (disqualified || a.excluded ? 0 : a.score);
  }, 0);
  const maxScore = attempt.maxScore;
  const scorePercent = maxScore === 0 ? 0 : Math.round((totalScore / maxScore) * 10000) / 100;
  return { totalScore, maxScore, scorePercent };
}

@Injectable({ providedIn: 'root' })
export class QuizService {
  private readonly packs = inject(PacksService);
  private readonly questionsService = inject(QuestionsService);
  private readonly attemptsService = inject(QuizAttemptsService);

  private readonly settingsState = signal<QuizSettings>({ ...DEFAULT_QUIZ_SETTINGS, domains: [] });
  private readonly questionsState = signal<Question[]>([]);
  private readonly answersState = signal<Record<string, QuizAnswer>>({});
  private readonly currentIndexState = signal(0);
  private readonly phaseState = signal<QuizPhase>('setup');
  private readonly lastAttemptState = signal<QuizAttempt | null>(null);
  /** True while the results screen is showing a past attempt reopened from
   * History (viewAttempt), so it can offer "Back to history" instead of the
   * "New quiz" it shows after a freshly finished session. */
  private readonly cameFromHistoryState = signal(false);
  private readonly tickState = signal(0);
  private readonly questionStartedAtState = signal(0);
  private readonly questionCheckedAtState = signal<number | null>(null);
  private readonly timeLimitReachedAtState = signal<number | null>(null);
  private readonly pausedState = signal(false);
  private pausedAt: number | null = null;
  private accumulatedPausedMs = 0;
  /** Snapshot of `accumulatedPausedMs` taken whenever `questionStartedAtState` resets —
   * lets flushTimeSpent()/clock exclude only the pause time that happened DURING the
   * current question, not pauses from earlier questions in the same attempt. */
  private questionStartedPausedMs = 0;
  /** `currentPausedMs()` at the moment the current question was checked. */
  private questionCheckedPausedMs = 0;
  private readonly annotationsState = signal<Record<string, QuestionAnnotations>>({});
  private readonly timeSpentState = signal<Record<string, number>>({});
  private readonly reviewFlagsState = signal<Record<string, boolean>>({});
  private readonly tutorState = signal<Record<string, TutorMessage[]>>({});
  /** Questions of this session that do not count (see Question.disregarded). */
  private readonly excludedState = signal<Record<string, boolean>>({});
  /** Note text per question as last confirmed by the server, so the note's
   * "Save" button knows whether there is anything left to save. */
  private readonly savedNotesState = signal<Record<string, string>>({});
  private readonly noteSavingState = signal(false);
  /** The student's self-assessment per question (see AnswerFeedback). */
  private readonly feedbackState = signal<Record<string, AnswerFeedback>>({});
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private startedAt = 0;
  private activePackAtStart: Pack | null = null;
  /** Stable across the whole session (set once at start()/resume()) so every
   * in-progress sync and the final finish() save overwrite the same DynamoDB item. */
  private attemptId = '';
  private annotationSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly ANNOTATION_SYNC_DEBOUNCE_MS = 3000;

  readonly settings = this.settingsState.asReadonly();
  readonly questions = this.questionsState.asReadonly();
  readonly phase = this.phaseState.asReadonly();
  readonly lastAttempt = this.lastAttemptState.asReadonly();
  readonly cameFromHistory = this.cameFromHistoryState.asReadonly();
  readonly timeLimitReachedAt = this.timeLimitReachedAtState.asReadonly();
  readonly paused = this.pausedState.asReadonly();

  /** Whether the ACTIVE pack (before a quiz starts) has timer config — drives the Quiz Setup toggles. */
  readonly timerAvailable = computed(() => hasTimerConfig(this.packs.activePack()));

  /** Total exam seconds (duration + accommodation, if used) for the pack the running/last-started quiz used. */
  readonly totalSeconds = computed(() => {
    const pack = this.timerPack();
    if (!hasTimerConfig(pack)) return 0;
    const minutes =
      (pack.examDurationMinutes ?? 0) + (this.settingsState().useAccommodation ? pack.accommodationMinutes ?? 0 : 0);
    return minutes * 60;
  });

  /** Per-question seconds, paced against the exam's OFFICIAL question count (not this session's). */
  readonly perQuestionSeconds = computed(() => {
    const pack = this.timerPack();
    if (!hasTimerConfig(pack) || !pack.examTotalQuestions) return 0;
    return this.totalSeconds() / pack.examTotalQuestions;
  });

  /** Whether the running session shows a clock. Instant feedback always paces
   * each question once the certification has a duration and an official
   * question count; it does not depend on the session's `trackTime` flag, so a
   * session started (or paused) with the old "Track time" switch off still
   * gets its per-question clock on resume. Exam simulation keeps the optional
   * whole-exam clock behind `trackTime`. */
  clockEnabled(): boolean {
    const settings = this.settingsState();
    if (!hasTimerConfig(this.timerPack())) return false;
    return settings.mode === 'instant' || settings.trackTime;
  }

  /** Live clock: per-question countdown in instant mode, whole-attempt countdown in exam mode.
   * Ticks every second; null when time tracking is off or the pack has no timer config. */
  readonly clock = computed<QuizClock | null>(() => {
    this.tickState();
    this.pausedState();
    const settings = this.settingsState();
    if (!this.clockEnabled()) return null;

    const pausedMs = this.currentPausedMs();

    if (settings.mode === 'instant') {
      // Counts the question's whole time (earlier visits included), the same
      // number that ends up in the attempt, so the clock and Performance agree.
      // liveTimeSpent stops at checkAnswer(), so reading the explanation
      // afterward doesn't keep draining the countdown.
      const q = this.currentQuestion();
      const spent = q ? this.liveTimeSpent(q.id) : 0;
      const remainingSeconds = this.perQuestionSeconds() - spent;
      return { remainingSeconds, overtime: remainingSeconds < 0 };
    }
    const remainingSeconds = this.totalSeconds() - (Date.now() - this.startedAt - pausedMs) / 1000;
    return { remainingSeconds, overtime: remainingSeconds < 0 };
  });

  constructor() {
    // Robustly captures the moment the exam-wide clock hits zero, exactly once,
    // regardless of whether the UI happens to be showing the time's-up dialog.
    effect(() => {
      const c = this.clock();
      if (
        c?.overtime &&
        this.settingsState().mode === 'exam' &&
        this.phaseState() === 'running' &&
        this.timeLimitReachedAtState() === null
      ) {
        this.timeLimitReachedAtState.set(Date.now());
      }
    });
  }

  /** Per-scope question pools, derived once from the packs/questions the app already loaded. */
  readonly scopePools = computed<ScopePools>(() => {
    // Annulled questions (exam-paper imports) stay in the bank but have no
    // valid answer, so mock exams leave them out.
    // Questions the student marked as not counting are left out too.
    const all = this.questionsService.allQuestions().filter((q) => !isAnnulled(q) && !isDisregarded(q));
    const packs = this.packs.packs();
    const active = this.packs.activePack();
    const examName = active.name.trim().toLowerCase();
    const examPacks = packs.filter((p) => p.name.trim().toLowerCase() === examName);
    const examPackIds = new Set(examPacks.map((p) => p.id));

    const questions: Record<QuizScope, Question[]> = {
      pack: all.filter((q) => q.packId === active.id),
      exam: all.filter((q) => examPackIds.has(q.packId)),
      all,
    };

    return {
      examPacks,
      counts: { pack: questions.pack.length, exam: questions.exam.length, all: questions.all.length },
      questions,
    };
  });

  /** The scope's pool narrowed to the chosen banks (empty = every bank). */
  poolFor(scope: QuizScope, bankIds: readonly string[] = []): Question[] {
    const pool = this.scopePools().questions[scope];
    if (bankIds.length === 0) return pool;
    const set = new Set(bankIds);
    return pool.filter((q) => set.has(q.bankId));
  }

  /** poolFor narrowed by a keyword filter (search.util.ts, the same logic as
   * the question bank search). */
  keywordPoolFor(scope: QuizScope, bankIds: readonly string[] = [], keywords?: KeywordFilter): Question[] {
    const pool = this.poolFor(scope, bankIds);
    return keywords ? filterByKeywords(pool, keywords) : pool;
  }

  domainsForScope(
    scope: QuizScope,
    bankIds: readonly string[] = [],
    keywords?: KeywordFilter,
  ): { name: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const q of this.keywordPoolFor(scope, bankIds, keywords)) {
      counts.set(q.domain, (counts.get(q.domain) ?? 0) + 1);
    }
    return [...counts.entries()].map(([name, count]) => ({ name, count }));
  }

  readonly currentIndex = this.currentIndexState.asReadonly();

  readonly currentQuestion = computed<Question | null>(
    () => this.questionsState()[this.currentIndexState()] ?? null,
  );

  readonly currentAnswer = computed<QuizAnswer>(() => {
    const q = this.currentQuestion();
    if (!q) return EMPTY_ANSWER;
    return this.answersState()[q.id] ?? EMPTY_ANSWER;
  });

  readonly isMultiSelect = computed(() => questionCorrectLetters(this.currentQuestion() ?? { alternatives: [] }).length > 1);

  readonly progress = computed(() => ({
    index: this.currentIndexState(),
    total: this.questionsState().length,
  }));

  readonly currentAnnotations = computed<QuestionAnnotations>(() => {
    const q = this.currentQuestion();
    if (!q) return EMPTY_ANNOTATIONS;
    return this.annotationsState()[q.id] ?? EMPTY_ANNOTATIONS;
  });

  /** Whether the current question has any highlight/strikethrough mark at all —
   * drives disabling the "Clear marks" toolbar button when there's nothing to clear. */
  readonly hasCurrentMarks = computed(() => {
    const ann = this.currentAnnotations();
    return Object.values(ann.highlights).some((r) => r && r.length > 0) ||
      Object.values(ann.strikethroughs).some((r) => r && r.length > 0);
  });

  readonly answeredFlags = computed(() =>
    this.questionsState().map((q) => (this.answersState()[q.id]?.selected.length ?? 0) > 0),
  );

  readonly reviewFlags = computed(() => {
    const flags = this.reviewFlagsState();
    return this.questionsState().map((q) => flags[q.id] ?? false);
  });

  readonly isCurrentFlagged = computed(() => {
    const q = this.currentQuestion();
    return q ? (this.reviewFlagsState()[q.id] ?? false) : false;
  });

  readonly flaggedCount = computed(() => this.reviewFlags().filter(Boolean).length);

  /** `correct` is the sum of each checked answer's score — fractional under partial credit. */
  readonly score = computed(() => {
    const excluded = this.excludedState();
    const checked = Object.entries(this.answersState()).filter(([id, a]) => a.checked && !excluded[id]).map(([, a]) => a);
    return {
      correct: checked.reduce((sum, a) => sum + a.score, 0),
      answered: checked.length,
      total: this.questionsState().filter((q) => !excluded[q.id]).length,
    };
  });

  readonly excludedById = this.excludedState.asReadonly();
  readonly isCurrentExcluded = computed(() => {
    const q = this.currentQuestion();
    return !!q && !!this.excludedState()[q.id];
  });

  /** Marks the current question as not counting (null = counts again), both
   * in this session's score and on the question itself, so it stays out of
   * later mock exams and of exports. */
  setCurrentDisregarded(reason: DisregardReason | null): void {
    const q = this.currentQuestion();
    if (!q || this.phaseState() !== 'running') return;
    this.questionsService.setDisregarded(q.id, reason);
    this.excludedState.update((prev) => ({ ...prev, [q.id]: reason !== null }));
    this.questionsState.update((list) => list.map((x) => (x.id === q.id ? { ...x, disregarded: reason ?? undefined } : x)));
    this.syncInProgress();
  }

  /** Per-domain breakdown; `correct` sums score (fractional under partial credit).
   * `timeSeconds` sums time-spent — lets Results/History surface "which domain is slow",
   * not just "which domain is weak". Time-spent tracking runs regardless of the
   * optional exam-clock feature. */
  readonly domainBreakdown = computed(() => {
    const answers = this.answersState();
    const times = this.timeSpentState();
    const byDomain = new Map<string, { correct: number; total: number; attempted: number; timeSeconds: number }>();
    const excluded = this.excludedState();
    for (const q of this.questionsState()) {
      if (excluded[q.id]) continue;
      const entry = byDomain.get(q.domain) ?? { correct: 0, total: 0, attempted: 0, timeSeconds: 0 };
      entry.total += 1;
      if ((answers[q.id]?.selected.length ?? 0) > 0) entry.attempted += 1;
      entry.correct += answers[q.id]?.score ?? 0;
      entry.timeSeconds += times[q.id] ?? 0;
      byDomain.set(q.domain, entry);
    }
    return [...byDomain.entries()].map(([domain, v]) => ({ domain, ...v }));
  });

  readonly answerByQuestionId = computed(() => this.answersState());
  readonly timeSpentById = this.timeSpentState.asReadonly();
  readonly tutorById = this.tutorState.asReadonly();

  /** Pass mark of the running/last attempt (its own snapshot when reviewing history). */
  readonly passingScorePercent = computed(
    () => this.lastAttemptState()?.passingScorePercent ?? this.timerPack().passingScorePercent ?? DEFAULT_PASSING_SCORE_PERCENT,
  );

  /** Index of the first unanswered question after the current one (wrapping), or -1 when all are answered. */
  readonly nextUnansweredIndex = computed(() => {
    const flags = this.answeredFlags();
    const n = flags.length;
    const from = this.currentIndexState();
    for (let step = 1; step <= n; step++) {
      const i = (from + step) % n;
      if (!flags[i]) return i;
    }
    return -1;
  });

  /** Seconds spent on a question including the live, not-yet-flushed time on the current one. */
  liveTimeSpent(questionId: string): number {
    this.tickState();
    const base = this.timeSpentState()[questionId] ?? 0;
    if (this.phaseState() !== 'running' || this.currentQuestion()?.id !== questionId) return base;
    return base + this.currentVisitSeconds();
  }

  /** Restarts the current question's time from zero, as if it had just been
   * opened: for when the student left a question open and walked away. The
   * discarded time is gone for good, so the attempt (and Performance) only
   * ever sees the restarted count. Not offered once the answer is checked,
   * because by then the time is final. */
  resetCurrentQuestionTime(): void {
    const q = this.currentQuestion();
    if (!q || this.phaseState() !== 'running' || this.currentAnswer().checked) return;
    this.timeSpentState.update((prev) => ({ ...prev, [q.id]: 0 }));
    this.beginQuestionTiming();
    this.tickState.update((t) => t + 1);
    this.syncInProgress();
  }

  /** Appends a tutor message to a question of the current attempt and persists it with the attempt. */
  appendTutorMessage(questionId: string, message: TutorMessage): void {
    this.tutorState.update((prev) => ({ ...prev, [questionId]: [...(prev[questionId] ?? []), message] }));
    const attempt = this.lastAttemptState();
    if (attempt) {
      // Reviewing a finished attempt: write the Q&A into that saved attempt.
      const updated: QuizAttempt = {
        ...attempt,
        answers: attempt.answers.map((a) => (a.questionId === questionId ? { ...a, tutor: this.tutorState()[questionId] } : a)),
      };
      this.lastAttemptState.set(updated);
      void this.attemptsService.save(updated);
    } else if (this.phaseState() === 'running') {
      this.syncInProgress();
    }
  }

  start(settings: QuizSettings): void {
    const pool = this.keywordPoolFor(settings.scope, settings.bankIds ?? [], settings.keywords);
    const filtered =
      settings.domains.length === 0 ? pool : pool.filter((q) => settings.domains.includes(q.domain));
    const ordered = settings.shuffle ? shuffle(filtered) : filtered;
    const drawn = ordered.slice(0, Math.max(1, Math.min(settings.count, ordered.length)));
    const selected = settings.shuffleAlternatives ? drawn.map((q) => shuffleAlternatives(q)) : drawn;

    this.attemptId = crypto.randomUUID();
    this.settingsState.set(settings);
    this.questionsState.set(selected);
    this.currentIndexState.set(0);
    this.answersState.set({});
    this.lastAttemptState.set(null);
    this.timeLimitReachedAtState.set(null);
    this.annotationsState.set({});
    this.timeSpentState.set({});
    this.reviewFlagsState.set({});
    this.tutorState.set({});
    this.excludedState.set({});
    this.feedbackState.set({});
    this.savedNotesState.set({});
    this.startedAt = Date.now();
    this.questionStartedAtState.set(this.startedAt);
    this.questionCheckedAtState.set(null);
    this.pausedState.set(false);
    this.pausedAt = null;
    this.accumulatedPausedMs = 0;
    this.questionStartedPausedMs = 0;
    this.activePackAtStart = this.packs.activePack();

    this.clearTicker();
    if (this.clockEnabled()) {
      this.tickInterval = setInterval(() => this.tickState.update((t) => t + 1), 1000);
    }

    this.phaseState.set(selected.length > 0 ? 'running' : 'setup');
  }

  /** Applies a click on an alternative (see nextSelection for the rules).
   * Returns why the click was refused, or null when it changed the selection. */
  toggleOption(letter: string, rules: SelectionRules = { lockSingle: false, limitMulti: false }): SelectionResult['blocked'] {
    const q = this.currentQuestion();
    if (!q) return null;
    const existing = this.currentAnswer();
    if (existing.checked) return null;

    const required = questionCorrectLetters(q).length;
    const next = nextSelection(existing.selected, letter, required, rules);
    if (next.blocked) return next.blocked;
    const selected = next.selected;
    this.setAnswer(q.id, { selected, checked: false, correct: false, score: 0, answeredAt: Date.now() });
    this.syncInProgress();
    return null;
  }

  /** Grades the current question immediately (instant-feedback mode). */
  checkAnswer(): void {
    const q = this.currentQuestion();
    if (!q) return;
    const answer = this.currentAnswer();
    if (answer.selected.length === 0 || answer.checked) return;
    const score = scoreAnswer(questionCorrectLetters(q), answer.selected, this.allowsPartialCredit());
    this.setAnswer(q.id, { ...answer, checked: true, correct: score === 1, score });
    this.questionCheckedPausedMs = this.currentPausedMs();
    this.questionCheckedAtState.set(Date.now());
    this.syncInProgress();
  }

  next(): void {
    this.flushTimeSpent();
    this.currentIndexState.update((i) => Math.min(i + 1, this.questionsState().length - 1));
    this.beginQuestionTiming();
    this.syncInProgress();
  }

  previous(): void {
    this.flushTimeSpent();
    this.currentIndexState.update((i) => Math.max(i - 1, 0));
    this.beginQuestionTiming();
    this.syncInProgress();
  }

  goTo(index: number): void {
    if (index < 0 || index >= this.questionsState().length) return;
    this.flushTimeSpent();
    this.currentIndexState.set(index);
    this.beginQuestionTiming();
    this.syncInProgress();
  }

  /** Pauses the running clock — accumulated elapsed/remaining time is frozen until
   * unpause(), rather than just stopping the display tick (which alone would leave
   * the underlying wall-clock math to silently balloon and jump on resume). */
  pause(): void {
    if (this.pausedState() || this.phaseState() !== 'running') return;
    this.pausedState.set(true);
    this.pausedAt = Date.now();
    this.clearTicker();
  }

  unpause(): void {
    if (!this.pausedState()) return;
    this.accumulatedPausedMs += Date.now() - (this.pausedAt ?? Date.now());
    this.pausedAt = null;
    this.pausedState.set(false);
    if (this.clockEnabled()) {
      this.tickInterval = setInterval(() => this.tickState.update((t) => t + 1), 1000);
    }
  }

  /** Toggles a highlight/strikethrough range for the current question's block
   * (`'stem'` or an alternative's letter) — see text-range.util.ts for the rule. */
  toggleAnnotation(kind: 'highlight' | 'strike', blockId: string, range: TextRange): void {
    const q = this.currentQuestion();
    if (!q) return;
    const current = this.annotationsState()[q.id] ?? EMPTY_ANNOTATIONS;
    const key: 'highlights' | 'strikethroughs' = kind === 'highlight' ? 'highlights' : 'strikethroughs';
    const updatedForBlock = toggleRanges(current[key][blockId] ?? [], range);
    const updated: QuestionAnnotations = { ...current, [key]: { ...current[key], [blockId]: updatedForBlock } };
    this.annotationsState.update((prev) => ({ ...prev, [q.id]: updated }));
    this.scheduleAnnotationSync();
  }

  /** Removes every highlight/strikethrough mark from the current question in one
   * shot — the escape hatch for when reselecting the exact original range to
   * toggle a mark off (see toggleRanges' full-coverage rule) is too fiddly,
   * especially on touch. Leaves the note text untouched. */
  clearAnnotations(): void {
    const q = this.currentQuestion();
    if (!q) return;
    const current = this.annotationsState()[q.id] ?? EMPTY_ANNOTATIONS;
    this.annotationsState.update((prev) => ({
      ...prev,
      [q.id]: { ...current, highlights: {}, strikethroughs: {} },
    }));
    this.scheduleAnnotationSync();
  }

  toggleReviewFlag(): void {
    const q = this.currentQuestion();
    if (!q) return;
    this.reviewFlagsState.update((prev) => ({ ...prev, [q.id]: !(prev[q.id] ?? false) }));
  }

  setNote(text: string): void {
    const q = this.currentQuestion();
    if (!q) return;
    const current = this.annotationsState()[q.id] ?? EMPTY_ANNOTATIONS;
    this.annotationsState.update((prev) => ({ ...prev, [q.id]: { ...current, note: text } }));
    this.scheduleAnnotationSync();
  }

  readonly noteSaving = this.noteSavingState.asReadonly();
  /** The current question's note differs from what the server last confirmed. */
  readonly currentNoteUnsaved = computed(() => {
    const q = this.currentQuestion();
    if (!q) return false;
    return (this.annotationsState()[q.id]?.note ?? '') !== (this.savedNotesState()[q.id] ?? '');
  });

  /** "Save" on the note: sends the session now instead of waiting for the
   * debounced sync, and tells the caller whether the server confirmed it. */
  async saveNow(): Promise<boolean> {
    if (this.phaseState() !== 'running' || this.noteSavingState()) return false;
    this.cancelAnnotationDebounce();
    this.noteSavingState.set(true);
    try {
      return await this.pushInProgress();
    } finally {
      this.noteSavingState.set(false);
    }
  }

  readonly feedbackById = this.feedbackState.asReadonly();
  readonly currentFeedback = computed<AnswerFeedback>(() => {
    const q = this.currentQuestion();
    return (q && this.feedbackState()[q.id]) || {};
  });

  /** Merges a change into the current question's self-assessment while the
   * exam runs. Saved with the debounced in-progress sync, like a note. */
  updateCurrentFeedback(patch: Partial<AnswerFeedback>): void {
    const q = this.currentQuestion();
    if (!q || this.phaseState() !== 'running') return;
    this.writeFeedback(q.id, patch);
    this.scheduleAnnotationSync();
  }

  /** Same change on the FINISHED attempt shown in results (the post-result
   * questions of a strict exam are only answerable there), saved at once.
   * Scores are untouched. */
  updateFinishedFeedback(questionId: string, patch: Partial<AnswerFeedback>): void {
    const attempt = this.lastAttemptState();
    if (!attempt || this.phaseState() !== 'results') return;
    const next = this.writeFeedback(questionId, patch);
    const updated: QuizAttempt = {
      ...attempt,
      answers: attempt.answers.map((a) => {
        if (a.questionId !== questionId) return a;
        const { feedback: _old, ...rest } = a;
        return next ? { ...rest, feedback: next } : rest;
      }),
    };
    this.lastAttemptState.set(updated);
    void this.attemptsService.save(updated).then((ok) => {
      if (!ok) console.error('[QuizService] Failed to save the self-assessment.');
    });
  }

  private writeFeedback(questionId: string, patch: Partial<AnswerFeedback>): AnswerFeedback | undefined {
    const next = normalizeFeedback({ ...(this.feedbackState()[questionId] ?? {}), ...patch });
    this.feedbackState.update((prev) => {
      const { [questionId]: _old, ...rest } = prev;
      return next ? { ...rest, [questionId]: next } : rest;
    });
    return next;
  }

  /** Grades every answered question, builds + persists the attempt, and moves to results. */
  finish(): void {
    this.flushTimeSpent();
    const partialCredit = this.allowsPartialCredit();
    const graded: Record<string, QuizAnswer> = {};
    for (const q of this.questionsState()) {
      const existing = this.answersState()[q.id] ?? EMPTY_ANSWER;
      const score = overrideScore(existing.scoreOverride) ?? scoreAnswer(questionCorrectLetters(q), existing.selected, partialCredit);
      graded[q.id] = { ...existing, checked: true, correct: score === 1, score };
    }
    this.answersState.set(graded);
    this.clearTicker();
    this.cancelAnnotationDebounce();

    const attempt = this.snapshotAttempt('FINISHED');
    this.lastAttemptState.set(attempt);
    this.cameFromHistoryState.set(false);
    this.phaseState.set('results');

    void this.attemptsService.save(attempt).then((ok) => {
      if (!ok) console.error('[QuizService] Failed to save quiz attempt — it will not appear in History.');
    });
  }

  /**
   * Puts a corrected question into the session that is open and decides how it
   * counts. The answers are keyed by question id, so a question can only ever
   * be counted once however many times it is corrected. In a finished attempt
   * the saved result is recomputed and saved again.
   */
  applyCorrection(corrected: Question, override: ScoreOverride): void {
    const phase = this.phaseState();
    if (phase !== 'running' && phase !== 'results') return;
    const current = this.questionsState().find((q) => q.id === corrected.id);
    if (!current) return;

    // A shuffled copy keeps its order and letters when the corrected question
    // still fits it; otherwise the bank's order is shown (see applyAlternativeOrder).
    const shown = current.alternatives.some((a) => a.sourceLetter)
      ? applyAlternativeOrder(corrected, current.alternatives.map((a) => ({ letter: a.letter, text: a.text, sourceLetter: a.sourceLetter })))
      : corrected;
    this.questionsState.update((list) => list.map((q) => (q.id === shown.id ? shown : q)));

    const previous = this.answersState()[shown.id] ?? EMPTY_ANSWER;
    // Exam mode keeps its answers unchecked until finish(), which honors the override.
    const graded = phase === 'results' || this.settingsState().mode === 'instant';
    let answer: QuizAnswer;
    if (override === 'unanswered') {
      answer = { selected: [], checked: phase === 'results', correct: false, score: 0, scoreOverride: override };
    } else {
      const right = override === 'correct';
      const selected = previous.selected.length > 0 || !right ? previous.selected : questionCorrectLetters(shown);
      answer = {
        selected,
        checked: graded ? true : previous.checked,
        correct: right,
        score: right ? 1 : 0,
        answeredAt: previous.answeredAt ?? Date.now(),
        scoreOverride: override,
      };
    }
    this.setAnswer(shown.id, answer);

    if (phase === 'running') this.syncInProgress();
    else this.saveCorrectedAttempt(shown, answer);
  }

  private saveCorrectedAttempt(question: Question, answer: QuizAnswer): void {
    const attempt = this.lastAttemptState();
    if (!attempt) return;
    const answers = attempt.answers.map((a) =>
      a.questionId !== question.id
        ? a
        : {
            ...a,
            title: question.title,
            domain: question.domain,
            selected: answer.selected,
            correctLetters: questionCorrectLetters(question),
            score: answer.score,
            scoreOverride: answer.scoreOverride,
            stemSnapshot: question.stem,
            alternativesSnapshot: question.alternatives.map((alt) => ({
              letter: alt.letter,
              text: alt.text,
              ...(alt.sourceLetter ? { sourceLetter: alt.sourceLetter } : {}),
            })),
          },
    );
    const { totalScore, maxScore } = attemptTotals(answers);
    const updated: QuizAttempt = {
      ...attempt,
      answers,
      totalScore,
      maxScore,
      scorePercent: maxScore === 0 ? 0 : Math.round((totalScore / maxScore) * 10000) / 100,
    };
    this.lastAttemptState.set(updated);
    void this.attemptsService.save(updated).then((ok) => {
      if (!ok) console.error('[QuizService] Failed to save the corrected attempt.');
    });
  }

  /** Restores an in-progress attempt exactly as it was left off, on this or another
   * device. Reuses the attempt's own id/examSlug/startedAt so every subsequent sync
   * and the eventual finish() overwrite the same DynamoDB item. */
  resume(attempt: QuizAttempt): void {
    this.clearTicker();
    this.cancelAnnotationDebounce();
    this.attemptId = attempt.id;
    this.settingsState.set(attempt.settings);

    const questions = attempt.answers.map((a) => attemptQuestion(a, this.questionsService.getById(a.questionId), attempt.packId));
    this.questionsState.set(questions);

    const answers: Record<string, QuizAnswer> = {};
    const annotations: Record<string, QuestionAnnotations> = {};
    const times: Record<string, number> = {};
    const flags: Record<string, boolean> = {};
    const tutor: Record<string, TutorMessage[]> = {};
    const feedback: Record<string, AnswerFeedback> = {};
    for (const a of attempt.answers) {
      if (a.tutor?.length) tutor[a.questionId] = a.tutor;
      if (a.feedback) feedback[a.questionId] = a.feedback;
      answers[a.questionId] = {
        selected: a.selected,
        checked: a.checked,
        correct: a.score === 1,
        score: a.score,
        answeredAt: a.answeredAt,
        ...(a.scoreOverride ? { scoreOverride: a.scoreOverride } : {}),
      };
      annotations[a.questionId] = { highlights: a.highlights, strikethroughs: a.strikethroughs, note: a.note };
      times[a.questionId] = a.timeSpentSeconds;
      flags[a.questionId] = a.markedForReview;
    }
    this.answersState.set(answers);
    this.annotationsState.set(annotations);
    this.timeSpentState.set(times);
    this.reviewFlagsState.set(flags);
    this.tutorState.set(tutor);
    this.feedbackState.set(feedback);
    this.savedNotesState.set(Object.fromEntries(attempt.answers.map((a) => [a.questionId, a.note ?? ''])));
    // A question marked as not counting since this attempt was paused stops counting here too.
    this.excludedState.set({ ...excludedFrom(attempt), ...Object.fromEntries(questions.filter(isDisregarded).map((q) => [q.id, true])) });
    this.currentIndexState.set(Math.max(0, Math.min(attempt.currentIndex, questions.length - 1)));
    this.lastAttemptState.set(null);

    this.startedAt = attempt.startedAt;
    this.timeLimitReachedAtState.set(attempt.timeLimitReachedAt ?? null);
    // Deliberately NOT restored from the attempt — always reset to "now" so the
    // offline gap between sessions isn't wrongly counted as time on this question.
    // A resumed session never carries over a stale in-progress pause either.
    this.questionCheckedAtState.set(null);
    this.pausedState.set(false);
    this.pausedAt = null;
    this.accumulatedPausedMs = 0;
    this.questionStartedPausedMs = 0;
    this.questionStartedAtState.set(Date.now());

    this.activePackAtStart = resolveResumePack(this.packs.packs(), attempt);

    if (this.clockEnabled()) {
      this.tickInterval = setInterval(() => this.tickState.update((t) => t + 1), 1000);
    }
    this.phaseState.set(questions.length > 0 ? 'running' : 'setup');
  }

  viewHistory(): void {
    this.phaseState.set('history');
  }

  /** Flips a question's "marked for review" flag on the FINISHED attempt shown
   * in results and re-saves it, so a doubt noticed only while reviewing still
   * reaches the Export "marked for review" filter. Scores are untouched. */
  toggleFinishedReviewFlag(questionId: string): void {
    const attempt = this.lastAttemptState();
    if (!attempt) return;
    const updated: QuizAttempt = {
      ...attempt,
      answers: attempt.answers.map((a) =>
        a.questionId === questionId ? { ...a, markedForReview: !(a.markedForReview ?? false) } : a,
      ),
    };
    this.lastAttemptState.set(updated);
    void this.attemptsService.save(updated).then((ok) => {
      if (!ok) console.error('[QuizService] Failed to save the review flag.');
    });
  }

  /** Reopens a FINISHED attempt in the results screen (the same
   * QuizResultsComponent shown right after finishing), reconstructing the exact
   * state that view reads — questions, per-question answers/scores, time spent,
   * and lastAttempt for the score ring and domain breakdown. `cameFromHistory`
   * flips the results screen's footer button from "New quiz" to "Back to
   * history", so History can act as a read-only browser of past attempts without
   * duplicating all of that rendering. Nothing here is a live/resumable session:
   * the attempt is already graded, so no timer or sync is started. */
  viewAttempt(attempt: QuizAttempt): void {
    this.clearTicker();
    this.cancelAnnotationDebounce();

    const questions = attempt.answers.map((a) => attemptQuestion(a, this.questionsService.getById(a.questionId), attempt.packId));
    const answers: Record<string, QuizAnswer> = {};
    const times: Record<string, number> = {};
    const tutor: Record<string, TutorMessage[]> = {};
    const feedback: Record<string, AnswerFeedback> = {};
    for (const a of attempt.answers) {
      if (a.tutor?.length) tutor[a.questionId] = a.tutor;
      if (a.feedback) feedback[a.questionId] = a.feedback;
      answers[a.questionId] = {
        selected: a.selected,
        checked: true,
        correct: a.score === 1,
        score: a.score,
        answeredAt: a.answeredAt,
        ...(a.scoreOverride ? { scoreOverride: a.scoreOverride } : {}),
      };
      times[a.questionId] = a.timeSpentSeconds;
    }

    this.settingsState.set(attempt.settings);
    this.questionsState.set(questions);
    this.answersState.set(answers);
    this.timeSpentState.set(times);
    this.annotationsState.set({});
    this.reviewFlagsState.set({});
    this.tutorState.set(tutor);
    this.feedbackState.set(feedback);
    this.excludedState.set(excludedFrom(attempt));
    this.currentIndexState.set(0);
    this.lastAttemptState.set(attempt);
    this.timeLimitReachedAtState.set(attempt.timeLimitReachedAt ?? null);
    this.activePackAtStart = resolveResumePack(this.packs.packs(), attempt);
    this.cameFromHistoryState.set(true);
    this.phaseState.set('results');
  }

  /** "Save and exit": parks the running session as IN_PROGRESS and returns to
   * setup, so the user can resume a different open attempt (see
   * MAX_IN_PROGRESS_ATTEMPTS) and come back to this one later. The time spent on
   * the current question and any annotation edits still inside the debounce
   * window are folded into this final snapshot instead of being dropped. */
  /** Certification of the session currently held by this (app-wide) service, if any. */
  sessionPackId(): string | null {
    return this.phaseState() === 'setup' ? null : (this.activePackAtStart?.id ?? null);
  }

  /** Parks a running session (same as "Save and exit") or clears a results/history view, so another certification starts clean. */
  release(): void {
    if (this.phaseState() === 'running') this.leave();
    else this.reset();
  }

  leave(): void {
    if (this.phaseState() !== 'running') return;
    this.flushTimeSpent();
    this.cancelAnnotationDebounce();
    const snapshot = this.snapshotAttempt('IN_PROGRESS');
    void this.attemptsService.syncInProgress(snapshot).then((ok) => {
      if (!ok) console.error('[QuizService] Failed to save the in-progress attempt on exit; it is kept locally for this session only.');
    });
    this.reset();
  }

  reset(): void {
    this.clearTicker();
    this.cancelAnnotationDebounce();
    this.questionsState.set([]);
    this.answersState.set({});
    this.currentIndexState.set(0);
    this.lastAttemptState.set(null);
    this.timeLimitReachedAtState.set(null);
    this.annotationsState.set({});
    this.timeSpentState.set({});
    this.reviewFlagsState.set({});
    this.feedbackState.set({});
    this.savedNotesState.set({});
    this.questionCheckedAtState.set(null);
    this.pausedState.set(false);
    this.pausedAt = null;
    this.accumulatedPausedMs = 0;
    this.questionStartedPausedMs = 0;
    this.cameFromHistoryState.set(false);
    this.phaseState.set('setup');
  }

  private flushTimeSpent(): void {
    const q = this.currentQuestion();
    if (!q) return;
    const elapsed = this.currentVisitSeconds();
    if (elapsed <= 0) return;
    this.timeSpentState.update((prev) => ({ ...prev, [q.id]: (prev[q.id] ?? 0) + elapsed }));
  }

  /** Resets the per-question timing baseline (start time, checked-at freeze, and the
   * paused-ms snapshot flushTimeSpent()/clock diff against) — called whenever the
   * current question changes. */
  private beginQuestionTiming(): void {
    this.questionStartedAtState.set(Date.now());
    this.questionCheckedAtState.set(null);
    this.questionStartedPausedMs = this.currentPausedMs();
  }

  /** Seconds of the current visit to the current question, net of pauses.
   * Stops at the moment the answer was checked; a revisit of an already
   * checked question adds nothing (it is review time, not answering time).
   * Before, flushTimeSpent ran to Date.now() while the live clock stopped at
   * the check, so the stored time grew by however long the explanation was
   * read and the clock jumped on the way back. */
  private currentVisitSeconds(): number {
    const checkedAt = this.questionCheckedAtState();
    if (checkedAt === null && this.currentAnswer().checked) return 0;
    const end = checkedAt ?? Date.now();
    // Frozen at the check too, so a pause taken afterward is not subtracted.
    const pausedMs = checkedAt === null ? this.currentPausedMs() : this.questionCheckedPausedMs;
    const pausedDuring = pausedMs - this.questionStartedPausedMs;
    return Math.max(0, (end - this.questionStartedAtState() - pausedDuring) / 1000);
  }

  private currentPausedMs(): number {
    return this.accumulatedPausedMs + (this.pausedAt !== null ? Date.now() - this.pausedAt : 0);
  }

  private timerPack(): Pack {
    return this.activePackAtStart ?? this.packs.activePack();
  }

  private clearTicker(): void {
    if (this.tickInterval !== null) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  private allowsPartialCredit(): boolean {
    return this.activePackAtStart?.allowPartialCredit ?? this.packs.activePack().allowPartialCredit ?? false;
  }

  /** Builds the full attempt blob from CURRENT state as-is (no forced grading) —
   * used both for eager/debounced in-progress syncs and, after finish() grades
   * every question, for the final save. Both cases overwrite the same DynamoDB
   * item, since `id`/`examSlug`/`startedAt` never change across a session. */
  private snapshotAttempt(status: QuizAttemptStatus): QuizAttempt {
    const pack = this.activePackAtStart ?? this.packs.activePack();
    const answers = this.answersState();
    const annotations = this.annotationsState();
    const times = this.timeSpentState();
    const flags = this.reviewFlagsState();
    const tutor = this.tutorState();
    const feedback = this.feedbackState();
    const answerRecords: QuizAttemptAnswer[] = this.questionsState().map((q) => {
      const a = answers[q.id] ?? EMPTY_ANSWER;
      const ann = annotations[q.id] ?? EMPTY_ANNOTATIONS;
      return {
        questionId: q.id,
        title: q.title,
        domain: q.domain,
        selected: a.selected,
        correctLetters: questionCorrectLetters(q),
        score: a.score,
        answeredAt: a.answeredAt,
        checked: a.checked,
        stemSnapshot: q.stem,
        alternativesSnapshot: q.alternatives.map((alt) => ({
          letter: alt.letter,
          text: alt.text,
          ...(alt.sourceLetter ? { sourceLetter: alt.sourceLetter } : {}),
        })),
        highlights: ann.highlights,
        strikethroughs: ann.strikethroughs,
        note: ann.note,
        timeSpentSeconds: times[q.id] ?? 0,
        markedForReview: flags[q.id] ?? false,
        ...(tutor[q.id]?.length ? { tutor: tutor[q.id] } : {}),
        ...(a.scoreOverride ? { scoreOverride: a.scoreOverride } : {}),
        ...(this.excludedState()[q.id] ? { excluded: true } : {}),
        ...(feedback[q.id] ? { feedback: feedback[q.id] } : {}),
      };
    });
    const { totalScore, maxScore } = attemptTotals(answerRecords);
    const scorePercent = maxScore === 0 ? 0 : Math.round((totalScore / maxScore) * 10000) / 100;

    return {
      id: this.attemptId,
      status,
      packId: pack.id,
      // The pack id, not its name: two certifications can share a name, and
      // the id never changes when the certification is renamed.
      examSlug: pack.id,
      examName: pack.name,
      scope: this.settingsState().scope,
      mode: this.settingsState().mode,
      partialCredit: this.allowsPartialCredit(),
      settings: this.settingsState(),
      answers: answerRecords,
      currentIndex: this.currentIndexState(),
      totalScore,
      maxScore,
      scorePercent,
      startedAt: this.startedAt,
      finishedAt: status === 'FINISHED' ? Date.now() : undefined,
      timeLimitReachedAt: this.timeLimitReachedAtState() ?? undefined,
      passingScorePercent: pack.passingScorePercent ?? DEFAULT_PASSING_SCORE_PERCENT,
      bankIds: this.settingsState().bankIds ?? [],
    };
  }

  /** Fire-and-forget: never awaited by callers, so navigation/answering always
   * returns immediately regardless of network state. Failures are swallowed and
   * logged inside StorageService, never surfaced here as a blocking error. */
  private syncInProgress(): void {
    if (this.phaseState() !== 'running') return;
    this.cancelAnnotationDebounce();
    void this.pushInProgress();
  }

  private scheduleAnnotationSync(): void {
    if (this.phaseState() !== 'running') return;
    if (this.annotationSyncTimer) clearTimeout(this.annotationSyncTimer);
    this.annotationSyncTimer = setTimeout(() => {
      this.annotationSyncTimer = null;
      void this.pushInProgress();
    }, QuizService.ANNOTATION_SYNC_DEBOUNCE_MS);
  }

  /** Every in-progress save goes through here, so an automatic save that the
   * server confirmed also marks the notes it carried as saved. It records the
   * text that was sent, not what is in the field now: an edit typed while the
   * request was in flight stays unsaved. */
  private async pushInProgress(): Promise<boolean> {
    const snapshot = this.snapshotAttempt('IN_PROGRESS');
    const ok = await this.attemptsService.syncInProgress(snapshot);
    if (ok && snapshot.id === this.attemptId) {
      this.savedNotesState.update((prev) => ({ ...prev, ...Object.fromEntries(snapshot.answers.map((a) => [a.questionId, a.note])) }));
    }
    return ok;
  }

  private cancelAnnotationDebounce(): void {
    if (this.annotationSyncTimer) {
      clearTimeout(this.annotationSyncTimer);
      this.annotationSyncTimer = null;
    }
  }

  private setAnswer(questionId: string, answer: QuizAnswer): void {
    this.answersState.update((prev) => ({ ...prev, [questionId]: answer }));
  }
}

/** The question as this attempt showed it: the bank row in the attempt's own
 * alternative order (shuffled attempts), or the snapshot when the row is gone. */
function attemptQuestion(a: QuizAttemptAnswer, live: Question | undefined, packId: string): Question {
  return live ? applyAlternativeOrder(live, a.alternativesSnapshot) : synthesizeQuestionFromAnswer(a, packId);
}

/** Best-effort reconstruction of a `Question` for a resumed session when the live
 * question row is gone (deleted since the attempt was saved). Built purely from the
 * attempt's own frozen snapshot — no `comment`/rationale text was ever frozen into
 * `alternativesSnapshot`, so a resumed already-checked question loses its rationale
 * in this fallback path. Accepted, documented degradation for a rare edge case. */
export function synthesizeQuestionFromAnswer(a: QuizAttemptAnswer, packId: string): Question {
  return {
    id: a.questionId,
    packId,
    bankId: '',
    title: a.title,
    domain: a.domain,
    stem: a.stemSnapshot,
    alternatives: a.alternativesSnapshot.map((alt) => ({
      letter: alt.letter,
      text: alt.text,
      isCorrect: a.correctLetters.includes(alt.letter),
      comment: '',
    })),
    metadata: { topics: [], relatedServices: [] },
    createdAt: 0,
    updatedAt: 0,
  };
}

/** Resolves the pack an in-progress attempt should use for exam-rule lookups
 * (timer config, partial credit). Tries the exact pack by id first (picks up any
 * edits made since the attempt was saved), then falls back to matching by exam
 * name for a deleted pack. NEVER falls back to the currently active pack — that
 * would silently apply an unrelated exam's timer rules to this resumed session.
 * When both lookups miss, returns a minimal stand-in carrying only the attempt's
 * own `partialCredit` flag and no timer fields, so `hasTimerConfig()` naturally
 * evaluates false rather than showing numbers from the wrong exam. */
export function resolveResumePack(packs: Pack[], attempt: Pick<QuizAttempt, 'packId' | 'examSlug' | 'examName' | 'partialCredit'>): Pack {
  const byId = packs.find((p) => p.id === attempt.packId);
  if (byId) return byId;
  const bySlug = packs.find((p) => slugify(p.name) === attempt.examSlug);
  if (bySlug) return bySlug;
  return {
    id: attempt.packId,
    name: attempt.examName,
    description: '',
    version: '',
    domains: [],
    color: '#7f8c9c',
    createdAt: 0,
    updatedAt: 0,
    allowPartialCredit: attempt.partialCredit,
  };
}

function excludedFrom(attempt: Pick<QuizAttempt, 'answers'>): Record<string, boolean> {
  return Object.fromEntries(attempt.answers.filter((a) => a.excluded).map((a) => [a.questionId, true]));
}

/** Score and maximum of an attempt's answers; answers marked as not counting are left out. */
export function attemptTotals(answers: readonly Pick<QuizAttemptAnswer, 'score' | 'excluded'>[]): { totalScore: number; maxScore: number } {
  const counted = answers.filter((a) => !a.excluded);
  return { totalScore: counted.reduce((sum, a) => sum + a.score, 0), maxScore: counted.length };
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((v) => setB.has(v));
}

/** The fixed score a "Suggest correction" choice stands for; undefined when grading is left to the letters. */
function overrideScore(override: ScoreOverride | undefined): number | undefined {
  return override === undefined ? undefined : override === 'correct' ? 1 : 0;
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
