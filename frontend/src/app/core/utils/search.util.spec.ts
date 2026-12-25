import { describe, expect, it } from 'vitest';
import { Question } from '../models/question.model';
import { filterByKeywords, hasKeywords, keywordTerms, normalizeText, questionSearchText, searchQuestions } from './search.util';

function q(id: string, stem: string, extra: Partial<Question> = {}): Question {
  return {
    id,
    packId: 'p',
    bankId: 'b',
    title: `Question ${id}`,
    domain: 'Networking',
    stem,
    alternatives: [
      { letter: 'A', text: 'Option one', isCorrect: true, comment: '' },
      { letter: 'B', text: 'Option two', isCorrect: false, comment: '' },
    ],
    metadata: { topics: [], relatedServices: [] },
    createdAt: Number(id),
    updatedAt: 0,
    ...extra,
  } as Question;
}

const endpoint = q('1', 'Create a VPC endpoint for S3.');
const split = q('2', 'The VPC has no internet gateway. Which endpoint type fits DynamoDB?');
const onlyVpc = q('3', 'Peer two VPCs in different Regions.');
const lambda = q('4', 'A Lambda function times out.');

describe('keywordTerms', () => {
  it('splits keywords on commas, and words only in separate mode', () => {
    expect(keywordTerms({ query: 'VPC Endpoint, lambda', words: 'phrase' })).toEqual(['vpc endpoint', 'lambda']);
    expect(keywordTerms({ query: 'VPC Endpoint, lambda', words: 'separate' })).toEqual(['vpc', 'endpoint', 'lambda']);
  });

  it('ignores empty keywords and duplicates', () => {
    expect(keywordTerms({ query: ' , vpc ,, VPC ;', words: 'separate' })).toEqual(['vpc']);
    expect(hasKeywords({ query: ' , ; ' })).toBe(false);
  });
});

describe('normalizeText', () => {
  it('is case and accent insensitive and drops emphasis marks', () => {
    expect(normalizeText('  **Região**  São_Paulo ')).toBe('regiao sao paulo');
  });
});

describe('filterByKeywords', () => {
  const all = [endpoint, split, onlyVpc, lambda];

  it('phrase mode needs the words together', () => {
    expect(filterByKeywords(all, { query: 'vpc endpoint', match: 'all', words: 'phrase' })).toEqual([endpoint]);
  });

  it('separate mode finds the words anywhere', () => {
    expect(filterByKeywords(all, { query: 'vpc endpoint', match: 'all', words: 'separate' })).toEqual([endpoint, split]);
  });

  it('any mode keeps a question with at least one keyword', () => {
    expect(filterByKeywords(all, { query: 'endpoint, lambda', match: 'any', words: 'phrase' })).toEqual([endpoint, split, lambda]);
  });

  it('all mode needs every keyword', () => {
    expect(filterByKeywords(all, { query: 'vpc, internet gateway', match: 'all', words: 'phrase' })).toEqual([split]);
  });

  it('is case insensitive', () => {
    expect(filterByKeywords(all, { query: 'LAMBDA', match: 'all', words: 'phrase' })).toEqual([lambda]);
  });

  it('keeps everything without keywords', () => {
    expect(filterByKeywords(all, { query: '  ', match: 'all', words: 'phrase' })).toEqual(all);
  });

  it('searches comments but never image file names', () => {
    const withImage = q('5', 'See ![diagram](job/q/vpc-endpoint.png) below.', { generalComment: 'Uses a NAT gateway.' });
    expect(filterByKeywords([withImage], { query: 'vpc', match: 'all', words: 'phrase' })).toEqual([]);
    expect(filterByKeywords([withImage], { query: 'nat gateway', match: 'all', words: 'phrase' })).toEqual([withImage]);
    expect(questionSearchText(withImage)).not.toContain('png');
  });
});

describe('searchQuestions', () => {
  it('ranks questions with more terms found first', () => {
    const results = searchQuestions([onlyVpc, endpoint, lambda], { query: 'vpc, endpoint', match: 'any', words: 'phrase' });
    expect(results.map((r) => r.question.id)).toEqual(['1', '3']);
    expect(results[0].score).toBe(2);
  });

  it('returns nothing for an empty query', () => {
    expect(searchQuestions([endpoint], { query: '', match: 'any', words: 'phrase' })).toEqual([]);
  });
});
