import { Question } from '../models/question.model';

/**
 * Keyword filter shared by the question bank search and the mock-exam setup,
 * so both screens find exactly the same questions for the same input.
 *
 * Keywords are separated by commas (or semicolons / new lines). Matching is
 * case and accent insensitive.
 * - `match: 'all'` keeps a question only when every keyword is found; `'any'`
 *   keeps it when at least one is.
 * - `words: 'phrase'` looks for a multi-word keyword ("vpc endpoint") as one
 *   contiguous phrase; `'separate'` splits it into its words (vpc, endpoint),
 *   each searched on its own anywhere in the text.
 */
export type KeywordMatch = 'all' | 'any';
export type KeywordWords = 'phrase' | 'separate';

export interface KeywordOptions {
  match: KeywordMatch;
  words: KeywordWords;
}

export interface KeywordFilter extends KeywordOptions {
  query: string;
}

export const DEFAULT_KEYWORD_OPTIONS: KeywordOptions = { match: 'all', words: 'separate' };

const IMAGE_REF_RE = /!\[[^\]]*\]\([^)]*\)/g;

/** Lowercase, no accents, no Markdown emphasis marks, single spaces. The same
 * function runs on the text and on the keywords, so "**VPC**  Endpoint"
 * matches the phrase "vpc endpoint". */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The normalized terms a filter looks for; empty when there is nothing to search. */
export function keywordTerms(filter: Pick<KeywordFilter, 'query' | 'words'>): string[] {
  const keywords = filter.query
    .split(/[,;\n]/)
    .map(normalizeText)
    .filter((k) => k.length > 0);
  const terms = filter.words === 'separate' ? keywords.flatMap((k) => k.split(' ')) : keywords;
  return [...new Set(terms)];
}

export function hasKeywords(filter: Pick<KeywordFilter, 'query'>): boolean {
  return filter.query.split(/[,;\n]/).some((k) => normalizeText(k).length > 0);
}

// Questions are immutable values (every edit replaces the object), so the
// normalized text can be cached per object without ever going stale.
const searchTextCache = new WeakMap<Question, string>();

/** Everything a search looks at: title, domain, stem, alternatives with their
 * comments, the general comment and the metadata. Image references are left
 * out, so an image file name never counts as a match. */
export function questionSearchText(question: Question): string {
  const cached = searchTextCache.get(question);
  if (cached !== undefined) return cached;
  const parts = [
    question.title,
    question.domain,
    question.stem,
    ...question.alternatives.flatMap((a) => [a.text, a.comment]),
    question.generalComment ?? '',
    ...(question.metadata?.topics ?? []),
    ...(question.metadata?.relatedServices ?? []),
  ];
  const text = normalizeText(parts.join(' \n ').replace(IMAGE_REF_RE, ' '));
  searchTextCache.set(question, text);
  return text;
}

/** How many terms the question contains; 0 when it does not pass the filter. */
export function keywordScore(question: Question, terms: readonly string[], match: KeywordMatch): number {
  if (terms.length === 0) return 0;
  const text = questionSearchText(question);
  const found = terms.filter((t) => text.includes(t)).length;
  if (match === 'all') return found === terms.length ? found : 0;
  return found;
}

/** Keeps the questions that pass the filter, in their original order. A filter
 * with no keywords keeps everything. */
export function filterByKeywords<T extends Question>(questions: readonly T[], filter: KeywordFilter): T[] {
  const terms = keywordTerms(filter);
  if (terms.length === 0) return [...questions];
  return questions.filter((q) => keywordScore(q, terms, filter.match) > 0);
}

export interface SearchResult {
  question: Question;
  /** Number of terms found: more terms found ranks higher. */
  score: number;
}

/** The question bank search: questions that pass the filter, the ones with
 * more terms found first, newest first within the same score. */
export function searchQuestions(questions: readonly Question[], filter: KeywordFilter): SearchResult[] {
  const terms = keywordTerms(filter);
  if (terms.length === 0) return [];
  const results: SearchResult[] = [];
  for (const question of questions) {
    const score = keywordScore(question, terms, filter.match);
    if (score > 0) results.push({ question, score });
  }
  results.sort((a, b) => b.score - a.score || b.question.createdAt - a.question.createdAt);
  return results;
}
