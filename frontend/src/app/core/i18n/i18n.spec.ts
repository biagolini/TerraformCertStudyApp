import { EN } from './en';
import { PT } from './pt';
import { ES } from './es';
import { IT } from './it';

// Literal keys used in templates/code are checked by scripts/check-i18n-keys.mjs
// (needs filesystem access, which the browser-like test environment lacks).
describe('i18n dictionaries', () => {
  for (const [name, dict] of Object.entries({ PT, ES, IT })) {
    it(`${name} has every English key`, () => {
      const missing = Object.keys(EN).filter((k) => !(k in dict));
      expect(missing).toEqual([]);
    });
  }

  it('dynamic enumeration keys exist', () => {
    const dynamic = [
      ...['aws', 'azure', 'gcp', 'kubernetes', 'terraform', 'linux', 'mongodb', 'anthropic', 'other'].map((p) => `provider.${p}`),
      ...['foundational', 'associate', 'professional', 'specialty'].map((l) => `level.${l}`),
      ...['backlog', 'in-progress', 'earned'].map((t) => `track.${t}`),
      ...['edit', 'split'].map((m) => `notes.mode_${m}`),
      ...['preview', 'markdown'].map((v) => `notes.review_${v}`),
      ...['site', 'light', 'dark', 'sepia'].map((t) => `notes.textTheme_${t}`),
      ...['beginner', 'intermediate', 'advanced', 'lead'].map((e) => `profile.exp_${e}`),
      ...['all', 'answered', 'unanswered', 'flagged'].map((f) => `quizRunner.filter_${f}`),
      ...['polish', 'summary', 'flashcards', 'quiz', 'explain', 'outline'].map((a) => `copilot.${a}`),
      ...['banks', 'quiz', 'performance', 'notes', 'transcripts', 'chat', 'export'].map((n) => `nav.${n}`),
      ...['updatedAt', 'createdAt', 'title', 'wordCount'].map((f) => `notes.sort_${f}`),
      ...['cards', 'table'].map((v) => `notes.view_${v}`),
      ...['correct', 'partial', 'incorrect'].map((v) => `quizRunner.verdict_${v}`),
      ...['empty', 'parse', 'notObject', 'missing', 'type', 'id', 'locked', 'unknown', 'alternatives'].map((c) => `correction.err.${c}`),
      ...['network', 'permission', 'notFound', 'conflict', 'archived', 'server'].map((c) => `correction.save.${c}`),
      ...['preliminary', 'final', 'rectified'].map((k) => `importExam.keyKind_${k}`),
      ...['broken-layout', 'broken-number', 'mentions-figure', 'empty-alternative', 'stray-letter', 'unusual-alternative-count', 'answer-missing', 'answer-letter-not-found', 'answer-read-by-ai', 'other'].map((f) => `importDraft.paperFlag_${f}`),
      ...['combined', 'separate', 'paper-only', 'other'].flatMap((l) => [`importExam.paper.layout_${l}`, `importExam.paper.layoutHint_${l}`]),
      ...['annulled', 'outdated', 'answer-changed'].map((st) => `source.status_${st}`),
      ...['outdated', 'out-of-scope', 'other'].map((r) => `disregard.reason_${r}`),
      ...['sure', 'doubt', 'guess'].map((c) => `feedback.confidence_${c}`),
      ...['unknownConcept', 'couldNotApply', 'confusedConcepts', 'detailSlip', 'trickUnderstood', 'rushed'].map((c) => `feedback.cause_${c}`),
      ...['include', 'exclude'].map((d) => `feedback.decision_${d}`),
      ...['certification', 'concurso'].flatMap((t) => [`studyGoal.name_${t}`, `studyGoal.short_${t}`, `studyGoal.hint_${t}`]),
      ...['all', 'any'].map((m) => `keywordFilter.match_${m}`),
      ...['separate', 'phrase'].map((w) => `keywordFilter.words_${w}`),
      ...['date', 'alpha', 'count'].flatMap((k) => ['asc', 'desc'].map((d) => `notes.sortDir_${k}_${d}`)),
    ];
    expect(dynamic.filter((k) => !(k in EN))).toEqual([]);
  });

  it('every study-track override has a base key', () => {
    // I18nService.tt falls back to the base key, so an override without one
    // would show text only in concurso mode and a raw key everywhere else.
    const orphans = Object.keys(EN).filter((k) => k.endsWith('.concurso') && !(k.slice(0, -'.concurso'.length) in EN));
    expect(orphans).toEqual([]);
  });
});
