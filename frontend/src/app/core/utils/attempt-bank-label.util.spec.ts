import { describe, expect, it } from 'vitest';
import { attemptBankLabel } from './attempt-bank-label.util';

const labels = { allBanks: 'All banks', untitled: 'Untitled bank', deleted: 'Deleted bank' };
const banks: Record<string, { author: string; version: string }> = {
  a: { author: 'Instructor A', version: 'Set 1' },
  b: { author: 'Instructor B', version: 'Set 2' },
  blank: { author: '', version: '' },
};
const findBank = (id: string) => banks[id];

describe('attemptBankLabel', () => {
  it('lists author and version for each selected bank', () => {
    const attempt = { bankIds: ['a', 'b'], settings: {} as never };
    expect(attemptBankLabel(attempt, findBank, labels)).toBe('Instructor A · Set 1, Instructor B · Set 2');
  });

  it('falls back to the settings snapshot for older attempts', () => {
    const attempt = { settings: { bankIds: ['b'] } as never };
    expect(attemptBankLabel(attempt, findBank, labels)).toBe('Instructor B · Set 2');
  });

  it('reads "all banks" when the attempt has no bank filter', () => {
    expect(attemptBankLabel({ settings: { bankIds: [] } as never }, findBank, labels)).toBe('All banks');
  });

  it('keeps a deleted bank identifiable', () => {
    const attempt = { bankIds: ['missing'], settings: {} as never };
    expect(attemptBankLabel(attempt, findBank, labels)).toBe('Deleted bank');
  });

  it('falls back to the untitled label when author and version are empty', () => {
    const attempt = { bankIds: ['blank'], settings: {} as never };
    expect(attemptBankLabel(attempt, findBank, labels)).toBe('Untitled bank');
  });
});
