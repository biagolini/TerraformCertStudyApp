/** What clicking an alternative does to the current selection of a mock-exam
 * question, under the student's settings (see AppSettings
 * quizLockSingleSelect / quizLimitMultiSelect).
 *
 * - Clicking a selected alternative always unselects it.
 * - Single-answer question: by default a new pick replaces the old one; with
 *   `lockSingle`, a second pick is refused until the first is unselected.
 * - Multi-answer question: by default (`limitMulti`) no more than `required`
 *   picks are allowed; without it the student may pick any number. Picking
 *   fewer is always allowed, and scoring is unchanged either way.
 *
 * `blocked` is set when the click was refused, so the screen can say why. */
export interface SelectionRules {
  lockSingle: boolean;
  limitMulti: boolean;
}

export interface SelectionResult {
  selected: string[];
  blocked: 'single' | 'limit' | null;
}

export function nextSelection(
  selected: readonly string[],
  letter: string,
  required: number,
  rules: SelectionRules,
): SelectionResult {
  if (selected.includes(letter)) return { selected: selected.filter((l) => l !== letter), blocked: null };
  if (required <= 1) {
    if (selected.length === 0) return { selected: [letter], blocked: null };
    return rules.lockSingle ? { selected: [...selected], blocked: 'single' } : { selected: [letter], blocked: null };
  }
  if (rules.limitMulti && selected.length >= required) return { selected: [...selected], blocked: 'limit' };
  return { selected: [...selected, letter], blocked: null };
}
