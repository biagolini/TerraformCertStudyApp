import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Question } from '../../core/models/question.model';
import { QuestionsService } from '../../core/services/questions.service';
import { QuestionItemComponent } from './question-item.component';
import { I18nService } from '../../core/i18n/i18n.service';
import { KeywordFilterComponent } from '../../shared/components/keyword-filter.component';

@Component({
  selector: 'app-question-list',
  standalone: true,
  imports: [QuestionItemComponent, FormsModule, KeywordFilterComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="ui-card list-card">
      <header class="card-header">
        <div class="title-row">
          <h2>{{ i18n.t('questionList.title') }}</h2>
          <span class="count">{{ count() }}</span>
        </div>
        @if (count() > 0) {
          <div class="actions">
            <button type="button" class="ui-link" (click)="onSelectAll()">{{ i18n.t('questionList.selectAll') }}</button>
            <span class="dot" aria-hidden="true">·</span>
            <button type="button" class="ui-link" (click)="onDeselectAll()">{{ i18n.t('questionList.deselectAll') }}</button>
          </div>
        }
      </header>

      <app-keyword-filter
        [query]="questionsService.searchQuery()"
        (queryChange)="onSearchChange($event)"
        [label]="i18n.t('questionList.searchPlaceholder')"
        [matched]="questionsService.searchResults().length"
        [total]="questionsService.searchPool().length"
      />
      @if (questionsService.isSearching()) {
        <label class="search-toggle">
          <input
            type="checkbox"
            [ngModel]="questionsService.searchAllPacks()"
            (ngModelChange)="onToggleAllPacks($event)"
          />
          <span>{{ i18n.t('questionList.searchAllPacks') }}</span>
        </label>
      }

      @if (count() === 0 && !questionsService.isSearching()) {
        <div class="ui-empty">
          <p class="empty-title">{{ i18n.t('questionList.noQuestionsYet') }}</p>
          <p class="empty-body">{{ i18n.t('questionList.noQuestionsHint') }}</p>
        </div>
      } @else if (questionsService.isSearching() && displayQuestions().length === 0) {
        <p class="no-results">{{ i18n.t('questionList.noResults') }}</p>
      } @else {
        <ul class="list">
          @for (question of displayQuestions(); track question.id) {
            <li>
              <app-question-item
                [question]="question"
                [selected]="isSelected(question.id)"
                [active]="activeId() === question.id"
                (opened)="opened.emit(question)"
                (selectionToggled)="onToggle(question.id)"
                (domainChanged)="onDomainChanged(question.id, $event)"
                (starToggled)="onStarToggled(question.id)"
              />
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .list-card {
        display: flex;
        flex-direction: column;
        gap: var(--space-md);
        padding: var(--space-lg);
      }
      .card-header {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .title-row {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
      }
      .title-row h2 {
        font-size: var(--font-size-xl);
      }
      .count {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 28px;
        padding: 0 var(--space-sm);
        height: 22px;
        border-radius: var(--radius-pill);
        background: var(--bg-elevated);
        color: var(--text-secondary);
        font-size: var(--font-size-sm);
        font-weight: 600;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
        font-size: var(--font-size-sm);
      }
      .dot {
        color: var(--text-faint);
      }
      .empty-title {
        font-size: var(--font-size-base);
        color: var(--text-secondary);
        margin-bottom: var(--space-xs);
      }
      .empty-body {
        font-size: var(--font-size-sm);
      }
      .list {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .search-toggle {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--font-size-sm);
        color: var(--text-muted);
        cursor: pointer;
      }
      .search-toggle input {
        width: 14px;
        height: 14px;
      }
      .no-results {
        padding: var(--space-md);
        color: var(--text-muted);
        font-size: var(--font-size-sm);
        text-align: center;
      }
    `,
  ],
})
export class QuestionListComponent {
  readonly questionsService = inject(QuestionsService);
  protected readonly i18n = inject(I18nService);

  readonly questions = this.questionsService.visible;
  readonly count = this.questionsService.count;
  readonly selectedIds = this.questionsService.selectedIds;

  readonly displayQuestions = computed(() => {
    if (this.questionsService.isSearching()) {
      return this.questionsService.searchResults().map((r) => r.question);
    }
    return this.questionsService.visible();
  });

  readonly activeId = input<string | null>(null);
  readonly opened = output<Question>();

  isSelected(id: string): boolean {
    return this.selectedIds().has(id);
  }

  onToggle(id: string): void {
    this.questionsService.toggleSelected(id);
  }

  onSelectAll(): void {
    this.questionsService.selectAll();
  }

  onDeselectAll(): void {
    this.questionsService.deselectAll();
  }

  onDomainChanged(id: string, domain: string): void {
    this.questionsService.updateDomain(id, domain);
  }

  onStarToggled(id: string): void {
    this.questionsService.toggleStarred(id);
  }

  onSearchChange(value: string): void {
    this.questionsService.setSearchQuery(value);
  }

  onToggleAllPacks(all: boolean): void {
    this.questionsService.setSearchAllPacks(all);
  }
}
