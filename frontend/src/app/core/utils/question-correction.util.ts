import { Question } from '../models/question.model';

/** Sent to the AI as is. In English on purpose: models follow English instructions more reliably. */
export const CORRECTION_INSTRUCTION =
  'Given the problems identified in the question, edit the question to fix them, keeping the JSON structure and changing as little as possible. Make only targeted fixes to the stem or the alternatives where needed. Keep the question in its original language. Do not change the id field or the structure of the keys. Reply only with the corrected JSON, inside a single code block.';

/**
 * The AI receives only text, so it cannot see images. Without this rule it tends to either drop a
 * reference it cannot judge or leave a dangling one; parking it in generalComment keeps the image
 * reachable for the student (images are written as `![alt](key)`).
 */
export const CORRECTION_IMAGE_RULE =
  'Image references: the question may contain image references written as ![alt text](key), in the stem, in the alternatives (text, comment) or in generalComment. You cannot see the images, so judge each reference. If the image still makes sense where it is (the text that cites it did not change, or your fix does not affect it), keep the reference in the same place, exactly as it is. If you are unsure, or the passage that cites it had to change, do NOT remove the reference: copy it unchanged to the end of the generalComment field (on a new line), so the image can still be consulted later. Never drop an image or change its key.';

/** What each key of the question JSON means and its type, so the AI keeps the structure intact. */
export const CORRECTION_FIELDS_GUIDE = [
  'Expected fields in the JSON (type and meaning):',
  '- id (string): question identifier. Do not change.',
  '- packId (string): certification the question belongs to. Do not change.',
  '- bankId (string): question bank. Do not change.',
  '- title (string): short title of the question.',
  '- domain (string): exam domain or topic the question belongs to.',
  '- stem (string, Markdown): the question statement.',
  '- alternatives (array of objects): the alternatives, in the order they appear. Each object has:',
  '    - letter (string): unique capital letter, in sequence (A, B, C...).',
  '    - text (string, Markdown): the alternative text.',
  '    - isCorrect (boolean): true if the alternative is correct. More than one can be correct.',
  '    - comment (string, Markdown): explanation of why the alternative is right or wrong.',
  '- metadata (object): topics (array of strings) with the subjects covered and relatedServices (array of strings) with related services or technologies.',
  '- generalComment (string, Markdown, optional): overall explanation of the question, not tied to a single alternative.',
  '- createdAt, updatedAt (number): internal timestamps. Do not change.',
  '- starred (boolean), language (string, ISO 639-1 code), status (string), disregarded (string), answerSource (string), source (object), correctedByUser (boolean): optional control fields. Keep exactly as they are.',
  'Keep every existing key and the type of each value. Do not add new keys.',
].join('\n');

/** Everything that goes before the user's note and the question JSON. */
export const CORRECTION_PREAMBLE = [CORRECTION_INSTRUCTION, CORRECTION_IMAGE_RULE, CORRECTION_FIELDS_GUIDE].join('\n\n');

/** Keys a question may carry without every stored row having them (mirrors _CORRECTION_OPTIONAL in the data Lambda). */
const OPTIONAL_KEYS = ['starred', 'generalComment', 'language', 'correctedByUser', 'status', 'answerSource', 'source', 'disregarded'];
/** The Lambda sets these on save, so they are never part of what the user reviews. */
const AUDIT_KEYS = ['updatedAt', 'correctedByUser'];
/** Place the question in the user's data; a correction never moves or re-dates it (mirrors _CORRECTION_LOCKED). */
const LOCKED_KEYS = ['id', 'packId', 'bankId', 'createdAt'];

/** The text copied to the AI: instruction, the user's note (if any) and the question exactly as stored. */
export function buildCorrectionText(question: Question, description: string): string {
  const parts = [CORRECTION_PREAMBLE];
  const note = description.trim();
  if (note) parts.push(`Identified problems: ${note}`);
  parts.push('Question:', JSON.stringify(question, null, 2));
  return parts.join('\n\n');
}

/** Removes a surrounding Markdown code fence (``` or ```json), which AI answers usually carry. */
export function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/.exec(trimmed);
  return (fenced ? fenced[1] : trimmed).trim();
}

export interface CorrectionError {
  /** i18n key suffix under `correction.err.`. */
  code: 'empty' | 'parse' | 'notObject' | 'missing' | 'type' | 'id' | 'locked' | 'unknown' | 'alternatives';
  field?: string;
  detail?: string;
}

export interface FieldChange {
  path: string;
  oldValue: string;
  newValue: string;
}

export type CorrectionCheck =
  | { ok: true; question: Question; changes: FieldChange[] }
  | { ok: false; error: CorrectionError };

/**
 * Checks pasted AI output against the stored question. Nothing is written
 * here: the caller shows the changes and only then saves. The same rules run
 * again in the data Lambda, which is the one that is authoritative.
 */
export function validateCorrection(original: Question, pasted: string): CorrectionCheck {
  const text = stripCodeFence(pasted);
  if (!text) return fail({ code: 'empty' });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return fail({ code: 'parse', detail: e instanceof Error ? e.message : '' });
  }
  if (!isPlainObject(parsed)) return fail({ code: 'notObject' });
  const next = parsed as Record<string, unknown>;
  const old = original as unknown as Record<string, unknown>;

  if (next['id'] !== original.id) return fail({ code: 'id', field: 'id' });
  const unknown = Object.keys(next).filter((k) => !(k in old) && !OPTIONAL_KEYS.includes(k));
  if (unknown.length > 0) return fail({ code: 'unknown', field: unknown.join(', ') });

  for (const [key, oldValue] of Object.entries(old)) {
    if (OPTIONAL_KEYS.includes(key)) continue;
    if (!(key in next)) return fail({ code: 'missing', field: key });
    if (kindOf(next[key]) !== kindOf(oldValue)) return fail({ code: 'type', field: key });
  }
  for (const key of OPTIONAL_KEYS) {
    if (key in next && key in old && kindOf(next[key]) !== kindOf(old[key])) return fail({ code: 'type', field: key });
  }
  for (const key of LOCKED_KEYS) {
    if (key in old && JSON.stringify(next[key]) !== JSON.stringify(old[key])) return fail({ code: 'locked', field: key });
  }
  const alternatives = alternativesProblem(next['alternatives']);
  if (alternatives) return fail({ code: 'alternatives', detail: alternatives });

  const question = { ...original, ...next } as unknown as Question;
  return { ok: true, question, changes: diffQuestions(original, question) };
}

/** One row per leaf that differs. Alternatives are labeled by letter, and the audit fields are left out. */
export function diffQuestions(before: Question, after: Question): FieldChange[] {
  const out: FieldChange[] = [];
  walk('', before, after, out);
  return out;
}

function walk(path: string, a: unknown, b: unknown, out: FieldChange[]): void {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (!path && AUDIT_KEYS.includes(key)) continue;
      walk(path ? `${path}.${key}` : key, a[key], b[key], out);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].some(isPlainObject)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const letter = (b[i] as { letter?: string } | undefined)?.letter ?? (a[i] as { letter?: string } | undefined)?.letter;
      walk(`${path}[${letter ?? i + 1}]`, a[i], b[i], out);
    }
    return;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, oldValue: show(a), newValue: show(b) });
}

function show(value: unknown): string {
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Mirrors the alternatives rules of the data Lambda; returns a short English detail for the message. */
function alternativesProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length < 2) return 'needs at least two alternatives';
  const letters = new Set<string>();
  for (const alt of value) {
    if (!isPlainObject(alt)) return 'each alternative must be an object';
    if (typeof alt['letter'] !== 'string' || typeof alt['text'] !== 'string' || typeof alt['isCorrect'] !== 'boolean') {
      return 'each alternative needs letter, text and isCorrect';
    }
    if (alt['comment'] !== undefined && typeof alt['comment'] !== 'string') return 'comment must be text';
    letters.add(alt['letter']);
  }
  if (letters.size !== value.length) return 'letters must be unique';
  if (!value.some((alt) => (alt as { isCorrect: boolean }).isCorrect)) return 'at least one alternative must be correct';
  return null;
}

function fail(error: CorrectionError): CorrectionCheck {
  return { ok: false, error };
}
