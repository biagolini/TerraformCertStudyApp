import { Question } from '../models/question.model';
import { CORRECTION_FIELDS_GUIDE, CORRECTION_IMAGE_RULE, CORRECTION_INSTRUCTION, CORRECTION_PREAMBLE, buildCorrectionText, diffQuestions, stripCodeFence, validateCorrection } from './question-correction.util';

function question(): Question {
  return {
    id: 'q1', packId: 'p', bankId: 'b', title: 'Title', domain: 'D1', stem: 'Which one?',
    alternatives: [
      { letter: 'A', text: 'one', isCorrect: false, comment: 'no' },
      { letter: 'B', text: 'two', isCorrect: true, comment: 'yes' },
    ],
    metadata: { topics: ['x'], relatedServices: [] }, createdAt: 1, updatedAt: 2,
  };
}

function edited(change: (q: Question) => void): string {
  const q = structuredClone(question());
  change(q);
  return JSON.stringify(q);
}

describe('question correction', () => {
  describe('buildCorrectionText', () => {
    it('starts with the preamble, then the description, then the full JSON', () => {
      const text = buildCorrectionText(question(), '  the stem is wrong ');
      expect(text.startsWith(CORRECTION_PREAMBLE + '\n\nIdentified problems: the stem is wrong\n\nQuestion:\n\n{')).toBe(true);
      const json = text.slice(text.indexOf('Question:\n\n') + 'Question:\n\n'.length);
      expect(JSON.parse(json)).toEqual(question());
      expect(json).toContain('\n  "id": "q1"');
    });

    it('explains the fields and the image rule before the question data', () => {
      const text = buildCorrectionText(question(), '');
      expect(text.startsWith(CORRECTION_INSTRUCTION)).toBe(true);
      expect(text.indexOf(CORRECTION_IMAGE_RULE)).toBeGreaterThan(-1);
      expect(text.indexOf(CORRECTION_FIELDS_GUIDE)).toBeGreaterThan(text.indexOf(CORRECTION_IMAGE_RULE));
      expect(text.indexOf('"id": "q1"')).toBeGreaterThan(text.indexOf(CORRECTION_FIELDS_GUIDE));
      expect(CORRECTION_IMAGE_RULE).toContain('end of the generalComment field');
    });

    it('omits the description line when it is blank', () => {
      const text = buildCorrectionText(question(), '   ');
      expect(text).not.toContain('Identified problems');
      expect(text.startsWith(CORRECTION_PREAMBLE + '\n\nQuestion:\n\n{')).toBe(true);
    });
  });

  describe('stripCodeFence', () => {
    it('removes fences with or without a language tag and leaves bare JSON alone', () => {
      expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
      expect(stripCodeFence('```\n{"a":1}\n```')).toBe('{"a":1}');
      expect(stripCodeFence('  {"a":1}  ')).toBe('{"a":1}');
    });
  });

  describe('validateCorrection', () => {
    it('accepts a fenced, minimally changed question and lists only the differences', () => {
      const result = validateCorrection(question(), '```json\n' + edited((q) => (q.stem = 'Which one is right?')) + '\n```');
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.changes).toEqual([{ path: 'stem', oldValue: 'Which one?', newValue: 'Which one is right?' }]);
    });

    it('labels alternative changes by letter and ignores audit fields', () => {
      const result = validateCorrection(question(), edited((q) => { q.alternatives[1].text = 'three'; q.updatedAt = 99; }));
      expect(result.ok && result.changes.map((c) => c.path)).toEqual(['alternatives[B].text']);
    });

    it('blocks a different id', () => {
      const result = validateCorrection(question(), edited((q) => (q.id = 'other')));
      expect(result).toEqual({ ok: false, error: { code: 'id', field: 'id' } });
    });

    it('blocks invalid JSON and empty input', () => {
      expect(validateCorrection(question(), '{ nope')).toMatchObject({ ok: false, error: { code: 'parse' } });
      expect(validateCorrection(question(), '``` ```')).toMatchObject({ ok: false, error: { code: 'empty' } });
      expect(validateCorrection(question(), '[1]')).toMatchObject({ ok: false, error: { code: 'notObject' } });
    });

    it('blocks a missing key, a changed type and an unknown key', () => {
      const missing = JSON.parse(edited(() => undefined));
      delete missing.stem;
      expect(validateCorrection(question(), JSON.stringify(missing))).toEqual({ ok: false, error: { code: 'missing', field: 'stem' } });
      const wrongType = JSON.parse(edited(() => undefined));
      wrongType.stem = 7;
      expect(validateCorrection(question(), JSON.stringify(wrongType))).toEqual({ ok: false, error: { code: 'type', field: 'stem' } });
      const extra = JSON.parse(edited(() => undefined));
      extra.surprise = true;
      expect(validateCorrection(question(), JSON.stringify(extra))).toEqual({ ok: false, error: { code: 'unknown', field: 'surprise' } });
    });

    it('blocks moving the question to another bank and breaking the alternatives', () => {
      expect(validateCorrection(question(), edited((q) => (q.bankId = 'z')))).toEqual({ ok: false, error: { code: 'locked', field: 'bankId' } });
      expect(validateCorrection(question(), edited((q) => (q.alternatives[1].isCorrect = false)))).toMatchObject({ ok: false, error: { code: 'alternatives' } });
      expect(validateCorrection(question(), edited((q) => (q.alternatives[1].letter = 'A')))).toMatchObject({ ok: false, error: { code: 'alternatives' } });
    });
  });

  it('diffQuestions reports an added alternative', () => {
    const after = structuredClone(question());
    after.alternatives.push({ letter: 'C', text: 'new', isCorrect: false, comment: '' });
    expect(diffQuestions(question(), after).map((c) => c.path)).toEqual(['alternatives[C]']);
  });
});
