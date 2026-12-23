import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { AnswerFeedback } from '../../core/models/answer-feedback.model';
import { AnswerFeedbackComponent } from './answer-feedback.component';

describe('AnswerFeedbackComponent', () => {
  function mount(inputs: { correct?: boolean; feedback?: AnswerFeedback; selected?: string[] }) {
    const fixture = TestBed.createComponent(AnswerFeedbackComponent);
    const emitted: Partial<AnswerFeedback>[] = [];
    fixture.componentInstance.changed.subscribe((p) => emitted.push(p));
    fixture.componentRef.setInput('correct', inputs.correct ?? false);
    fixture.componentRef.setInput('feedback', inputs.feedback ?? {});
    fixture.componentRef.setInput('letters', ['A', 'B', 'C']);
    fixture.componentRef.setInput('selected', inputs.selected ?? ['A']);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const buttons = () => [...root.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    const click = (text: string) => {
      [...root.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))!.click();
      fixture.detectChanges();
    };
    return { buttons, click, emitted };
  }

  it('asks for confidence, with the rest folded', () => {
    const { buttons, click, emitted } = mount({});
    expect(buttons()).toEqual(['I was sure', 'I was in doubt', 'I guessed', 'Tell what happened']);
    click('I guessed');
    expect(emitted).toEqual([{ confidence: 'guess', doubtLetters: undefined }]);
  });

  it('offers the other letters when in doubt', () => {
    const { buttons } = mount({ feedback: { confidence: 'doubt' } });
    expect(buttons().slice(3, 5)).toEqual(['B', 'C']);
  });

  it('shows only the export decision that fits the result, folded until opened', () => {
    const right = mount({ correct: true });
    expect(right.buttons().some((b) => b.startsWith('Include, even though'))).toBe(false);
    right.click('Tell what happened');
    expect(right.buttons().some((b) => b.startsWith('Include, even though'))).toBe(true);
    expect(right.buttons()).not.toContain("Don't include, even though I got it wrong");

    const wrong = mount({ correct: false, feedback: { causes: ['rushed'] } });
    expect(wrong.buttons()).toContain("Don't include, even though I got it wrong");
    expect(wrong.buttons().some((b) => b.startsWith('Include, even though'))).toBe(false);
  });
});
