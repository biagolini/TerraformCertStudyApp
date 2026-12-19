import { Question } from '../models/question.model';

/** Sent to the AI as is. The wording is part of the feature (the user asked for this exact text). */
export const CORRECTION_INSTRUCTION =
  'Diante dos problemas identificados na questão, faça as devidas modificações na pergunta, respeitando a estrutura do JSON, para que os problemas encontrados sejam corrigidos, alterando o mínimo possível a questão. Faça apenas correções pontuais no enunciado ou nas alternativas quando necessário. Não altere o campo id nem a estrutura das chaves. Devolva a resposta somente como o JSON corrigido, dentro de um único bloco de código.';

/** Keys a question may carry without every stored row having them (mirrors _CORRECTION_OPTIONAL in the data Lambda). */
const OPTIONAL_KEYS = ['starred', 'generalComment', 'language', 'correctedByUser', 'status', 'answerSource', 'source', 'disregarded'];
/** The Lambda sets these on save, so they are never part of what the user reviews. */
const AUDIT_KEYS = ['updatedAt', 'correctedByUser'];
/** Place the question in the user's data; a correction never moves or re-dates it (mirrors _CORRECTION_LOCKED). */
const LOCKED_KEYS = ['id', 'packId', 'bankId', 'createdAt'];

/** The text copied to the AI: instruction, the user's note (if any) and the question exactly as stored. */
export function buildCorrectionText(question: Question, description: string): string {
  const parts = [CORRECTION_INSTRUCTION];
  const note = description.trim();
  if (note) parts.push(`Problemas identificados: ${note}`);
  parts.push(JSON.stringify(question, null, 2));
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
