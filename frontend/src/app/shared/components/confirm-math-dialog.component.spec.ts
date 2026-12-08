import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmMathDialogComponent, makeSumChallenge } from './confirm-math-dialog.component';

function setup() {
  const close = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: { title: 't', message: 'm', confirmLabel: 'Discard' } },
      { provide: MatDialogRef, useValue: { close } },
    ],
  });
  const fixture = TestBed.createComponent(ConfirmMathDialogComponent);
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  const input = el.querySelector('input') as HTMLInputElement;
  const confirmBtn = el.querySelector('.ui-btn-danger') as HTMLButtonElement;
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const { a, b } = fixture.componentInstance.challenge;
  return { close, confirmBtn, input, type, sum: a + b, fixture };
}

describe('makeSumChallenge', () => {
  it('stays within 0..20 at both ends of the random range', () => {
    expect(makeSumChallenge(() => 0)).toEqual({ a: 0, b: 0 });
    expect(makeSumChallenge(() => 0.999999)).toEqual({ a: 20, b: 20 });
  });
});

describe('ConfirmMathDialogComponent', () => {
  it('keeps the destructive button disabled until the sum is typed', () => {
    const { confirmBtn, type, sum } = setup();
    expect(confirmBtn.disabled).toBe(true);
    type(String(sum + 1));
    expect(confirmBtn.disabled).toBe(true);
    type(` ${sum} `);
    expect(confirmBtn.disabled).toBe(false);
  });

  it('closes with "confirm" only on a correct answer', () => {
    const { close, confirmBtn, type, sum } = setup();
    confirmBtn.click();
    expect(close).not.toHaveBeenCalled();
    type(String(sum));
    confirmBtn.click();
    expect(close).toHaveBeenCalledWith('confirm');
  });

  it('does not treat an empty field as 0', () => {
    const { confirmBtn, type } = setup();
    type('');
    expect(confirmBtn.disabled).toBe(true);
  });
});
