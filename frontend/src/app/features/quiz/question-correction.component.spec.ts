import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Question } from '../../core/models/question.model';
import { QuestionsService } from '../../core/services/questions.service';
import { QuizService } from '../../core/services/quiz.service';
import { CORRECTION_INSTRUCTION, CORRECTION_PREAMBLE } from '../../core/utils/question-correction.util';
import { QuestionCorrectionComponent } from './question-correction.component';

const stored: Question = {
  id: 'q1', packId: 'p', bankId: 'b', title: 'T', domain: 'D1', stem: 'Old stem',
  alternatives: [
    { letter: 'A', text: 'one', isCorrect: false, comment: '' },
    { letter: 'B', text: 'two', isCorrect: true, comment: '' },
  ],
  metadata: { topics: [], relatedServices: [] }, createdAt: 1, updatedAt: 1,
};

describe('QuestionCorrectionComponent', () => {
  const applyToQuiz = vi.fn();
  const applyToStore = vi.fn();

  beforeEach(() => {
    applyToQuiz.mockReset();
    applyToStore.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: QuestionsService, useValue: { getById: (id: string) => (id === 'q1' ? stored : undefined), applyCorrection: applyToStore } },
        { provide: QuizService, useValue: { applyCorrection: applyToQuiz } },
      ],
    });
  });

  // Only the clipboard is replaced: swapping the whole navigator breaks Angular forms, which reads its userAgent.
  const stubClipboard = (writeText: () => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  afterEach(() => Reflect.deleteProperty(navigator, 'clipboard'));

  function mount() {
    const fixture = TestBed.createComponent(QuestionCorrectionComponent);
    fixture.componentRef.setInput('question', stored);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const click = (text: string) => {
      const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
      button!.click();
      fixture.detectChanges();
    };
    const type = (selector: string, value: string) => {
      const field = root.querySelector<HTMLTextAreaElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };
    return { fixture, root, click, type };
  }

  it('opens and closes the panel with the same button', () => {
    const { root, click } = mount();
    expect(root.querySelector('.panel')).toBeNull();
    click('Suggest correction');
    expect(root.querySelector('.panel')).not.toBeNull();
    click('Suggest correction');
    expect(root.querySelector('.panel')).toBeNull();
  });

  it('copies the instruction, then the description, then the stored JSON, and shows "Copied"', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const { fixture, root, click, type } = mount();
    click('Suggest correction');
    type('textarea', 'Alternative B is wrong');
    click('Copy for AI');
    await fixture.whenStable();
    fixture.detectChanges();
    const copied: string = writeText.mock.calls[0][0];
    expect(copied.startsWith(`${CORRECTION_PREAMBLE}\n\nIdentified problems: Alternative B is wrong\n\nQuestion:\n\n{`)).toBe(true);
    expect(JSON.parse(copied.slice(copied.indexOf('{')))).toEqual(stored);
    expect(root.textContent).toContain('Copied');
  });

  it('falls back to a selectable text field when the Clipboard API fails', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')));
    const { fixture, root, click } = mount();
    click('Suggest correction');
    click('Copy for AI');
    await fixture.whenStable();
    fixture.detectChanges();
    const fallback = root.querySelector<HTMLTextAreaElement>('textarea[readonly]');
    expect(fallback?.value.startsWith(CORRECTION_INSTRUCTION)).toBe(true);
    expect(root.textContent).toContain('Could not copy automatically');
  });

  it('blocks a pasted JSON with another id and writes nothing', () => {
    const { root, click, type } = mount();
    click('Suggest correction');
    type('textarea.mono:not([readonly])', '```json\n' + JSON.stringify({ ...stored, id: 'other' }) + '\n```');
    click('Validate');
    expect(root.querySelector('.error')?.textContent).toContain('different from this question');
    expect(root.textContent).not.toContain('Confirm and save');
    expect(applyToStore).not.toHaveBeenCalled();
  });

  it('shows the differences, needs a scoring choice, and saves only on confirm', async () => {
    applyToStore.mockResolvedValue({ ok: true, question: { ...stored, stem: 'New stem' } });
    const { fixture, root, click, type } = mount();
    click('Suggest correction');
    type('textarea.mono:not([readonly])', JSON.stringify({ ...stored, stem: 'New stem' }));
    click('Validate');
    expect(root.querySelector('.diff-row')?.textContent).toContain('Old stem');
    expect(root.querySelector('.diff-row')?.textContent).toContain('New stem');
    const confirm = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('Confirm and save'))!;
    expect(confirm.disabled).toBe(true);
    expect(applyToStore).not.toHaveBeenCalled();

    const radios = root.querySelectorAll<HTMLInputElement>('input[type=radio]');
    expect(radios).toHaveLength(3);
    radios[2].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await fixture.whenStable();
    expect(applyToStore).toHaveBeenCalledWith('q1', expect.objectContaining({ id: 'q1', stem: 'New stem' }));
    expect(applyToQuiz).toHaveBeenCalledWith(expect.objectContaining({ stem: 'New stem' }), 'unanswered');
  });

  it('keeps the pasted JSON when saving fails', async () => {
    applyToStore.mockResolvedValue({ ok: false, error: 'network' });
    const { fixture, root, click, type } = mount();
    click('Suggest correction');
    // ngModel writes its initial value in a microtask; a real user types after it.
    await fixture.whenStable();
    const pasted = JSON.stringify({ ...stored, stem: 'New stem' });
    type('textarea.mono:not([readonly])', pasted);
    click('Validate');
    root.querySelectorAll<HTMLInputElement>('input[type=radio]')[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('Confirm and save'))!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('.error')?.textContent).toContain('Could not reach the server');
    expect(root.querySelector<HTMLTextAreaElement>('textarea.mono:not([readonly])')?.value).toBe(pasted);
    expect(applyToQuiz).not.toHaveBeenCalled();
  });
});
