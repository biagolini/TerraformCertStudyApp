import { describe, expect, it } from 'vitest';
import { nextSelection } from './answer-selection.util';

const defaults = { lockSingle: false, limitMulti: true };

describe('nextSelection', () => {
  it('single answer: replaces the pick by default', () => {
    expect(nextSelection(['A'], 'B', 1, defaults)).toEqual({ selected: ['B'], blocked: null });
  });

  it('single answer: refuses a second pick when locked, until the first is unselected', () => {
    const rules = { ...defaults, lockSingle: true };
    expect(nextSelection(['A'], 'B', 1, rules)).toEqual({ selected: ['A'], blocked: 'single' });
    expect(nextSelection(['A'], 'A', 1, rules)).toEqual({ selected: [], blocked: null });
    expect(nextSelection([], 'B', 1, rules)).toEqual({ selected: ['B'], blocked: null });
  });

  it('multi answer: stops at the required count by default, fewer is fine', () => {
    expect(nextSelection(['A'], 'B', 2, defaults)).toEqual({ selected: ['A', 'B'], blocked: null });
    expect(nextSelection(['A', 'B'], 'C', 2, defaults)).toEqual({ selected: ['A', 'B'], blocked: 'limit' });
    expect(nextSelection(['A', 'B'], 'B', 2, defaults)).toEqual({ selected: ['A'], blocked: null });
  });

  it('multi answer: allows any number when the limit is off', () => {
    expect(nextSelection(['A', 'B'], 'C', 2, { ...defaults, limitMulti: false })).toEqual({ selected: ['A', 'B', 'C'], blocked: null });
  });
});
