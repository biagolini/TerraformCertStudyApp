import { StudyTrack } from './study-track.model';

export interface PackDomain {
  name: string;
  description: string;
  order?: number;
}

/** Certification ecosystem — drives the Home catalog filter and the profile's interest groups. */
export type ProviderCategory =
  | 'aws'
  | 'azure'
  | 'gcp'
  | 'kubernetes'
  | 'terraform'
  | 'linux'
  | 'mongodb'
  | 'anthropic'
  | 'other';

export const PROVIDER_CATEGORIES: ProviderCategory[] = [
  'aws',
  'azure',
  'gcp',
  'kubernetes',
  'terraform',
  'linux',
  'mongodb',
  'anthropic',
  'other',
];

export function isProviderCategory(value: unknown): value is ProviderCategory {
  return typeof value === 'string' && (PROVIDER_CATEGORIES as string[]).includes(value);
}

export type CertificationLevel = 'foundational' | 'associate' | 'professional' | 'specialty';

export const CERTIFICATION_LEVELS: CertificationLevel[] = ['foundational', 'associate', 'professional', 'specialty'];

/** Default pass mark when a certification doesn't set its own (most vendors sit around 70%). */
export const DEFAULT_PASSING_SCORE_PERCENT = 70;

/**
 * A certification the user studies (historically called "pack" in code; the
 * UI says "Certification"). It owns question banks (`QuestionBank`), notes,
 * transcripts, chats and mock-exam attempts.
 */
export interface Pack {
  id: string;
  /** Official exam code, e.g. SAA-C03, CKA, AZ-104. */
  code?: string;
  provider?: ProviderCategory;
  level?: CertificationLevel;
  officialUrl?: string;
  /** Pass mark (0..100) used for the mock-exam verdict. Unset = DEFAULT_PASSING_SCORE_PERCENT. */
  passingScorePercent?: number;
  /** Catalog entry this certification was cloned from (file stem in public/examples), if any. */
  catalogId?: string;
  /** Epoch ms of the last time the user opened this certification's workspace. */
  lastStudiedAt?: number;
  /** Epoch ms it was archived. An archived certification is hidden from Home
   * (unless "Show archived" is on) and read-only: the data Lambda refuses every
   * write to it and its content, except the one that clears this field. */
  archivedAt?: number;
  name: string;
  description: string;
  version: string;
  domains: PackDomain[];
  color: string;
  createdAt: number;
  updatedAt: number;
  /** Markdown intro block inserted at the top of exported question review files. */
  exportIntroQuestions?: string;
  /** Markdown intro block inserted at the top of exported transcript summary files. */
  exportIntroTranscripts?: string;
  /** Markdown intro block inserted at the top of exported chat conversation files. */
  exportIntroChat?: string;
  /** Whether this exam gives partial credit on multi-select questions (some but not all correct). Defaults to false — most certs are all-or-nothing. */
  allowPartialCredit?: boolean;
  /** Official exam's question count — paces the per-question clock in instant-feedback mode. Unset = timer feature unavailable for this pack. */
  examTotalQuestions?: number;
  /** Official exam duration in minutes. Unset = timer feature unavailable for this pack. */
  examDurationMinutes?: number;
  /** Extra time some candidates are entitled to (e.g. AWS's +30 min for non-native English speakers), in minutes. */
  accommodationMinutes?: number;
  /** Study track (see study-track.model.ts). Unset = 'certification'; read it through trackOf(). */
  track?: StudyTrack;
  /** Concurso track: exam board (banca), e.g. Cebraspe, FGV. */
  examBoard?: string;
  /** Concurso track: public agency holding the exam (órgão). */
  agency?: string;
  /** Concurso track: position the exam selects for (cargo). */
  position?: string;
  /** Concurso track: exam date, ISO yyyy-mm-dd. */
  examDate?: string;
  /** Manual sort position in the packs drawer (lower first). Unset = falls back to
   * createdAt, so packs never reordered by the user keep their creation order. */
  order?: number;
}

/** The subset of a Pack that AI prompts (review agent, chat) need as context. */
export interface PackContext {
  name: string;
  description: string;
  domains: PackDomain[];
  /** Exam facts the study assistants (tutor, note copilot) describe the exam with. */
  code?: string;
  level?: CertificationLevel;
  examTotalQuestions?: number;
  examDurationMinutes?: number;
  passingScorePercent?: number;
  allowPartialCredit?: boolean;
}

/** Everything a study assistant may say about the exam, taken from the certification. */
export function toPackContext(pack: Pack): PackContext {
  return {
    name: pack.name,
    description: pack.description,
    domains: pack.domains,
    code: pack.code,
    level: pack.level,
    examTotalQuestions: pack.examTotalQuestions,
    examDurationMinutes: pack.examDurationMinutes,
    passingScorePercent: pack.passingScorePercent,
    allowPartialCredit: pack.allowPartialCredit,
  };
}

export interface PackColorOption {
  id: string;
  name: string;
  value: string;
}

export const PACK_COLORS: PackColorOption[] = [
  { id: 'purple', name: 'Purple', value: '#6c5ce7' },
  { id: 'blue', name: 'Blue', value: '#0984e3' },
  { id: 'sky', name: 'Sky', value: '#74b9ff' },
  { id: 'cyan', name: 'Cyan', value: '#00cec9' },
  { id: 'green', name: 'Green', value: '#00b894' },
  { id: 'yellow', name: 'Yellow', value: '#fdcb6e' },
  { id: 'amber', name: 'Amber', value: '#e17055' },
  { id: 'red', name: 'Red', value: '#d63031' },
  { id: 'pink', name: 'Pink', value: '#e84393' },
  { id: 'lavender', name: 'Lavender', value: '#a29bfe' },
  { id: 'slate', name: 'Slate', value: '#7f8c9c' },
];

export const DEFAULT_PACK_COLOR = PACK_COLORS[0].value;

export const DEFAULT_PACK_NAME = 'My first exam';

export const MAX_PACK_DOMAINS = 20;

export function isValidPackColor(value: string): boolean {
  return PACK_COLORS.some((c) => c.value === value);
}

export function isValidHexColor(value: string): boolean {
  return /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(value);
}

export function isAcceptablePackColor(value: string): boolean {
  return isValidPackColor(value) || isValidHexColor(value);
}

export function packDisplayLabel(pack: Pack): string {
  return pack.version ? `${pack.name} · ${pack.version}` : pack.name;
}

export function isArchived(pack: Pick<Pack, 'archivedAt'> | null | undefined): boolean {
  return !!pack?.archivedAt;
}
