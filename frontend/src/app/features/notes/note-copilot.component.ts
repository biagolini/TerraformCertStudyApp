import { IconComponent } from '../../shared/components/icon.component';
import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { BedrockService } from '../../core/services/bedrock.service';
import { Pack, toPackContext } from '../../core/models/pack.model';
import { SettingsService } from '../../core/services/settings.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { COPILOT_ACTIONS, COPILOT_ACTION_INSTRUCTIONS, CONCEPT_APPLY_REQUEST, CopilotAction, buildConceptProposalRequest } from '../../core/utils/assistant-prompt.util';
import { applyNoteEdits, parseNoteEdits } from '../../core/utils/note-edit.util';

const EDIT_MARKER = /^\s*===\s*EDIT\s*===\s*$/im;

function hasEditBlocks(content: string): boolean {
  return EDIT_MARKER.test(content);
}
import { ConceptRequest } from '../../core/services/note-integration.service';
import { examPath } from '../../core/utils/routes.util';
import { MarkdownRendererComponent } from '../review-viewer/markdown-renderer.component';
import { AiDisclaimerComponent } from '../../shared/components/ai-disclaimer.component';

interface CopilotMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Short label shown instead of the long instruction (one-click actions) or the full updated note (applied concept). */
  label?: string;
  /** The reply's edits were handed to the editor as a highlighted change to approve. */
  applied?: boolean;
  /** The reply hit the model's output limit and is incomplete. */
  truncated?: boolean;
}

/**
 * Side panel that reads the note being edited and answers through Bedrock
 * (/converse streaming). A reply that changes the note carries edit blocks,
 * which the editor shows highlighted in the note to approve or discard; other
 * replies are Markdown the user can insert at the cursor, append, or use to
 * replace the note. Nothing is applied without a click.
 * The conversation lives only for the editing session (per note id).
 */
@Component({
  selector: 'app-note-copilot',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent, FormsModule, MarkdownRendererComponent, AiDisclaimerComponent],
  template: `
    <aside class="copilot ui-card" [attr.aria-label]="i18n.t('notes.copilot')">
      <header class="head">
        <span class="badge" aria-hidden="true"><app-icon name="sparkles" size="18" /></span>
        <div class="head-text">
          <strong>{{ i18n.t('notes.copilotTitle') }}</strong>
          <span class="ui-faint">{{ i18n.t('notes.copilotSubtitle') }}</span>
        </div>
        <button type="button" class="ui-btn ui-btn-ghost ui-btn-icon" (click)="closed.emit()" [attr.aria-label]="i18n.t('common.close')"><app-icon name="x" /></button>
      </header>
      @if (concept(); as c) {
        <div class="concept">
          <span class="ui-label">{{ i18n.t('notes.conceptFrom') }}</span>
          <strong class="concept-title">{{ c.question.title }}</strong>
          @if (conceptPending()) {
            <span class="ui-faint concept-hint">{{ i18n.t('notes.conceptReady') }}</span>
          }
          @if (c.fromQuiz) {
            <button type="button" class="ui-link" (click)="backToQuiz(c.packId)"><app-icon name="arrow-left" size="12" /> {{ i18n.t('notes.backToQuiz') }}</button>
          }
        </div>
      }
      <div class="ui-chip-row actions">
        @for (a of actions; track a) {
          <button type="button" class="ui-chip" [disabled]="streaming()" (click)="runAction(a)">{{ i18n.t('copilot.' + a) }}</button>
        }
      </div>
      <div class="thread" #thread>
        @if (messages().length === 0 && !streaming()) {
          <p class="ui-muted hint">{{ i18n.t('notes.copilotHint') }}</p>
        }
        @for (m of messages(); track $index) {
          <div class="msg" [class.user]="m.role === 'user'">
            @if (m.role === 'user') {
              <p>{{ m.label ?? m.content }}</p>
            } @else if (m.applied) {
              @if (explanation(m.content); as text) {
                <app-markdown-renderer [source]="text" />
              }
              <p class="applied"><app-icon name="check" size="14" /> {{ m.label }}</p>
            } @else {
              <app-markdown-renderer [source]="m.content" />
              @if (m.truncated) {
                <p class="truncated" role="note"><app-icon name="flag" size="14" /> {{ i18n.t('notes.replyCutOff') }}</p>
              }
              @if ($last && !streaming() && !hasEdits(m.content)) {
                @if (proposalPending()) {
                  <p class="truncated" role="note"><app-icon name="flag" size="14" /> {{ i18n.t('notes.noNewChange') }}</p>
                }
                <div class="msg-actions">
                  <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="applyConcept()"><app-icon name="check" size="14" /> {{ i18n.t('notes.applyConcept') }}</button>
                </div>
              }
              <div class="msg-actions">
                <button type="button" class="ui-btn ui-btn-sm" (click)="insert.emit(m.content)">{{ i18n.t('notes.insertAtCursor') }}</button>
                <button type="button" class="ui-btn ui-btn-sm" (click)="append.emit(m.content)">{{ i18n.t('notes.appendToNote') }}</button>
                @if (!m.truncated) {
                  <button type="button" class="ui-btn ui-btn-sm" (click)="confirmReplace.set($index)">{{ i18n.t('notes.replaceNote') }}</button>
                }
                <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost" (click)="copy(m.content)">{{ copied() === $index ? i18n.t('notes.copied') : i18n.t('notes.copy') }}</button>
              </div>
              @if (confirmReplace() === $index) {
                <div class="confirm">
                  <span>{{ i18n.t('notes.replaceConfirm') }}</span>
                  <button type="button" class="ui-btn ui-btn-sm" (click)="confirmReplace.set(null)">{{ i18n.t('common.cancel') }}</button>
                  <button type="button" class="ui-btn ui-btn-sm ui-btn-danger" (click)="doReplace(m.content)">{{ i18n.t('notes.replaceNote') }}</button>
                </div>
              }
            }
          </div>
        }
        @if (streaming()) {
          <div class="msg">
            @if (draft()) {
              @if (explanation(draft()); as text) {
                <app-markdown-renderer [source]="text" />
              }
              @if (hasEdits(draft())) {
                <p class="ui-muted">{{ i18n.t('notes.preparingChange') }}</p>
              }
            } @else {
              <p class="ui-muted">{{ i18n.t('tutor.thinking') }}</p>
            }
          </div>
        }
        @if (error()) {
          <p class="error" role="alert">{{ error() }}</p>
        }
      </div>
      <form class="composer" (ngSubmit)="ask(question())">
        <label class="ui-sr-only" for="copilot-input">{{ i18n.t('notes.copilotPlaceholder') }}</label>
        <textarea #input id="copilot-input" class="ui-input" name="q" [attr.rows]="conceptPending() ? 4 : 2" [(ngModel)]="question" [placeholder]="i18n.t('notes.copilotPlaceholder')" (keydown.enter)="onEnter($event)"></textarea>
        @if (streaming()) {
          <button type="button" class="ui-btn" (click)="stop()">{{ i18n.t('tutor.stop') }}</button>
        } @else {
          <button type="submit" class="ui-btn ui-btn-accent" [disabled]="!question().trim()">{{ i18n.t('tutor.send') }}</button>
        }
      </form>
      <app-ai-disclaimer />
    </aside>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .copilot {
        position: sticky;
        top: calc(var(--header-height) + 56px);
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        max-height: calc(100vh - var(--header-height) - 80px);
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
      }
      .badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border-radius: var(--radius-md);
        background: linear-gradient(135deg, var(--color-purple), var(--color-blue));
        color: #fff;
      }
      .head-text {
        display: flex;
        flex-direction: column;
        flex: 1;
        line-height: 1.2;
      }
      .actions {
        padding-bottom: var(--space-sm);
        border-bottom: 1px solid var(--bg-border);
      }
      .thread {
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        min-height: 160px;
      }
      .hint {
        font-size: var(--font-size-sm);
      }
      .msg {
        padding: var(--space-sm);
        border-radius: var(--radius-md);
        background: var(--bg-elevated);
        font-size: var(--font-size-sm);
      }
      .msg.user {
        background: rgba(108, 92, 231, 0.12);
        align-self: flex-end;
        max-width: 90%;
      }
      .msg-actions,
      .confirm {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: var(--space-sm);
        align-items: center;
      }
      .composer {
        display: flex;
        gap: var(--space-sm);
        align-items: flex-end;
      }
      .composer textarea {
        flex: 1;
      }
      .error {
        color: var(--color-red);
        font-size: var(--font-size-sm);
      }
      .concept {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: var(--space-sm);
        border-radius: var(--radius-md);
        background: rgba(108, 92, 231, 0.08);
      }
      .concept-title {
        font-size: var(--font-size-sm);
      }
      .concept-hint {
        font-size: var(--font-size-xs);
      }
      .truncated {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        color: var(--color-amber);
        font-size: var(--font-size-sm);
      }
      .applied {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--color-green);
        font-weight: 600;
      }
    `,
  ],
})
export class NoteCopilotComponent {
  private readonly bedrock = inject(BedrockService);
  private readonly settings = inject(SettingsService);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18nService);

  readonly noteId = input.required<string>();
  /** Certification the replies are written for; null means a generic IT certification. */
  readonly pack = input<Pack | null>(null);
  readonly title = input.required<string>();
  /** The note as the copilot should see it: with a proposal awaiting approval already applied. */
  readonly markdown = input.required<string>();
  /** A mock-exam question whose concept should go into this note: pre-fills the request; the reply proposes edits to approve. */
  readonly concept = input<ConceptRequest | null>(null);
  /** The editor still shows a change from an earlier reply, waiting for approval. */
  readonly proposalPending = input(false);
  readonly insert = output<string>();
  readonly append = output<string>();
  readonly replace = output<string>();
  /** A change the AI wants to make, for the editor to show as a diff and the student to approve. */
  readonly propose = output<{ before: string; after: string }>();
  readonly closed = output<void>();

  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');

  protected readonly actions = COPILOT_ACTIONS;
  readonly question = signal('');
  /** A concept request waiting in the composer; the first send carries the question with it. */
  readonly conceptPending = signal<ConceptRequest | null>(null);
  private readonly input = viewChild<ElementRef<HTMLTextAreaElement>>('input');
  readonly messages = signal<CopilotMessage[]>([]);
  readonly streaming = signal(false);
  readonly draft = signal('');
  readonly error = signal<string | null>(null);
  readonly confirmReplace = signal<number | null>(null);
  readonly copied = signal<number | null>(null);
  private controller: AbortController | null = null;
  private conceptStarted: string | null = null;

  constructor() {
    // A concept request pre-fills the composer (once per question) instead of
    // sending right away: the student can adjust the request, or just press Enter.
    effect(() => {
      const c = this.concept();
      if (!c || this.conceptStarted === c.question.id) return;
      this.conceptStarted = c.question.id;
      untracked(() => {
        this.conceptPending.set(c);
        this.question.set(this.i18n.t('notes.conceptAsk', { title: c.question.title }));
        requestAnimationFrame(() => this.input()?.nativeElement.focus());
      });
    });
  }

  /** The last reply described a change in prose: ask for it as edit blocks, to show in the note as a diff to approve. */
  applyConcept(): void {
    void this.send(CONCEPT_APPLY_REQUEST, this.i18n.t('notes.applyConcept'), true);
  }


  /** A reply's prose, without its edit blocks (those are shown in the note as a diff). */
  explanation(content: string): string {
    return content.split(EDIT_MARKER)[0].replace(/^\s*===\s*EXPLANATION\s*===\s*$/im, '').trim();
  }

  hasEdits(content: string): boolean {
    return hasEditBlocks(content);
  }

  backToQuiz(packId: string): void {
    void this.router.navigate(examPath(packId, 'quiz'));
  }

  runAction(action: CopilotAction): void {
    void this.send(COPILOT_ACTION_INSTRUCTIONS[action], this.i18n.t('copilot.' + action));
  }

  ask(text: string): void {
    const content = text.trim();
    if (!content) return;
    this.question.set('');
    const c = this.conceptPending();
    if (c) {
      this.conceptPending.set(null);
      const request = buildConceptProposalRequest(c.question, c.selected, c.tutor, c.answerHidden);
      void this.send(`${request}\n\n=== WHAT THE STUDENT ASKS ===\n${content}`, content);
      return;
    }
    void this.send(content);
  }

  onEnter(event: Event): void {
    const e = event as KeyboardEvent;
    if (e.shiftKey) return;
    e.preventDefault();
    this.ask(this.question());
  }

  stop(): void {
    this.controller?.abort();
  }

  doReplace(content: string): void {
    this.confirmReplace.set(null);
    this.replace.emit(content);
  }

  async copy(content: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(content);
      const idx = this.messages().findIndex((m) => m.content === content);
      this.copied.set(idx);
      setTimeout(() => this.copied.set(null), 1500);
    } catch {
      /* clipboard unavailable (permissions); nothing else to do */
    }
  }

  private async send(content: string, label?: string, apply = false): Promise<void> {
    if (this.streaming()) return;
    const before = this.markdown();
    this.error.set(null);
    this.messages.update((list) => [...list, { role: 'user', content, label }]);
    // A shared note can be open with no certification around it (All notes
    // page); the prompt then describes a generic IT certification.
    const pack = this.pack();
    this.controller = new AbortController();
    this.streaming.set(true);
    this.draft.set('');
    let reply = '';
    let stopReason = '';
    try {
      for await (const chunk of this.bedrock.streamNoteCopilot(
        this.title(),
        this.markdown(),
        this.messages().map((m) => ({ role: m.role, content: m.content })),
        pack ? toPackContext(pack) : { name: '', description: '', domains: [] },
        this.settings.defaultModel(),
        this.controller.signal,
        this.settings.outputLanguage(),
        (reason) => (stopReason = reason),
        this.proposalPending(),
      )) {
        reply += chunk;
        this.draft.set(reply);
        this.scroll();
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.error.set(err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.streaming.set(false);
      this.draft.set('');
      this.controller = null;
      const truncated = stopReason === 'max_tokens';
      // Any reply with edit blocks is a change to review, whether asked for with a button or in the student's own words.
      if (reply.trim() && (apply || hasEditBlocks(reply))) this.applyEdits(before, reply.trim(), truncated);
      else if (reply.trim()) this.messages.update((list) => [...list, { role: 'assistant', content: reply.trim(), truncated }]);
      else this.messages.update((list) => list.slice(0, -1));
      this.scroll();
    }
  }

  /** Applies the reply's edits to the note, or explains why nothing changed.
   * The note is never touched by a reply that was cut off, has no complete
   * edit, or names only sections the note does not have. */
  private applyEdits(before: string, reply: string, truncated: boolean): void {
    const edits = truncated ? [] : parseNoteEdits(reply);
    const result = edits.length ? applyNoteEdits(before, edits) : null;
    if (!result || result.applied === 0) {
      const reason = truncated
        ? this.i18n.t('notes.applyCutOff')
        : edits.length
          ? this.i18n.t('notes.applySectionNotFound', { sections: result!.missing.join(', ') })
          : this.i18n.t('notes.applyNoEdits');
      this.error.set(reason);
      this.messages.update((list) => [...list, { role: 'assistant', content: reply, truncated }]);
      return;
    }
    this.propose.emit({ before, after: result.markdown });
    const label = result.missing.length
      ? this.i18n.t('notes.changeProposedPartly', { sections: result.missing.join(', ') })
      : this.i18n.t('notes.changeProposed');
    this.messages.update((list) => [...list, { role: 'assistant', content: reply, label, applied: true }]);
  }

  private scroll(): void {
    requestAnimationFrame(() => {
      const el = this.thread()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
}
