import { QuizAnnotatedTextComponent } from './quiz-annotated-text.component';
import { TextRange } from '../../core/utils/text-range.util';
import { PacksService } from '../../core/services/packs.service';
import { IconComponent } from '../../shared/components/icon.component';
import { TutorDialogComponent } from '../tutor/tutor-dialog.component';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DomainBadgeComponent } from '../../shared/components/domain-badge.component';
import { QuestionCorrectionComponent } from './question-correction.component';
import { AnswerFeedbackComponent } from '../../shared/components/answer-feedback.component';
import { MarkdownRendererComponent } from '../review-viewer/markdown-renderer.component';
import { Question } from '../../core/models/question.model';
import { QuizAnswer } from '../../core/models/quiz.model';
import { QuizAttempt } from '../../core/models/quiz-attempt.model';
import { AnswerFeedback } from '../../core/models/answer-feedback.model';
import { attemptScoreAtTimeLimit, formatClock, QuizService } from '../../core/services/quiz.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { BanksService } from '../../core/services/banks.service';
import { attemptBankLabel } from '../../core/utils/attempt-bank-label.util';

interface ReviewItem {
  question: Question;
  answer: QuizAnswer;
  index: number;
}

type ResultFilter = 'all' | 'correct' | 'incorrect' | 'blank' | 'flagged';

function itemStatus(answer: QuizAnswer): Exclude<ResultFilter, 'all' | 'flagged'> {
  if (answer.correct) return 'correct';
  return answer.selected.length === 0 ? 'blank' : 'incorrect';
}

@Component({
  selector: 'app-quiz-results',
  standalone: true,
  imports: [IconComponent, DomainBadgeComponent, MarkdownRendererComponent, QuizAnnotatedTextComponent, TutorDialogComponent, QuestionCorrectionComponent, AnswerFeedbackComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="results-card">
      <header class="card-header">
        <h2>{{ i18n.t('quizResults.title') }}</h2>
        <p class="subtitle">{{ summary() }}</p>
        @if (quiz.lastAttempt(); as attempt) {
          <p class="exam-source">{{ attempt.examName }} · {{ banksOf(attempt) }}</p>
        }
      </header>

      <div class="score-hero">
        <div class="score-ring" [style.--pct]="scorePercent()">
          <div class="score-ring-inner"><strong>{{ scoreLabel() }}%</strong><span>{{ i18n.t('quizResults.score') }}</span></div>
        </div>
        <div class="score-meta">
          <p>{{ i18n.t('quizResults.correctOutOf') }} <strong>{{ formatScore(score().correct) }}</strong> / <strong>{{ score().total }}</strong></p>
          @if (partialCredit()) { <p>{{ i18n.t('quizResults.partialCreditNote') }}</p> }
          @if (excludedCount() > 0) { <p>{{ i18n.t('quizResults.excludedNote', { count: excludedCount() }) }}</p> }
          @if (weakestDomain(); as w) {
            <p>{{ i18n.tt('quizResults.weakestDomain', studyTrack()) }} <strong>{{ w.domain }}</strong> ({{ formatScore(w.correct) }}/{{ w.total }})</p>
          }
          <p>{{ i18n.t('quizResults.totalTime') }} <strong>{{ formatClockValue(totalTime()) }}</strong></p>
        </div>
        <div class="verdict" [class.pass]="passed()" [class.fail]="!passed()">
          <strong>{{ passed() ? i18n.t('quizResults.pass') : i18n.t('quizResults.fail') }}</strong>
          <span>{{ i18n.t('quizResults.passMark', { pct: quiz.passingScorePercent() }) }}</span>
        </div>
      </div>

      <div class="counts">
        <button type="button" class="ui-chip count-pill" [class.active]="filter() === 'all'" (click)="filter.set('all')">{{ i18n.t('quizResults.filterAll') }} <strong>{{ reviewItems().length }}</strong></button>
        <button type="button" class="ui-chip count-pill good" [class.active]="filter() === 'correct'" (click)="filter.set('correct')">{{ i18n.t('quizResults.statusCorrect') }} <strong>{{ counts().correct }}</strong></button>
        <button type="button" class="ui-chip count-pill bad" [class.active]="filter() === 'incorrect'" (click)="filter.set('incorrect')">{{ i18n.t('quizResults.statusIncorrect') }} <strong>{{ counts().incorrect }}</strong></button>
        <button type="button" class="ui-chip count-pill blank" [class.active]="filter() === 'blank'" (click)="filter.set('blank')">{{ i18n.t('quizResults.statusUnanswered') }} <strong>{{ counts().blank }}</strong></button>
        <button type="button" class="ui-chip count-pill flagged" [class.active]="filter() === 'flagged'" (click)="filter.set('flagged')"><app-icon name="flag" size="14" /> {{ i18n.t('quizRunner.markedForReview') }} <strong>{{ flaggedCount() }}</strong></button>
      </div>
      @if (counts().blank > 0) {
        <p class="blank-warning" role="note">{{ i18n.t('quizResults.blankWarning', { n: counts().blank }) }}</p>
      }

      @if (timeLimitScore(); as t) {
        <div class="time-limit-block">
          <button type="button" class="ui-btn ui-btn-sm" (click)="showTimeLimitScore.set(!showTimeLimitScore())">
            {{ showTimeLimitScore() ? i18n.t('quizResults.hideTimeLimitScore') : i18n.t('quizResults.seeTimeLimitScore') }}
          </button>
          @if (showTimeLimitScore()) {
            <p class="time-limit-value">{{ i18n.t('quizResults.timeLimitScoreExplain', { pct: t.scorePercent.toFixed(2) }) }}</p>
          }
        </div>
      }

      @if (domainBreakdown().length > 0) {
        <span class="ui-label">{{ i18n.tt('quizResults.byDomain', studyTrack()) }}</span>
        <div class="domain-table-wrap">
          <table class="domain-table">
            <thead>
              <tr>
                <th scope="col">{{ i18n.tt('quizResults.colDomain', studyTrack()) }}</th>
                <th scope="col">{{ i18n.t('quizResults.colAttempted') }}</th>
                <th scope="col">{{ i18n.t('quizResults.colScore') }}</th>
                <th scope="col">{{ i18n.t('quizResults.colTime') }}</th>
                <th scope="col">{{ i18n.t('quizResults.colAvg') }}</th>
              </tr>
            </thead>
            <tbody>
              @for (d of domainBreakdown(); track d.domain) {
                <tr>
                  <th scope="row">
                    <span class="domain-name">{{ d.domain }}</span>
                    <div class="domain-track">
                      <div class="domain-fill" [class.warn]="d.total > 0 && (d.correct / d.total) * 100 < quiz.passingScorePercent()" [style.width.%]="d.total > 0 ? (d.correct / d.total) * 100 : 0"></div>
                    </div>
                  </th>
                  <td>{{ d.attempted }}/{{ d.total }}</td>
                  <td>{{ d.total > 0 ? ((d.correct / d.total) * 100).toFixed(0) : 0 }}%</td>
                  <td>{{ formatClockValue(d.timeSeconds) }}</td>
                  <td>{{ formatClockValue(d.total > 0 ? d.timeSeconds / d.total : 0) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      <span class="ui-label">{{ i18n.t('quizResults.allQuestions') }}</span>
      <div class="result-list">
        @for (row of filteredItems(); track row.question.id) {
          <div
            class="result-row"
            [class.correct]="row.answer.correct"
            [class.unanswered]="!row.answer.correct && row.answer.selected.length === 0"
            [class.incorrect]="!row.answer.correct && row.answer.selected.length > 0"
            [class.expanded]="expandedId() === row.question.id"
          >
            <button type="button" class="result-row-header" (click)="toggle(row.question.id)">
              <span
                class="status-icon"
                [attr.aria-label]="row.answer.correct ? i18n.t('quizResults.statusCorrect') : (row.answer.selected.length === 0 ? i18n.t('quizResults.statusUnanswered') : i18n.t('quizResults.statusIncorrect'))"
              >
                @if (row.answer.correct) {
                  <svg viewBox="0 0 24 24" width="12" height="12"><path fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M5 12.5l4.5 4.5L19 7"/></svg>
                } @else if (row.answer.selected.length === 0) {
                  <svg viewBox="0 0 24 24" width="12" height="12"><path fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" d="M7 12h10"/></svg>
                } @else {
                  <svg viewBox="0 0 24 24" width="12" height="12"><path fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
                }
              </span>
              <span class="result-row-title">{{ i18n.t('quizResults.questionNumber', { number: row.index + 1, title: row.question.title }) }}</span>
              @if (isFlagged(row.question.id)) {
                <span class="row-flag" [title]="i18n.t('quizRunner.markedForReview')" [attr.aria-label]="i18n.t('quizRunner.markedForReview')"><app-icon name="flag" size="14" /></span>
              }
              <app-domain-badge [domain]="row.question.domain" />
              <svg class="chevron" viewBox="0 0 24 24" width="16" height="16"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6"/></svg>
            </button>
            @if (expandedId() === row.question.id) {
              <div class="result-row-body">
                <!-- The stem first: without it the alternatives have no context. -->
                <!-- Stem and alternatives carry the highlights and strike-throughs
                     made during the exam. Offsets only fit the text they were made
                     on, so marks apply only while that text is unchanged. -->
                <div class="result-stem">
                  <app-annotated-text
                    [blockId]="'stem-' + row.question.id"
                    [text]="row.question.stem"
                    [highlights]="marksFor(row.question.id, 'stem', row.question.stem, 'highlights')"
                    [strikethroughs]="marksFor(row.question.id, 'stem', row.question.stem, 'strikethroughs')"
                  />
                </div>
                @if (noteFor(row.question.id); as note) {
                  <div class="student-note">
                    <span class="ui-label"><app-icon name="pencil" size="12" /> {{ i18n.t('quizResults.yourNote') }}</span>
                    <p>{{ note }}</p>
                  </div>
                }
                @for (opt of row.question.alternatives; track opt.letter) {
                  <div class="alt-row" [class.correct]="opt.isCorrect" [class.chosen]="row.answer.selected.includes(opt.letter)">
                    <span class="alt-letter">{{ opt.letter }}</span>
                    <div>
                      <div class="alt-text">
                        <app-annotated-text
                          [blockId]="'alt-' + row.question.id + '-' + opt.letter"
                          [text]="opt.text"
                          [highlights]="marksFor(row.question.id, opt.letter, opt.text, 'highlights')"
                          [strikethroughs]="marksFor(row.question.id, opt.letter, opt.text, 'strikethroughs')"
                        />
                      </div>
                      @if (opt.comment) {
                        <div class="alt-comment">
                          <div class="alt-comment-label">
                            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>
                            <span>{{ i18n.t('reviewViewer.comment') }}</span>
                          </div>
                          <app-markdown-renderer [source]="opt.comment" />
                        </div>
                      }
                    </div>
                  </div>
                }
                @if (row.question.generalComment) {
                  <div class="general-comment">
                    <span class="ui-label">{{ i18n.t('quizResults.generalComment') }}</span>
                    <app-markdown-renderer [source]="row.question.generalComment" />
                  </div>
                }
                <app-question-correction [question]="row.question" />
                <app-answer-feedback
                  [feedback]="feedbackFor(row.question.id)"
                  [correct]="row.answer.correct"
                  [letters]="lettersOf(row.question)"
                  [selected]="row.answer.selected"
                  (changed)="quiz.updateFinishedFeedback(row.question.id, $event)"
                />
                <div class="row-actions">
                  <span class="ui-faint"><app-icon name="clock" size="14" /> {{ formatClockValue(timeFor(row.question.id)) }}</span>
                  <span class="row-actions-right">
                  <button type="button" class="ui-btn ui-btn-sm flag-toggle" [class.active]="isFlagged(row.question.id)" [attr.aria-pressed]="isFlagged(row.question.id)" (click)="quiz.toggleFinishedReviewFlag(row.question.id)">
                    <app-icon name="flag" size="14" /> {{ isFlagged(row.question.id) ? i18n.t('quizResults.unmarkForReview') : i18n.t('quizResults.markForReview') }}
                  </button>
                  <button type="button" class="ui-btn ui-btn-sm" (click)="tutorFor.set(row.question)"><app-icon name="sparkles" /> {{ i18n.t('tutor.ask') }}{{ tutorCount(row.question.id) ? ' (' + tutorCount(row.question.id) + ')' : '' }}</button>
                  </span>
                </div>
              </div>
            }
          </div>
        } @empty {
          <p class="ui-muted">{{ i18n.t('quizResults.filterEmpty') }}</p>
        }
      </div>
      @if (tutorFor(); as tq) {
        <app-tutor-dialog [question]="tq" [selected]="answerFor(tq.id)" (closed)="tutorFor.set(null)" />
      }

      <div class="results-actions">
        @if (quiz.cameFromHistory()) {
          <button type="button" class="ui-btn ui-btn-primary" (click)="quiz.viewHistory()">{{ i18n.t('quizResults.backToHistory') }}</button>
        } @else {
          <button type="button" class="ui-btn ui-btn-primary" (click)="quiz.reset()">{{ i18n.t('quizResults.newQuiz') }}</button>
        }
      </div>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .verdict { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: var(--space-sm) var(--space-md); border-radius: var(--radius-md); min-width: 120px; text-align: center; }
      .verdict strong { font-size: 18px; letter-spacing: 0.04em; text-transform: uppercase; }
      .verdict span { font-size: var(--font-size-xs); }
      .verdict.pass { background: rgba(0, 184, 148, 0.12); color: var(--color-green); }
      .verdict.fail { background: rgba(214, 48, 49, 0.1); color: var(--color-red); }
      .counts { display: flex; flex-wrap: wrap; gap: 6px; }
      .count-pill.good strong { color: var(--color-green); }
      .count-pill.bad strong { color: var(--color-red); }
      .count-pill.blank strong { color: var(--text-faint); }
      .count-pill.flagged strong, .count-pill.flagged app-icon { color: var(--color-amber); }
      .row-flag { display: inline-flex; color: var(--color-amber); flex-shrink: 0; }
      .flag-toggle { display: inline-flex; align-items: center; gap: 6px; }
      .flag-toggle.active { border-color: var(--color-amber); color: var(--color-amber); background: rgba(225, 112, 85, 0.08); }
      .row-actions-right { display: inline-flex; flex-wrap: wrap; gap: var(--space-sm); justify-content: flex-end; }
      .blank-warning { padding: var(--space-sm) var(--space-md); border-radius: var(--radius-md); background: rgba(225, 112, 85, 0.1); color: var(--color-amber); font-size: var(--font-size-sm); }
      .domain-table-wrap { overflow-x: auto; }
      .domain-table { width: 100%; border-collapse: collapse; font-size: var(--font-size-sm); }
      .domain-table th, .domain-table td { padding: 6px 8px; border-bottom: 1px solid var(--bg-border); text-align: left; vertical-align: middle; }
      .domain-table thead th { font-size: var(--font-size-xs); color: var(--text-faint); text-transform: uppercase; letter-spacing: 0.05em; }
      .domain-table td { font-family: var(--font-mono); white-space: nowrap; }
      .domain-table th[scope='row'] { font-weight: 500; min-width: 160px; }
      .general-comment { margin-top: var(--space-sm); padding: var(--space-sm); border-radius: var(--radius-md); background: var(--bg-elevated); }
      .row-actions { display: flex; align-items: center; justify-content: space-between; margin-top: var(--space-sm); }
      .results-card { display: flex; flex-direction: column; gap: var(--space-md); padding: var(--space-lg); background: var(--bg-surface); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); }
      /* Same look as the runner's marks (see quiz-runner.component.ts). */
      :host ::ng-deep mark { background: var(--mark-bg); color: var(--mark-fg); border-radius: 2px; }
      :host ::ng-deep s { text-decoration-color: var(--color-red); }
      .student-note { padding: var(--space-sm) var(--space-md); border-left: 3px solid var(--color-amber); background: var(--bg-elevated); border-radius: var(--radius-sm); }
      .student-note p { margin: var(--space-xs) 0 0; white-space: pre-wrap; font-size: var(--font-size-sm); }
      .result-stem { padding-bottom: var(--space-sm); border-bottom: 1px solid var(--bg-border); margin-bottom: var(--space-sm); }
      .card-header h2 { font-size: var(--font-size-xl); margin-bottom: var(--space-xs); }
      .subtitle { color: var(--text-muted); font-size: var(--font-size-sm); }
      .exam-source { color: var(--text-secondary); font-size: var(--font-size-sm); font-weight: 600; }

      .score-hero { display: flex; align-items: center; gap: var(--space-lg); }
      .score-ring { --pct: 0; width: 96px; height: 96px; border-radius: 50%; background: conic-gradient(var(--color-purple) calc(var(--pct) * 1%), var(--bg-border) 0); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
      .score-ring-inner { width: 76px; height: 76px; border-radius: 50%; background: var(--bg-surface); display: flex; flex-direction: column; align-items: center; justify-content: center; }
      .score-ring-inner strong { font-size: var(--font-size-xl); color: var(--text-primary); line-height: 1; }
      .score-ring-inner span { font-size: var(--font-size-xs); color: var(--text-muted); }
      .score-meta p { margin: 0 0 4px; font-size: var(--font-size-sm); color: var(--text-muted); }
      .score-meta strong { color: var(--text-primary); }
      .domain-name { width: 150px; font-size: var(--font-size-sm); color: var(--text-secondary); flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .domain-track { flex: 1; height: 8px; border-radius: 999px; background: var(--bg-border); overflow: hidden; }
      .domain-fill { height: 100%; border-radius: 999px; background: var(--color-green); }
      .domain-fill.warn { background: var(--color-amber); }

      .result-list { display: flex; flex-direction: column; gap: var(--space-sm); }
      .result-row { border-radius: var(--radius-md); border: 1px solid var(--bg-border); overflow: hidden; }
      .result-row-header { display: flex; width: 100%; align-items: center; gap: var(--space-sm); padding: var(--space-sm) var(--space-md); cursor: pointer; background: var(--bg-input); border: none; text-align: left; font-family: var(--font-family); }
      .status-icon { width: 20px; height: 20px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
      .result-row.correct .status-icon { background: var(--color-green); }
      .result-row.incorrect .status-icon { background: var(--color-red); }
      /* Unanswered is a distinct neutral state, not a wrong answer: a grey dash
       * badge so a skipped question does not read as "you got this wrong". */
      .result-row.unanswered .status-icon { background: var(--text-faint); }
      .result-row-title { flex: 1; min-width: 0; font-size: var(--font-size-sm); font-weight: 500; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .chevron { color: var(--text-muted); transition: transform var(--transition-fast); flex-shrink: 0; }
      .result-row.expanded .chevron { transform: rotate(180deg); }
      .result-row-body { padding: var(--space-md); border-top: 1px solid var(--bg-border); display: flex; flex-direction: column; gap: var(--space-sm); }

      .alt-row { display: flex; gap: var(--space-sm); align-items: flex-start; padding: var(--space-sm); border-radius: var(--radius-md); border: 1px solid var(--bg-border); }
      .alt-row.correct { border-color: var(--color-green); background: rgba(0, 184, 148, 0.08); }
      .alt-row.chosen:not(.correct) { border-color: var(--color-red); background: rgba(214, 48, 49, 0.08); }
      .alt-letter { width: 22px; height: 22px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: var(--font-size-xs); background: var(--bg-elevated); color: var(--text-secondary); flex-shrink: 0; }
      .alt-row.correct .alt-letter { background: var(--color-green); color: #fff; }
      .alt-row.chosen:not(.correct) .alt-letter { background: var(--color-red); color: #fff; }
      .alt-text { font-size: var(--font-size-sm); font-weight: 500; color: var(--text-primary); }
      .alt-comment { margin: var(--space-sm) 0 0; padding: var(--space-sm) var(--space-md); border-radius: var(--radius-sm); background: var(--bg-elevated); border-left: 2px solid var(--bg-border); font-size: var(--font-size-sm); color: var(--text-muted); line-height: 1.5; }
      .alt-comment-label { display: flex; align-items: center; gap: 4px; margin-bottom: 4px; color: var(--text-faint); font-size: var(--font-size-xs); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }

      .time-limit-block { padding: var(--space-md); border-radius: var(--radius-md); background: var(--bg-elevated); border: 1px solid var(--bg-border); }
      .time-limit-value { margin: var(--space-sm) 0 0; font-size: var(--font-size-sm); color: var(--text-secondary); line-height: 1.5; }

      .results-actions { display: flex; justify-content: flex-end; margin-top: var(--space-sm); }
    `,
  ],
})
export class QuizResultsComponent {
  protected readonly quiz = inject(QuizService);
  protected readonly i18n = inject(I18nService);
  /** Study track of the workspace's container: picks the concurso wording where it differs. */
  protected readonly studyTrack = inject(PacksService).activeTrack;
  private readonly banks = inject(BanksService);

  /** Same author/version line the setup shows for a paused session. */
  banksOf(attempt: QuizAttempt): string {
    return attemptBankLabel(attempt, (id) => this.banks.getById(id), {
      allBanks: this.i18n.t('quizSetup.resumeAllBanks'),
      untitled: this.i18n.t('banks.untitled'),
      deleted: this.i18n.t('quizSetup.resumeDeletedBank'),
    });
  }

  protected readonly score = this.quiz.score;
  protected readonly domainBreakdown = this.quiz.domainBreakdown;
  protected readonly expandedId = signal<string | null>(null);

  protected readonly scorePercent = computed(() => this.quiz.lastAttempt()?.scorePercent ?? 0);
  /** Two decimals as the norm, but a whole number (e.g. exactly 100 or 0) drops
   * the ".00" so "100%" fits inside the score ring without shrinking the font. */
  protected readonly scoreLabel = computed(() => {
    const pct = this.scorePercent();
    return Number.isInteger(pct) ? String(pct) : pct.toFixed(2);
  });
  protected readonly excludedCount = computed(() => (this.quiz.lastAttempt()?.answers ?? []).filter((a) => a.excluded).length);
  protected readonly partialCredit = computed(() => this.quiz.lastAttempt()?.partialCredit ?? false);
  protected readonly showTimeLimitScore = signal(false);
  protected readonly timeLimitScore = computed(() => {
    const attempt = this.quiz.lastAttempt();
    return attempt ? attemptScoreAtTimeLimit(attempt) : null;
  });

  formatScore(n: number): string {
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  }

  formatClockValue(seconds: number): string {
    return formatClock(seconds);
  }

  protected readonly weakestDomain = computed(() => {
    const breakdown = this.domainBreakdown().filter((d) => d.total > 0);
    if (breakdown.length < 2) return null;
    return breakdown.reduce((worst, d) => (d.correct / d.total < worst.correct / worst.total ? d : worst));
  });

  protected readonly reviewItems = computed<ReviewItem[]>(() => {
    const answers = this.quiz.answerByQuestionId();
    return this.quiz.questions().map((question, index) => ({
      question,
      index,
      answer: answers[question.id] ?? { selected: [], checked: true, correct: false, score: 0 },
    }));
  });

  protected readonly filter = signal<ResultFilter>('all');
  protected readonly tutorFor = signal<Question | null>(null);

  protected readonly filteredItems = computed(() => {
    const f = this.filter();
    if (f === 'all') return this.reviewItems();
    if (f === 'flagged') return this.reviewItems().filter((r) => this.isFlagged(r.question.id));
    return this.reviewItems().filter((r) => itemStatus(r.answer) === f);
  });

  protected readonly counts = computed(() => {
    const c = { correct: 0, incorrect: 0, blank: 0 };
    for (const r of this.reviewItems()) c[itemStatus(r.answer)] += 1;
    return c;
  });

  /** Review flags come from the attempt itself (finished or reopened from
   * History), which is also what Export reads. */
  private readonly flaggedIds = computed(
    () => new Set((this.quiz.lastAttempt()?.answers ?? []).filter((a) => a.markedForReview).map((a) => a.questionId)),
  );
  protected readonly flaggedCount = computed(() => this.flaggedIds().size);

  isFlagged(id: string): boolean {
    return this.flaggedIds().has(id);
  }

  protected readonly passed = computed(() => this.scorePercent() >= this.quiz.passingScorePercent());
  protected readonly totalTime = computed(() =>
    Object.values(this.quiz.timeSpentById()).reduce((sum, t) => sum + t, 0),
  );

  timeFor(id: string): number {
    return this.quiz.timeSpentById()[id] ?? 0;
  }

  /** Saved answers of the attempt on screen, by question id. */
  private readonly savedAnswers = computed(
    () => new Map((this.quiz.lastAttempt()?.answers ?? []).map((a) => [a.questionId, a])),
  );

  /** Highlight or strike-through ranges saved for one block ('stem' or a shown
   * letter), only when the text shown is the one they were made on (a later
   * correction would make the offsets point at the wrong words). */
  marksFor(id: string, block: string, text: string, kind: 'highlights' | 'strikethroughs'): TextRange[] {
    const saved = this.savedAnswers().get(id);
    if (!saved) return [];
    const original = block === 'stem' ? saved.stemSnapshot : saved.alternativesSnapshot.find((a) => a.letter === block)?.text;
    if (original !== undefined && original !== text) return [];
    return saved[kind][block] ?? [];
  }

  /** The student's note on the question during the exam, if any. */
  noteFor(id: string): string {
    return this.savedAnswers().get(id)?.note?.trim() ?? '';
  }

  feedbackFor(id: string): AnswerFeedback {
    return this.quiz.feedbackById()[id] ?? {};
  }

  lettersOf(q: Question): string[] {
    return q.alternatives.map((a) => a.letter);
  }

  answerFor(id: string): string[] {
    return this.quiz.answerByQuestionId()[id]?.selected ?? [];
  }

  tutorCount(id: string): number {
    return Math.floor((this.quiz.tutorById()[id]?.length ?? 0) / 2);
  }

  protected readonly summary = computed(() => {
    const settings = this.quiz.settings();
    const modeLabel = settings.mode === 'instant' ? this.i18n.t('quizSetup.instantFeedback') : this.i18n.t('quizSetup.examSimulation');
    return this.i18n.t('quizResults.summaryLine', { mode: modeLabel, count: this.quiz.questions().length });
  });

  toggle(questionId: string): void {
    this.expandedId.set(this.expandedId() === questionId ? null : questionId);
  }
}
