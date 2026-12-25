import { KeywordFilter } from '../utils/search.util';
export type QuizScope = 'pack' | 'exam' | 'all';
export type QuizMode = 'instant' | 'exam';
export type QuizPhase = 'setup' | 'running' | 'results' | 'history';

export interface QuizSettings {
  scope: QuizScope;
  mode: QuizMode;
  domains: string[];
  count: number;
  shuffle: boolean;
  /** Shuffle each question's alternatives (relabeled A, B, C… by position).
   * Missing on attempts saved before this option: those kept the bank order. */
  shuffleAlternatives?: boolean;
  trackTime: boolean;
  useAccommodation: boolean;
  /** Banks the questions are drawn from; empty or missing = every bank of the certification. */
  bankIds?: string[];
  /** Keyword filter applied when drawing the questions (search.util.ts);
   * missing or without keywords = no keyword filter. */
  keywords?: KeywordFilter;
}

/** How "Suggest correction" asks the exam to count a question whose text just changed. */
export type ScoreOverride = 'correct' | 'incorrect' | 'unanswered';

export interface QuizAnswer {
  selected: string[];
  checked: boolean;
  /** Exact-match only — true iff score === 1. Drives the green/red option styling. */
  correct: boolean;
  /** 0..1. Fractional only when the exam (Pack.allowPartialCredit) allows partial credit. */
  score: number;
  /** epoch ms of the last selection change — powers the "score if stopped at time limit" replay. */
  answeredAt?: number;
  /** Set when the student corrected the question mid-exam and chose how it counts; wins over grading by letters. */
  scoreOverride?: ScoreOverride;
}

export const DEFAULT_QUIZ_SETTINGS: Omit<QuizSettings, 'domains'> = {
  scope: 'pack',
  mode: 'instant',
  count: 20,
  shuffle: true,
  shuffleAlternatives: true,
  trackTime: false,
  useAccommodation: false,
};
