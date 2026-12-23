import { feedbackTags, isEmptyFeedback, normalizeFeedback } from './answer-feedback.model';

describe('normalizeFeedback', () => {
  it('drops empty parts and doubt letters without the doubt confidence', () => {
    expect(normalizeFeedback({ confidence: 'sure', doubtLetters: ['B'], causes: [] })).toEqual({ confidence: 'sure' });
    expect(normalizeFeedback({ confidence: undefined, exportDecision: undefined })).toBeUndefined();
    expect(normalizeFeedback({ confidence: 'doubt', doubtLetters: ['C', 'B', 'C'] })).toEqual({ confidence: 'doubt', doubtLetters: ['B', 'C'] });
  });

  it('keeps causes in their canonical order', () => {
    expect(normalizeFeedback({ causes: ['rushed', 'unknownConcept'] })).toEqual({ causes: ['unknownConcept', 'rushed'] });
  });

  it('lists the filterable tags', () => {
    expect(feedbackTags({ confidence: 'guess', causes: ['detailSlip'], exportDecision: 'include' })).toEqual(['guess', 'detailSlip']);
    expect(isEmptyFeedback({})).toBe(true);
  });
});
