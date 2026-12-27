import { MissingImage, missingLocalImages, resolveMissingImages, restoreStoredImagePaths, storedImageRefs } from './note-export';
import { IconComponent } from '../../shared/components/icon.component';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Note, NoteScope, countWords } from '../../core/models/note.model';
import { Pack } from '../../core/models/pack.model';
import { PacksService } from '../../core/services/packs.service';
import { canDeleteInPack, emptyScope, hasAssociation, normalizeScope, resolveScope, scopeForPack, simplifyScope } from '../../core/utils/note-scope.util';
import { NoteScopeEditorComponent, keepCovering } from './note-scope-editor.component';
import { NoteScopeBadgesComponent } from './note-scope-badges.component';
import { NotesService } from '../../core/services/notes.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { MarkdownRendererComponent } from '../review-viewer/markdown-renderer.component';
import { NoteCopilotComponent } from './note-copilot.component';
import { ConceptRequest, NoteIntegrationService } from '../../core/services/note-integration.service';
import { SettingsService } from '../../core/services/settings.service';
import { noteOutline } from '../../core/utils/note-outline.util';
import { diffLines } from '../../core/utils/line-diff.util';
import { diffMarkdown } from '../../core/utils/markdown-diff.util';
import { readingThemeClass } from '../../core/models/settings.model';
import { NoteOutlineComponent } from './note-outline.component';
import { NoteHistoryComponent } from './note-history.component';
import { NoteThemePickerComponent } from './note-theme-picker.component';
import { NoteExportMenuComponent } from './note-export-menu.component';

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function imageFiles(list: FileList | null | undefined): File[] {
  return Array.from(list ?? []).filter((f) => IMAGE_TYPES.includes(f.type));
}

/** While editing: Markdown only, or Markdown beside a live preview. */
type EditLayout = 'edit' | 'split';
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Study note page. Opens in reading mode (rendered preview, optional sticky
 * heading index); "Edit" switches to Markdown and nothing is written until
 * "Save", since every save becomes a restorable version (S3 versioning, see
 * NoteHistoryComponent). AI copilot changes made while reading are saved at
 * once, as that is an explicit action too.
 */
const NOTE_UPLOAD_MAX_BYTES = 1024 * 1024;

/** Order-insensitive comparison key for a scope draft. */
function scopeKey(scope: NoteScope): string {
  return JSON.stringify({ all: scope.all, providers: [...scope.providers].sort(), packIds: [...scope.packIds].sort() });
}

@Component({
  selector: 'app-note-editor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[style.--note-bar-height]': "barHeight() + 'px'" },
  imports: [IconComponent, FormsModule, MarkdownRendererComponent, NoteCopilotComponent, NoteOutlineComponent, NoteHistoryComponent, NoteThemePickerComponent, NoteExportMenuComponent, NoteScopeEditorComponent, NoteScopeBadgesComponent],
  template: `
    <div class="editor-shell" [class.with-copilot]="copilotOpen()">
      <div class="editor-main">
        <div class="topbar" #topbar [class.stuck]="barStuck()">
          <button type="button" class="ui-btn ui-btn-sm" (click)="leave()"><app-icon name="arrow-left" /> {{ i18n.t('notes.backToNotes') }}</button>
          <span class="ui-faint stats">{{ i18n.t('notes.words', { n: words() }) }} · {{ i18n.t('notes.readTime', { n: readMinutes() }) }}</span>
          <span class="save-state" [class.error]="saveState() === 'error'" aria-live="polite">{{ saveLabel() }}</span>
          <span class="spacer"></span>
          @if (editing()) {
            <div class="ui-segmented" role="group" [attr.aria-label]="i18n.t('notes.viewMode')">
              @for (m of layouts; track m) {
                <button type="button" [class.on]="layout() === m" (click)="layout.set(m)" [attr.aria-pressed]="layout() === m">{{ i18n.t('notes.mode_' + m) }}</button>
              }
            </div>
            <button type="button" class="ui-btn ui-btn-sm" [disabled]="saveState() === 'saving'" (click)="cancelEdit()">{{ i18n.t('common.cancel') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" [disabled]="!canSave() || saveState() === 'saving'" (click)="saveEdit()"><app-icon name="check" /> {{ i18n.t('common.save') }}</button>
          } @else {
            <button type="button" class="ui-btn ui-btn-sm" [class.ui-btn-soft]="outlineOpen()" (click)="settings.setNoteOutlineOpen(!outlineOpen())" [attr.aria-pressed]="outlineOpen()"><app-icon name="list-ordered" /> {{ i18n.t('notes.outline') }}</button>
            <app-note-theme-picker />
            <app-note-export-menu [title]="title()" [markdown]="body()" />
            <button type="button" class="ui-btn ui-btn-sm copy" [class.done]="copyState() === 'copied'" [disabled]="loading()" (click)="copyNote()" [title]="copyState() === 'failed' ? i18n.t('notes.copyFailed') : i18n.t('notes.copyNoteHint')">
              <app-icon [name]="copyState() === 'copied' ? 'check' : 'copy'" /> {{ copyState() === 'copied' ? i18n.t('notes.copied') : i18n.t('notes.copy') }}
            </button>
            <span class="ui-sr-only" aria-live="polite">{{ copyState() === 'copied' ? i18n.t('notes.copied') : copyState() === 'failed' ? i18n.t('notes.copyFailed') : '' }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="historyOpen.set(true)"><app-icon name="clock" /> {{ i18n.t('notes.historyButton') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" [disabled]="loading()" (click)="startEdit()"><app-icon name="pencil" /> {{ i18n.t('notes.edit') }}</button>
          }
          <button type="button" class="ui-btn ui-btn-sm" [disabled]="loading() || saveState() === 'saving'" (click)="mdInput.click()" [title]="i18n.t('notes.uploadMdHint')"><app-icon name="upload" /> {{ i18n.t('notes.uploadMd') }}</button>
          <input #mdInput type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden (change)="onMarkdownFile($event)" />
          <button type="button" class="ui-btn ui-btn-sm ui-btn-soft" (click)="copilotOpen.set(!copilotOpen())" [attr.aria-pressed]="copilotOpen()"><app-icon name="sparkles" /> {{ i18n.t('notes.copilot') }}</button>
          <!-- A note shared with all certifications or a provider is only deleted from the All notes page. -->
          <button
            type="button"
            class="ui-btn ui-btn-sm ui-btn-danger"
            [disabled]="!canDelete()"
            (click)="confirmDelete.set(true)"
            [attr.aria-label]="canDelete() ? i18n.t('notes.deleteNote') : i18n.t('notes.deleteOnlyFromAll')"
            [title]="canDelete() ? i18n.t('notes.deleteNote') : i18n.t('notes.deleteOnlyFromAll')"
          ><app-icon name="trash" /></button>
        </div>

        @if (confirmLeave()) {
          <div class="confirm" role="alert">
            <span>{{ i18n.t('notes.unsavedLeave') }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="confirmLeave.set(false)">{{ i18n.t('notes.keepEditing') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-danger" (click)="discardAndLeave()">{{ i18n.t('notes.discardChanges') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="saveAndLeave()">{{ i18n.t('common.save') }}</button>
          </div>
        }

        @if (missingImages(); as mi) {
          <div class="confirm missing-images" role="alert">
            <span>{{ i18n.t('notes.missingImagesIntro', { file: mi.fileName, n: mi.items.length }) }}</span>
            <ul>
              @for (item of mi.items; track item.link; let i = $index) {
                <li>
                  <code>{{ item.file }}</code>
                  @if (item.alt) { <span class="ui-faint">· {{ item.alt }}</span> }
                  <button type="button" class="ui-btn ui-btn-sm" [disabled]="missingBusy()" (click)="pick.click()">
                    <app-icon name="image" /> {{ item.attached ? item.attached.name : i18n.t('notes.missingImageAdd') }}
                  </button>
                  <input #pick type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden (change)="attachMissing(i, $event)" />
                </li>
              }
            </ul>
            <span class="ui-faint">{{ i18n.t('notes.missingImagesHint') }}</span>
            <button type="button" class="ui-btn ui-btn-sm" [disabled]="missingBusy()" (click)="missingImages.set(null)">{{ i18n.t('common.cancel') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" [disabled]="missingBusy()" (click)="continueWithMissing()">
              {{ missingBusy() ? i18n.t('imageUpload.uploading') : i18n.t('notes.missingImagesContinue') }}
            </button>
          </div>
        }

        @if (pendingUpload(); as up) {
          <div class="confirm" role="alert">
            <span>{{ i18n.t('notes.uploadDiscardsEdits', { file: up.fileName }) }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="pendingUpload.set(null)">{{ i18n.t('common.cancel') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="saveUpload(up.body, up.fileName)">{{ i18n.t('notes.uploadReplace') }}</button>
          </div>
        }

        @if (confirmDelete()) {
          <div class="confirm" role="alert">
            <span>{{ i18n.t('notes.deleteConfirm') }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="confirmDelete.set(false)">{{ i18n.t('common.cancel') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-danger" (click)="remove()">{{ i18n.t('common.delete') }}</button>
          </div>
        }

        @if (editing()) {
          <input class="title-input" [ngModel]="title()" (ngModelChange)="title.set($event)" [attr.aria-label]="i18n.t('notes.noteTitle')" [placeholder]="i18n.t('notes.untitled')" />
          <label class="tags">
            <span aria-hidden="true"><app-icon name="tag" size="14" /></span>
            <span class="ui-sr-only">{{ i18n.t('notes.tags') }}</span>
            <input class="tags-input" [ngModel]="tagsText()" (ngModelChange)="tagsText.set($event)" [placeholder]="i18n.t('notes.tagsPlaceholder')" />
          </label>
        } @else {
          <h1 class="title-input">{{ title() || i18n.t('notes.untitled') }}</h1>
          @if (tagsText().trim()) {
            <p class="tags"><app-icon name="tag" size="14" /> {{ tagsText() }}</p>
          }
        }

        @if (resolved().missing) {
          <div class="scope-alert" role="alert">
            <app-icon name="alert-triangle" />
            <div>
              <strong>{{ i18n.t('notes.scopeMissingTitle') }}</strong>
              <p>{{ i18n.t('notes.scopeMissingBody') }}</p>
            </div>
            @if (!editing()) {
              <button type="button" class="ui-btn ui-btn-sm" (click)="startEdit()">{{ i18n.t('notes.scopeMissingAction') }}</button>
            }
          </div>
        }
        @if (editing()) {
          <app-note-scope-editor [(scope)]="scopeDraft" [lockedPack]="contextPack()" [packs]="packs.packs()" />
        } @else if (!resolved().missing) {
          <app-note-scope-badges [note]="note()" />
        }

        @if (editing()) {
          <div class="toolbar" role="toolbar" [attr.aria-label]="i18n.t('notes.formatting')">
            <button type="button" (click)="wrap('**', '**')" [attr.aria-label]="i18n.t('notes.bold')"><strong>B</strong></button>
            <button type="button" (click)="wrap('*', '*')" [attr.aria-label]="i18n.t('notes.italic')"><em>I</em></button>
            <span class="sep" aria-hidden="true"></span>
            <button type="button" (click)="linePrefix('# ')" aria-label="H1">H1</button>
            <button type="button" (click)="linePrefix('## ')" aria-label="H2">H2</button>
            <button type="button" (click)="linePrefix('### ')" aria-label="H3">H3</button>
            <span class="sep" aria-hidden="true"></span>
            <button type="button" (click)="linePrefix('- ')" [attr.aria-label]="i18n.t('notes.bulletList')"><app-icon name="list" /></button>
            <button type="button" (click)="linePrefix('1. ')" [attr.aria-label]="i18n.t('notes.numberedList')">1.</button>
            <button type="button" (click)="linePrefix('- [ ] ')" [attr.aria-label]="i18n.t('notes.taskList')"><app-icon name="list-checks" /></button>
            <span class="sep" aria-hidden="true"></span>
            <button type="button" (click)="linePrefix('> ')" [attr.aria-label]="i18n.t('notes.quote')"><app-icon name="quote" /></button>
            <button type="button" (click)="wrap('\`', '\`')" [attr.aria-label]="i18n.t('notes.inlineCode')">&lt;/&gt;</button>
            <button type="button" (click)="wrap('\\n\`\`\`\\n', '\\n\`\`\`\\n')" [attr.aria-label]="i18n.t('notes.codeBlock')">{{ '{ }' }}</button>
            <button type="button" (click)="wrap('[', '](https://)')" [attr.aria-label]="i18n.t('notes.link')"><app-icon name="link" /></button>
            <button type="button" class="takeaway" (click)="linePrefix('> **' + i18n.t('notes.keyTakeaway') + ':** ')"><app-icon name="flag" /> {{ i18n.t('notes.keyTakeaway') }}</button>
            <button type="button" (click)="imageInput.click()" [disabled]="uploading()" [title]="i18n.t('notes.imageHint')"><app-icon name="image" /> {{ uploading() ? i18n.t('imageUpload.uploading') : i18n.t('notes.insertImage') }}</button>
            <input #imageInput type="file" accept=".png,.jpg,.jpeg,.gif,.webp" multiple hidden (change)="onImage($event)" />
          </div>
        }

        @if (uploadedFile(); as file) {
          <div class="approved-bar" role="status">
            <app-icon name="check" size="14" />
            <span>{{ i18n.t('notes.uploadSaved', { file }) }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="historyOpen.set(true)"><app-icon name="clock" size="14" /> {{ i18n.t('notes.historyButton') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon" (click)="uploadedFile.set(null)" [attr.aria-label]="i18n.t('common.close')"><app-icon name="x" size="14" /></button>
          </div>
        }

        @if (lastApproved() !== null && !pendingChange()) {
          <div class="approved-bar" role="status">
            <app-icon name="check" size="14" />
            <span>{{ i18n.t('notes.changeApproved') }}</span>
            <button type="button" class="ui-btn ui-btn-sm" (click)="undoApproved()"><app-icon name="rotate-ccw" size="14" /> {{ i18n.t('notes.undoConcept') }}</button>
            <button type="button" class="ui-btn ui-btn-sm ui-btn-ghost ui-btn-icon" (click)="lastApproved.set(null)" [attr.aria-label]="i18n.t('common.close')"><app-icon name="x" size="14" /></button>
          </div>
        }

        @if (loading()) {
          <p class="ui-muted">{{ i18n.t('common.loading') }}</p>
        } @else if (pendingChange(); as change) {
          <section class="review ui-card" [attr.aria-label]="i18n.t('notes.reviewChange')">
            <header class="review-head">
              <div class="review-title">
                <strong>{{ i18n.t('notes.reviewChange') }}</strong>
                <span class="ui-faint">{{ i18n.t('notes.reviewCounts', { added: diffCounts().added, removed: diffCounts().removed }) }}</span>
              </div>
              <span class="spacer"></span>
              <div class="ui-segmented" role="group" [attr.aria-label]="i18n.t('notes.viewMode')">
                @for (v of reviewViews; track v) {
                  <button type="button" [class.on]="reviewView() === v" (click)="setReviewView(v)" [attr.aria-pressed]="reviewView() === v">{{ i18n.t('notes.review_' + v) }}</button>
                }
              </div>
              <button type="button" class="ui-btn ui-btn-sm" (click)="editChange()"><app-icon name="pencil" /> {{ i18n.t('notes.editChange') }}</button>
              <button type="button" class="ui-btn ui-btn-sm" (click)="discardChange()">{{ i18n.t('notes.discardChange') }}</button>
              <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="approveChange()"><app-icon name="check" /> {{ i18n.t('notes.approveChange') }}</button>
            </header>
            @if (reviewView() === 'preview') {
              <article class="preview diff-preview" [class]="themeClass()" #diffBox>
                @for (seg of diffSegments(); track $index) {
                  <div class="seg" [class.add]="seg.kind === 'add'" [class.del]="seg.kind === 'del'" [attr.data-first-change]="$index === firstSegment() ? '' : null">
                    @if (seg.kind !== 'same') {
                      <span class="seg-tag">{{ seg.kind === 'add' ? i18n.t('notes.segAdded') : i18n.t('notes.segRemoved') }}</span>
                    }
                    <app-markdown-renderer [source]="seg.markdown" [document]="true" />
                  </div>
                }
              </article>
            } @else {
              <div class="diff" #diffBox>
                @for (line of diff(); track $index) {
                  <div class="diff-line" [class.add]="line.kind === 'add'" [class.del]="line.kind === 'del'" [attr.data-first-change]="$index === firstChange() ? '' : null">
                    <span class="sign" aria-hidden="true">{{ line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ' }}</span>
                    <span class="ui-sr-only">{{ line.kind === 'add' ? i18n.t('notes.lineAdded') : line.kind === 'del' ? i18n.t('notes.lineRemoved') : '' }}</span>
                    <span class="text">{{ line.text || ' ' }}</span>
                  </div>
                }
              </div>
            }
          </section>
        } @else {
          @if (editing()) {
          <div class="panes" [class.split]="layout() === 'split'">
              <textarea
                #area
                class="body"
                [ngModel]="body()"
                (ngModelChange)="onBody($event)"
                (keydown)="onKeydown($event)"
                (paste)="onPaste($event)"
                (dragover)="onDragOver($event)"
                (drop)="onDrop($event)"
                [attr.aria-label]="i18n.t('notes.body')"
                [placeholder]="i18n.t('notes.bodyPlaceholder')"
                spellcheck="true"
              ></textarea>
            @if (layout() === 'split') {
              <article #splitPreview class="preview ui-card" [class]="themeClass()">
                <app-markdown-renderer [source]="body()" [document]="true" />
              </article>
            }
          </div>
          } @else {
            <div class="reader" [class.with-outline]="outlineOpen()">
              @if (outlineOpen()) {
                <aside class="outline-slot">
                  <app-note-outline [items]="outline()" [activeIndex]="activeHeading()" (jump)="scrollToHeading($event)" (closed)="settings.setNoteOutlineOpen(false)" />
                </aside>
              }
              <article #reader class="preview ui-card" [class]="themeClass()">
                @if (body().trim()) {
                  <app-markdown-renderer [source]="body()" [document]="true" />
                } @else {
                  <p class="ui-muted">{{ i18n.t('notes.emptyNote') }}</p>
                  <button type="button" class="ui-btn ui-btn-sm ui-btn-primary" (click)="startEdit()"><app-icon name="pencil" /> {{ i18n.t('notes.edit') }}</button>
                }
              </article>
            </div>
          }
        }
        @if (error()) {
          <p class="error" role="alert">{{ error() }}</p>
        }
      </div>

      @if (copilotOpen()) {
        <app-note-copilot
          [noteId]="note().id"
          [pack]="copilotPack()"
          [title]="title()"
          [markdown]="pendingChange()?.after ?? body()"
          [concept]="concept()"
          [proposalPending]="pendingChange() !== null"
          (insert)="insertAtCursor($event)"
          (append)="append($event)"
          (replace)="replaceAll($event)"
          (propose)="proposeChange($event)"
          (closed)="copilotOpen.set(false)"
        />
      }
    </div>

    @if (historyOpen()) {
      <app-note-history [noteId]="note().id" [title]="title()" (restore)="restoreVersion($event)" (closed)="historyOpen.set(false)" />
    }
  `,
  styles: [
    `
      :host {
        display: block;
        grid-column: 1 / -1;
        min-width: 0;
      }
      .editor-shell {
        display: grid;
        grid-template-columns: 1fr;
        gap: var(--space-lg);
      }
      @media (min-width: 1024px) {
        .editor-shell.with-copilot {
          grid-template-columns: minmax(0, 1fr) 380px;
        }
      }
      .editor-main {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        min-width: 0;
        /* Where the sticky topbar rests: under the app header and the workspace
           tabs (one row of about 44px). Sitting 2px under the tabs, which paint
           above it, hides any subpixel seam the content could show through. */
        --note-bar-top: calc(var(--header-height) + 42px);
        /* Bottom edge of the stuck topbar; the outline and the review header stick below it.
           --note-bar-height is measured (the bar wraps to more rows on a phone). */
        --note-bar-bottom: calc(var(--note-bar-top) + var(--note-bar-height, 48px));
      }
      .topbar {
        /* Stays in reach while a long note scrolls, like the mock-exam toolbar:
           on a phone the actions were otherwise a long scroll back up. */
        position: sticky;
        top: var(--note-bar-top);
        z-index: 3;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
        padding-top: var(--space-sm);
        padding-bottom: var(--space-sm);
        border-bottom: 1px solid var(--bg-border);
        background: var(--bg-base);
      }
      .topbar.stuck {
        box-shadow: var(--shadow-sm);
      }
      .copy.done {
        color: var(--color-green);
      }
      .stats {
        font-family: var(--font-mono);
      }
      .save-state {
        font-size: var(--font-size-sm);
        color: var(--text-muted);
      }
      .save-state.error {
        color: var(--color-red);
      }
      .spacer {
        flex: 1;
      }
      .scope-alert {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-md);
        border: 1px solid var(--color-amber);
        color: var(--text-primary);
      }
      .scope-alert > app-icon {
        color: var(--color-amber);
        margin-top: 2px;
      }
      .scope-alert > div {
        flex: 1 1 240px;
      }
      .scope-alert p {
        margin: 0;
        font-size: var(--font-size-sm);
        color: var(--text-muted);
      }
      .missing-images ul {
        flex-basis: 100%;
        margin: 0;
        padding-left: var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .missing-images li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
      }
      .confirm {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border-radius: var(--radius-md);
        background: rgba(214, 48, 49, 0.06);
        border: 1px solid rgba(214, 48, 49, 0.35);
      }
      .title-input {
        border: 0;
        background: transparent;
        color: var(--text-primary);
        font: inherit;
        font-size: clamp(22px, 3vw, 32px);
        font-weight: 800;
        letter-spacing: -0.02em;
        padding: var(--space-sm) 0 0;
        width: 100%;
      }
      .title-input:focus,
      .tags-input:focus,
      .body:focus {
        outline: none;
      }
      h1.title-input {
        margin: 0;
      }
      p.tags {
        border-bottom: 0;
        font-size: var(--font-size-sm);
      }
      .tags {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--text-muted);
        border-bottom: 1px dashed var(--bg-border);
        padding-bottom: var(--space-sm);
      }
      .tags-input {
        flex: 1;
        border: 0;
        background: transparent;
        color: var(--text-secondary);
        font: inherit;
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 2px;
        padding: 4px;
        border: 1px solid var(--bg-border);
        border-radius: var(--radius-md);
        background: var(--bg-elevated);
      }
      .toolbar button {
        min-width: 34px;
        height: 32px;
        padding: 0 8px;
        border-radius: var(--radius-sm);
        color: var(--text-secondary);
        font-size: var(--font-size-sm);
        font-weight: 600;
      }
      .toolbar button:hover:not(:disabled) {
        background: var(--bg-subtle);
        color: var(--text-primary);
      }
      .toolbar .takeaway {
        color: var(--color-amber);
      }
      .sep {
        width: 1px;
        height: 20px;
        background: var(--bg-border);
        margin: 0 4px;
      }
      .panes {
        display: grid;
        gap: var(--space-md);
        grid-template-columns: 1fr;
      }
      @media (min-width: 900px) {
        /* Side by side, each pane scrolls on its own within the viewport: otherwise the
           textarea stretches to the rendered preview's height and the page scroll is shared. */
        .panes.split {
          grid-template-columns: 1fr 1fr;
          height: calc(100vh - var(--header-height) - 120px);
          min-height: 420px;
        }
        .panes.split .body,
        .panes.split .preview {
          height: 100%;
          min-height: 0;
          overflow: auto;
          resize: none;
        }
      }
      .body {
        width: 100%;
        min-height: 60vh;
        resize: vertical;
        padding: var(--space-md) var(--space-lg);
        border: 1px solid var(--bg-border);
        border-radius: var(--radius-lg);
        background: var(--bg-surface);
        color: var(--text-primary);
        font-family: var(--font-mono);
        font-size: 14px;
        line-height: 1.7;
      }
      .preview {
        min-height: 60vh;
        min-width: 0;
        padding: var(--space-md) var(--space-lg);
        overflow-x: auto;
      }
      .reader {
        display: grid;
        gap: var(--space-md);
        grid-template-columns: minmax(0, 1fr);
        align-items: start;
      }
      .outline-slot {
        /* Stays in view while the note scrolls, just under the sticky topbar. */
        position: sticky;
        top: calc(var(--note-bar-bottom) + var(--space-sm));
        z-index: 2;
        display: flex;
        max-height: calc(100dvh - var(--note-bar-bottom) - 2 * var(--space-sm));
      }
      .outline-slot app-note-outline {
        display: flex;
        flex-direction: column;
        width: 100%;
        max-height: inherit;
        min-height: 0;
      }
      @media (min-width: 900px) {
        .reader.with-outline {
          grid-template-columns: 280px minmax(0, 1fr);
        }
      }
      @media (max-width: 899px) {
        .outline-slot {
          max-height: 45dvh;
        }
      }
      .error {
        color: var(--color-red);
      }
      .approved-bar {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-md);
        background: color-mix(in srgb, var(--color-green) 12%, transparent);
        color: var(--text-primary);
        font-size: var(--font-size-sm);
      }
      .approved-bar span {
        flex: 1;
      }
      .review {
        display: flex;
        flex-direction: column;
        gap: var(--space-sm);
        padding: 0;
        /* clip, not hidden: hidden makes this a scroll container and the sticky header would scroll away with it. */
        overflow: clip;
      }
      .review-head {
        position: sticky;
        top: var(--note-bar-bottom);
        z-index: 2;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--space-sm);
        padding: var(--space-sm) var(--space-md);
        border-bottom: 1px solid var(--bg-border);
        background: var(--bg-surface);
      }
      .review-head .review-title {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .diff {
        padding: var(--space-sm) 0;
        font-family: var(--font-mono);
        font-size: var(--font-size-sm);
        line-height: 1.6;
      }
      .diff-line {
        display: flex;
        gap: var(--space-sm);
        padding: 0 var(--space-md);
        white-space: pre-wrap;
        word-break: break-word;
        scroll-margin-top: calc(var(--header-height) + 140px);
      }
      .diff-line .sign {
        flex: 0 0 1ch;
        color: var(--text-faint);
        user-select: none;
      }
      .diff-line .text {
        flex: 1;
        min-width: 0;
      }
      .diff-line.add {
        background: color-mix(in srgb, var(--color-green) 16%, transparent);
      }
      .diff-line.add .sign {
        color: var(--color-green);
      }
      .diff-line.del {
        background: color-mix(in srgb, var(--color-red) 14%, transparent);
        text-decoration: line-through;
        text-decoration-color: color-mix(in srgb, var(--color-red) 60%, transparent);
      }
      .diff-line.del .sign {
        color: var(--color-red);
      }
      .diff-preview {
        border: 0;
        border-radius: 0 0 var(--radius-lg) var(--radius-lg);
      }
      .seg {
        position: relative;
        scroll-margin-top: calc(var(--header-height) + 140px);
      }
      .seg.add,
      .seg.del {
        margin: var(--space-sm) calc(-1 * var(--space-md));
        padding: var(--space-lg) var(--space-md) var(--space-sm);
        border-left: 4px solid;
        border-radius: var(--radius-sm);
      }
      .seg.add {
        border-color: var(--color-green);
        background: color-mix(in srgb, var(--color-green) 14%, transparent);
      }
      .seg.del {
        border-color: var(--color-red);
        background: color-mix(in srgb, var(--color-red) 12%, transparent);
        text-decoration: line-through;
        text-decoration-color: color-mix(in srgb, var(--color-red) 70%, transparent);
      }
      .seg-tag {
        position: absolute;
        top: var(--space-xs);
        left: var(--space-md);
        font-size: var(--font-size-xs);
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        text-decoration: none;
      }
      .seg.add .seg-tag {
        color: var(--color-green);
      }
      .seg.del .seg-tag {
        color: var(--color-red);
      }
    `,
  ],
})
export class NoteEditorComponent implements OnInit, OnDestroy {
  private readonly notes = inject(NotesService);
  protected readonly packs = inject(PacksService);
  private readonly integration = inject(NoteIntegrationService);
  protected readonly settings = inject(SettingsService);
  protected readonly i18n = inject(I18nService);

  readonly note = input.required<Note>();
  /** The certification the note is open in; null on the All notes page. */
  readonly contextPack = input<Pack | null>(null);
  readonly back = output<void>();
  readonly deleted = output<void>();

  private readonly area = viewChild<ElementRef<HTMLTextAreaElement>>('area');
  private readonly splitPreview = viewChild<ElementRef<HTMLElement>>('splitPreview');
  private readonly reader = viewChild<ElementRef<HTMLElement>>('reader');
  private readonly topbar = viewChild.required<ElementRef<HTMLElement>>('topbar');
  /** The topbar is pinned under the header (adds its shadow). */
  readonly barStuck = signal(false);
  /** Measured topbar height, so the outline and the review header stick just below it. */
  readonly barHeight = signal(48);
  readonly copyState = signal<'idle' | 'copied' | 'failed'>('idle');
  /** An uploaded .md waiting for confirmation because it would drop unsaved edits. */
  readonly pendingUpload = signal<{ fileName: string; body: string } | null>(null);
  /** File name of the last upload, once the API confirmed it stored the new version. */
  readonly uploadedFile = signal<string | null>(null);
  private copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly layouts: EditLayout[] = ['edit', 'split'];
  readonly editing = signal(false);
  readonly layout = signal<EditLayout>('edit');
  readonly copilotOpen = signal(false);
  readonly historyOpen = signal(false);
  /** A mock-exam question whose concept the copilot should fit into this note (see NoteIntegrationService). */
  readonly concept = signal<ConceptRequest | null>(null);
  readonly confirmDelete = signal(false);
  readonly confirmLeave = signal(false);
  readonly loading = signal(true);
  readonly uploading = signal(false);
  readonly error = signal<string | null>(null);
  readonly saveState = signal<SaveState>('idle');

  readonly title = signal('');
  readonly tagsText = signal('');
  readonly body = signal('');
  /** Last saved state, for dirty tracking and Cancel. */
  private readonly saved = signal({ title: '', tags: '', body: '' });

  /** Where the note shows up, being edited; saved together with title, tags and body. */
  readonly scopeDraft = signal<NoteScope>(emptyScope());
  private readonly savedScope = signal('');
  /** The stored scope as the app reads it (a missing association behaves as "all" and is flagged). */
  readonly resolved = computed(() => resolveScope(this.note(), this.notes.packIds()));
  readonly canDelete = computed(() => !this.contextPack() || canDeleteInPack(this.resolved()));
  /** Certification the copilot describes: the one the note is open in, else the first one its scope names. */
  readonly copilotPack = computed<Pack | null>(() => {
    const ctx = this.contextPack();
    if (ctx) return ctx;
    const r = this.resolved();
    const packs = this.packs.packs();
    return packs.find((p) => r.packIds.includes(p.id)) ?? packs.find((p) => !!p.provider && r.providers.includes(p.provider)) ?? null;
  });

  readonly dirty = computed(() => {
    const s = this.saved();
    return (
      this.editing() &&
      (this.body() !== s.body || this.title() !== s.title || this.tagsText() !== s.tags || scopeKey(this.scopeDraft()) !== this.savedScope())
    );
  });
  /** An unassociated note can be saved just to record the association shown in the editor. */
  readonly canSave = computed(() => this.dirty() || (this.editing() && this.resolved().missing && hasAssociation(this.scopeDraft())));
  readonly outlineOpen = this.settings.noteOutlineOpen;
  /** Text theme class for the note body; none when it follows the site theme. */
  readonly themeClass = computed(() => readingThemeClass(this.settings.noteReadingTheme()));
  readonly outline = computed(() => noteOutline(this.body()));
  /** A copilot change waiting for approval, and the text before the last approved one (for Undo). */
  readonly pendingChange = signal<{ before: string; after: string } | null>(null);
  readonly lastApproved = signal<string | null>(null);
  readonly diff = computed(() => {
    const change = this.pendingChange();
    return change ? diffLines(change.before, change.after) : [];
  });
  readonly diffCounts = computed(() => ({
    added: this.diff().filter((l) => l.kind === 'add').length,
    removed: this.diff().filter((l) => l.kind === 'del').length,
  }));
  readonly firstChange = computed(() => this.diff().findIndex((l) => l.kind !== 'same'));
  /** The same change as formatted text, so it reads like the note itself. */
  readonly diffSegments = computed(() => {
    const change = this.pendingChange();
    return change ? diffMarkdown(change.before, change.after) : [];
  });
  readonly firstSegment = computed(() => this.diffSegments().findIndex((s) => s.kind !== 'same'));
  protected readonly reviewViews = ['preview', 'markdown'] as const;
  readonly reviewView = signal<'preview' | 'markdown'>('preview');
  private readonly diffBox = viewChild<ElementRef<HTMLElement>>('diffBox');
  /** Heading the reader is scrolled to (index among all headings). */
  readonly activeHeading = signal<number | null>(null);

  readonly words = computed(() => countWords(this.body()));
  readonly readMinutes = computed(() => Math.max(1, Math.round(this.words() / 200)));
  readonly saveLabel = computed(() => {
    if (this.dirty() && this.saveState() !== 'saving') return this.i18n.t('notes.unsaved');
    switch (this.saveState()) {
      case 'saving':
        return this.i18n.t('notes.saving');
      case 'saved':
        return this.i18n.t('notes.saved');
      case 'error':
        return this.i18n.t('notes.saveFailed');
      default:
        return '';
    }
  });

  private scrollFrame = 0;

  constructor() {
    const onScroll = () => {
      if (this.scrollFrame) return;
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = 0;
        this.updateBarStuck();
        this.trackActiveHeading();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      if (this.scrollFrame) cancelAnimationFrame(this.scrollFrame);
      if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
    });
    afterNextRender(() => {
      const bar = this.topbar().nativeElement;
      this.barHeight.set(bar.offsetHeight);
      // The bar wraps to more rows on a narrow screen or when its labels change language.
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => this.barHeight.set(bar.offsetHeight));
      observer.observe(bar);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  /** Copies the note body as Markdown, the same text the Markdown export writes. */
  async copyNote(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.body());
      this.copyState.set('copied');
    } catch {
      // Clipboard API unavailable (insecure context or denied permission).
      this.copyState.set('failed');
    }
    if (this.copyResetTimer) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = setTimeout(() => this.copyState.set('idle'), 2000);
  }

  async ngOnInit(): Promise<void> {
    const n = this.note();
    const tags = n.tags.join(', ');
    this.title.set(n.title);
    this.tagsText.set(tags);
    this.resetScopeDraft();
    try {
      const body = await this.notes.loadBody(n.id);
      this.body.set(body);
      this.saved.set({ title: n.title, tags, body });
      // Nothing to read yet: a new note opens straight in the editor.
      if (!body.trim()) this.editing.set(true);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.loading.set(false);
    }
    // Arrived from "Add to summary note" in a mock exam: open the copilot on that question.
    const concept = this.integration.take(n.id);
    if (concept) {
      this.concept.set(concept);
      this.copilotOpen.set(true);
    }
    requestAnimationFrame(() => this.trackActiveHeading());
  }

  ngOnDestroy(): void {
    // Navigating away mid-edit keeps the work instead of dropping it.
    if (this.dirty()) void this.persist();
  }

  /** Browser close or reload with unsaved edits: let the browser ask first. */
  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.dirty()) event.preventDefault();
  }

  startEdit(): void {
    this.confirmLeave.set(false);
    this.uploadedFile.set(null);
    this.saveState.set('idle');
    this.editing.set(true);
    requestAnimationFrame(() => this.area()?.nativeElement.focus());
  }

  async saveEdit(): Promise<void> {
    if (await this.persist()) this.editing.set(false);
  }

  cancelEdit(): void {
    const s = this.saved();
    this.title.set(s.title);
    this.tagsText.set(s.tags);
    this.restoreSavedScope();
    this.body.set(s.body);
    this.error.set(null);
    this.saveState.set('idle');
    this.editing.set(false);
  }

  /** Upload of a .md file: it becomes the note body as a new saved version
   * (the previous one stays restorable in History). Unsaved edits are only
   * dropped after the student confirms. */
  async onMarkdownFile(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    if (!file) return;
    this.error.set(null);
    // Same cap the data API enforces on a note body (1 MB), checked here to fail fast.
    if (file.size > NOTE_UPLOAD_MAX_BYTES) {
      this.error.set(this.i18n.t('notes.uploadTooLarge'));
      return;
    }
    if (!/\.(md|markdown|txt)$/i.test(file.name)) {
      this.error.set(this.i18n.t('notes.uploadWrongType'));
      return;
    }
    const raw = (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    // A file exported from here links its images as img/<file>; point them
    // back at the images this note already stores, so they keep showing.
    const body = restoreStoredImagePaths(raw, storedImageRefs(this.body()));
    // img/ links left over point at images this note does not have: ask for
    // each one before saving (attach it, or leave a placeholder in its place).
    const missing = missingLocalImages(body);
    if (missing.length > 0) {
      this.missingImages.set({ fileName: file.name, body, items: missing.map((m) => ({ ...m, attached: null })) });
      return;
    }
    await this.proceedUpload(body, file.name);
  }

  /** Images an uploaded .md refers to (img/...) that the note does not store. */
  readonly missingImages = signal<{ fileName: string; body: string; items: (MissingImage & { attached: File | null })[] } | null>(null);
  readonly missingBusy = signal(false);

  attachMissing(index: number, event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    const current = this.missingImages();
    if (!current || !file) return;
    this.missingImages.set({ ...current, items: current.items.map((it, i) => (i === index ? { ...it, attached: file } : it)) });
  }

  /** Uploads the images the student attached and replaces every other missing
   * one with a visible placeholder (file name and its description), so the
   * saved note never holds a link that cannot load. */
  async continueWithMissing(): Promise<void> {
    const current = this.missingImages();
    if (!current) return;
    this.missingBusy.set(true);
    this.error.set(null);
    try {
      const uploaded = new Map<string, string>();
      for (const item of current.items) {
        if (item.attached) uploaded.set(item.link, await this.notes.uploadImage(this.note().id, item.attached));
      }
      const body = resolveMissingImages(current.body, uploaded, (img) =>
        '\n\n> ' + this.i18n.t('notes.missingImagePlaceholder', { file: img.file }) +
        (img.alt ? '\n> ' + this.i18n.t('notes.missingImageDescription', { alt: img.alt }) : '') + '\n\n',
      );
      this.missingImages.set(null);
      await this.proceedUpload(body, current.fileName);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.missingBusy.set(false);
    }
  }

  private async proceedUpload(body: string, fileName: string): Promise<void> {
    if (this.dirty()) {
      this.pendingUpload.set({ fileName, body });
      return;
    }
    await this.saveUpload(body, fileName);
  }

  async saveUpload(body: string, fileName: string): Promise<void> {
    this.pendingUpload.set(null);
    this.uploadedFile.set(null);
    this.pendingChange.set(null);
    this.lastApproved.set(null);
    const s = this.saved();
    // A note still without a title takes the file name.
    if (!s.title.trim()) this.title.set(fileName.replace(/\.(md|markdown|txt)$/i, '').trim());
    else this.title.set(s.title);
    this.tagsText.set(s.tags);
    this.restoreSavedScope();
    this.body.set(body);
    // Saved: back to reading, with a confirmation (persist resolves only after the
    // API stored the body). Failed: keep it as a draft in the editor so Save can retry;
    // the error line says why.
    const ok = await this.persist();
    this.editing.set(!ok);
    if (ok) this.uploadedFile.set(fileName);
  }

  onBody(value: string): void {
    this.body.set(value);
  }

  /** Copilot "undo": while reading, the restored text is saved right away. */
  applyBody(value: string): void {
    this.body.set(value);
    if (!this.editing()) void this.persist();
  }

  onKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (this.dirty()) void this.persist();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      this.wrap('**', '**');
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'i') {
      event.preventDefault();
      this.wrap('*', '*');
    }
  }

  /** Wraps the current selection (or inserts the markers at the cursor). */
  wrap(before: string, after: string): void {
    this.edit((text, start, end) => {
      const selected = text.slice(start, end);
      return { text: text.slice(0, start) + before + selected + after + text.slice(end), cursor: start + before.length + selected.length };
    });
  }

  /** Prefixes every line touched by the selection (headings, lists, quotes). */
  linePrefix(prefix: string): void {
    this.edit((text, start, end) => {
      const lineStart = text.lastIndexOf('\n', start - 1) + 1;
      const block = text.slice(lineStart, end);
      const prefixed = block
        .split('\n')
        .map((line) => prefix + line.replace(/^(#{1,6}\s|[-*]\s\[[ xX]\]\s|[-*]\s|\d+\.\s|>\s)/, ''))
        .join('\n');
      return { text: text.slice(0, lineStart) + prefixed + text.slice(end), cursor: lineStart + prefixed.length };
    });
  }

  insertAtCursor(markdown: string): void {
    this.edit((text, start, end) => {
      const insert = `\n\n${markdown.trim()}\n\n`;
      return { text: text.slice(0, start) + insert + text.slice(end), cursor: start + insert.length };
    });
  }

  append(markdown: string): void {
    this.applyBody(`${this.body().trimEnd()}\n\n${markdown.trim()}\n`);
  }

  /** The copilot's targeted edit, shown as a diff of the whole note until approved or discarded. */
  proposeChange(change: { before: string; after: string }): void {
    this.lastApproved.set(null);
    // A follow-up ("shorter", "in Portuguese") revises the pending proposal, since the copilot
    // was given the note with it applied; the diff stays against the saved note.
    const pending = this.pendingChange();
    this.pendingChange.set(pending && change.before === pending.after ? { before: pending.before, after: change.after } : change);
    this.scrollToFirstChange();
  }

  setReviewView(view: 'preview' | 'markdown'): void {
    this.reviewView.set(view);
    this.scrollToFirstChange();
  }

  private scrollToFirstChange(): void {
    requestAnimationFrame(() =>
      this.diffBox()?.nativeElement.querySelector('[data-first-change]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
    );
  }

  approveChange(): void {
    const change = this.pendingChange();
    if (!change) return;
    // Built against the text the copilot saw; if the note changed since, the diff is stale.
    if (change.before !== this.body()) {
      this.pendingChange.set(null);
      this.error.set(this.i18n.t('notes.changeStale'));
      return;
    }
    this.pendingChange.set(null);
    this.lastApproved.set(change.before);
    this.applyBody(change.after);
  }

  /** Opens the proposed text in the Markdown editor, beside the preview, at the
   * first change. Nothing is saved until Save; Cancel goes back to the saved note. */
  editChange(): void {
    const change = this.pendingChange();
    if (!change) return;
    this.pendingChange.set(null);
    if (change.before !== this.body()) {
      this.error.set(this.i18n.t('notes.changeStale'));
      return;
    }
    this.lastApproved.set(null);
    this.body.set(change.after);
    this.layout.set('split');
    this.startEdit();
    let at = 0;
    while (at < change.before.length && change.before[at] === change.after[at]) at++;
    requestAnimationFrame(() => this.revealOffset(at));
  }

  /** Puts the caret at `offset` and scrolls the Markdown and the preview there. */
  private revealOffset(offset: number): void {
    const area = this.area()?.nativeElement;
    if (!area) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(offset, offset);
    area.closest('.panes')?.scrollIntoView({ block: 'start' });
    // A textarea does not scroll to its caret on its own: measure the text before
    // the caret in an invisible copy with the same width and font.
    const style = getComputedStyle(area);
    const mirror = document.createElement('div');
    for (const prop of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'boxSizing'] as const) {
      mirror.style[prop] = style[prop];
    }
    Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', width: `${area.clientWidth}px` });
    mirror.textContent = area.value.slice(0, offset);
    document.body.appendChild(mirror);
    const y = mirror.offsetHeight;
    mirror.remove();
    area.scrollTop = Math.max(0, y - area.clientHeight / 3);
    const preview = this.splitPreview()?.nativeElement;
    if (preview) preview.scrollTop = Math.max(0, (y / area.scrollHeight) * preview.scrollHeight - preview.clientHeight / 3);
  }

  discardChange(): void {
    this.pendingChange.set(null);
  }

  /** Puts back the text from before the last approved change (saved as a new version while reading). */
  undoApproved(): void {
    const previous = this.lastApproved();
    if (previous === null) return;
    this.lastApproved.set(null);
    this.applyBody(previous);
  }

  replaceAll(markdown: string): void {
    this.applyBody(markdown.trim() + '\n');
  }

  /** History "Restore": saved as a new version, so the replaced text stays restorable too. */
  async restoreVersion(markdown: string): Promise<void> {
    this.historyOpen.set(false);
    this.editing.set(false);
    const s = this.saved();
    this.title.set(s.title);
    this.tagsText.set(s.tags);
    this.restoreSavedScope();
    this.body.set(markdown);
    await this.persist();
  }

  scrollToHeading(index: number): void {
    const target = this.headingElements()[index];
    if (!target) return;
    // Land the heading below the sticky topbar, not under it.
    const y = target.getBoundingClientRect().top + window.scrollY - this.stickyLine() - 12;
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    this.activeHeading.set(index);
  }

  async onImage(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const files = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    await this.insertImages(files);
  }

  /** A screenshot pasted into the text goes in at the cursor, like a typed image link. */
  onPaste(event: ClipboardEvent): void {
    const files = imageFiles(event.clipboardData?.files);
    if (files.length === 0) return;
    event.preventDefault();
    void this.insertImages(files);
  }

  onDragOver(event: DragEvent): void {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }

  /** Images dropped on the text go in at the cursor (a textarea does not
   * expose the text position under the pointer). */
  onDrop(event: DragEvent): void {
    const files = imageFiles(event.dataTransfer?.files);
    if (files.length === 0) return;
    event.preventDefault();
    void this.insertImages(files);
  }

  /** Uploads each image and inserts `![name](ref)` at the cursor, in order. */
  private async insertImages(files: File[]): Promise<void> {
    if (files.length === 0) return;
    this.uploading.set(true);
    this.error.set(null);
    try {
      for (const file of files) {
        const ref = await this.notes.uploadImage(this.note().id, file);
        const alt = file.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '') || this.i18n.t('notes.imageAlt');
        this.insertAtCursor(`![${alt}](${ref})`);
      }
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.uploading.set(false);
    }
  }

  leave(): void {
    if (this.dirty()) {
      this.confirmLeave.set(true);
      return;
    }
    this.back.emit();
  }

  async saveAndLeave(): Promise<void> {
    if (await this.persist()) this.back.emit();
  }

  discardAndLeave(): void {
    this.cancelEdit();
    this.back.emit();
  }

  async remove(): Promise<void> {
    const ok = await this.notes.remove(this.note().id);
    if (ok) {
      this.saved.set({ title: this.title(), tags: this.tagsText(), body: this.body() });
      this.editing.set(false);
      this.deleted.emit();
    } else this.error.set(this.i18n.t('notes.deleteFailed'));
  }

  /** Copilot edits go into the draft while editing; while reading they are saved at once. */
  private edit(fn: (text: string, start: number, end: number) => { text: string; cursor: number }): void {
    const el = this.area()?.nativeElement;
    const text = this.body();
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const result = fn(text, start, end);
    this.applyBody(result.text);
    if (el) {
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(result.cursor, result.cursor);
      });
    }
  }

  /** The editor starts from the stored scope (links to deleted certifications
   * dropped). An unassociated note starts from the certification it is open
   * in, or from nothing on the All notes page; either way it is only written
   * on Save. Inside a certification the scope always keeps covering it. */
  private restoreSavedScope(): void {
    this.scopeDraft.set(JSON.parse(this.savedScope()) as NoteScope);
  }

  private resetScopeDraft(): void {
    const stored = normalizeScope(this.note().scope);
    const existing = this.notes.packIds();
    const ctx = this.contextPack();
    let draft: NoteScope = stored ? { ...stored, packIds: stored.packIds.filter((id) => existing.has(id)) } : emptyScope();
    if (!hasAssociation(draft)) draft = ctx ? scopeForPack(ctx.id) : emptyScope();
    // Shown without what a higher level already covers (an older note may store AWS and an AWS exam).
    draft = simplifyScope(keepCovering(draft, ctx), this.packs.packs());
    this.scopeDraft.set(draft);
    this.savedScope.set(scopeKey(draft));
  }

  /** Writes title, tags, scope and body. Only a changed body makes a new version. */
  private async persist(): Promise<boolean> {
    const id = this.note().id;
    const before = this.saved();
    const next = { title: this.title(), tags: this.tagsText(), body: this.body() };
    // Saved without redundant entries, so the stored scope matches what the editor showed.
    const scope = simplifyScope(this.scopeDraft(), this.packs.packs());
    const stored = normalizeScope(this.note().scope);
    const scopeChanged = scopeKey(scope) !== this.savedScope() || !stored || scopeKey(scope) !== scopeKey(stored);
    // Every note keeps at least one association. An unassociated note may
    // still be saved without one (it stays flagged); one that has an
    // association cannot lose all of them.
    if (!hasAssociation(scope) && !this.resolved().missing) {
      this.saveState.set('error');
      this.error.set(this.i18n.t('notes.scopeRequired'));
      return false;
    }
    this.saveState.set('saving');
    this.error.set(null);
    try {
      if (next.title !== before.title) this.notes.updateMeta(id, { title: next.title });
      if (next.tags !== before.tags) this.notes.updateMeta(id, { tags: next.tags.split(',') });
      if ((scopeChanged || this.resolved().missing) && hasAssociation(scope)) {
        this.notes.updateMeta(id, { scope });
        this.savedScope.set(scopeKey(scope));
      }
      if (next.body !== before.body) await this.notes.saveBody(id, next.body);
      this.saved.set(next);
      this.saveState.set('saved');
      return true;
    } catch (err) {
      this.saveState.set('error');
      this.error.set(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  private headingElements(): HTMLElement[] {
    const root = this.reader()?.nativeElement;
    return root ? Array.from(root.querySelectorAll<HTMLElement>('[data-level]')) : [];
  }

  /** The last heading whose top has passed the sticky header is the current section. */
  private trackActiveHeading(): void {
    if (this.editing() || !this.outlineOpen()) return;
    const headings = this.headingElements();
    if (headings.length === 0) return;
    const line = this.stickyLine() + 24;
    let active: number | null = null;
    headings.forEach((h, i) => {
      if (h.getBoundingClientRect().top <= line) active = i;
    });
    this.activeHeading.set(active ?? 0);
  }

  /** Viewport y of the stuck topbar's bottom edge: content above it is hidden. */
  private stickyLine(): number {
    const bar = this.topbar().nativeElement;
    return (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight;
  }

  private updateBarStuck(): void {
    const bar = this.topbar().nativeElement;
    const top = parseFloat(getComputedStyle(bar).top) || 0;
    this.barStuck.set(bar.getBoundingClientRect().top <= top + 1);
  }
}
