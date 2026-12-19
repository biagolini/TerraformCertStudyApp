export type ImportJobStatus =
  | 'AWAITING_UPLOAD'
  | 'UPLOADED'
  | 'EXTRACTING'
  | 'AWAITING_REVIEW'
  | 'GENERATING'
  | 'SUCCEEDED'
  | 'PARTIAL'
  | 'FAILED';

export interface ImportJobFailure {
  index: number | null;
  error: string;
  preview: string | null;
  /** Only set for a Phase 2 (AI-refine) failure — the CloudWatch request id
   * that identifies exactly which import-explain invocation produced this
   * failure, so its real logs can be looked up (see ImportReviewService.
   * getDraftLogs). Null for Phase 1 (structure-extraction) failures. */
  requestId?: string | null;
}

/** Kind of an official answer key; the most authoritative one wins
 * (rectified, then final, then preliminary). */
export type AnswerKeyKind = 'preliminary' | 'final' | 'rectified';
export const ANSWER_KEY_KINDS: AnswerKeyKind[] = ['preliminary', 'final', 'rectified'];

/** How a public-exam material comes: paper and key in one PDF, in separate
 * PDFs, the paper alone (answers marked at review), or another format
 * handled by the regular import ('other', never sent to the backend). */
export type PaperLayout = 'combined' | 'separate' | 'paper-only' | 'other';

export interface PaperVersionHint {
  booklet?: string;
  type?: number;
  position?: string;
  questionCount?: number;
}

/** One version (position or booklet, plus type) found in the answer key(s). */
export interface AnswerKeyVersion {
  id: string;
  code: string | null;
  name: string | null;
  type: number | null;
}

/** Exam-paper imports only (paperMode 'exam-paper'): what the pipeline read
 * from the answer key(s) and which version it applied. See
 * docs/question-import-pipeline.md. */
export interface ImportJobAnswerKey {
  keys: { kind: AnswerKeyKind; filename: string; fileKey: string }[];
  versions: AnswerKeyVersion[];
  /** Version id applied to the drafts; null when none could be chosen. */
  appliedVersion: string | null;
  /** Codes such as 'version-not-found', 'count-mismatch:49/50', 'key-missing-numbers:3'. */
  warnings: string[];
}

export interface ImportJob {
  id: string;
  packId: string;
  /** Bank every promoted question of this job lands in. */
  bankId: string;
  filename: string;
  status: ImportJobStatus;
  totalQuestions: number | null;
  /** Optional soft hint from the upload form — shown back as a mismatch
   * warning on the review screen if it differs from totalQuestions, never
   * validated or enforced anywhere in the pipeline. */
  expectedQuestions?: number | null;
  /** Set when Phase 2 (explanation generation) starts — the denominator
   * for its progress bar, distinct from totalQuestions (Phase 1's). */
  explainTotal?: number | null;
  processedCount: number;
  failedCount: number;
  createdAt: number;
  completedAt: number | null;
  error: string | null;
  failures?: ImportJobFailure[];
  /** 'exam-paper': an official exam PDF read from its text, with answer keys as separate files. */
  paperMode?: 'exam-paper';
  paperLayout?: Exclude<PaperLayout, 'other'>;
  versionHint?: PaperVersionHint;
  answerKeyUploads?: { filename: string; kind: AnswerKeyKind }[];
  /** Asset key of the stored paper PDF (`source/{jobId}/paper.pdf`). */
  paperFile?: string;
  /** Booklet and type printed on the paper's cover, when found. */
  paperVersion?: { booklet: string | null; type: number | null };
  answerKey?: ImportJobAnswerKey;
}

export function versionLabel(v: Pick<AnswerKeyVersion, 'code' | 'name' | 'type'>, typeWord: string): string {
  const head = [v.code, v.name].filter(Boolean).join(' - ');
  return v.type != null ? `${head || '-'} · ${typeWord} ${v.type}` : head || '-';
}

/** Worth polling for further backend-driven change — only true once one of
 * the two pipeline phases has actually started; UPLOADED and
 * AWAITING_REVIEW just wait on the user. */
export function isImportJobRunning(job: Pick<ImportJob, 'status'>): boolean {
  return job.status === 'EXTRACTING' || job.status === 'GENERATING';
}

export function isImportJobTerminal(job: Pick<ImportJob, 'status'>): boolean {
  return job.status === 'SUCCEEDED' || job.status === 'PARTIAL' || job.status === 'FAILED';
}

/** Progress denominator: Phase 2 counts against the drafts sent for
 * explanation (explainTotal), Phase 1 against the detected questions. */
export function importJobProgressTotal(job: Pick<ImportJob, 'status' | 'totalQuestions' | 'explainTotal'>): number | null {
  return job.status === 'GENERATING' ? (job.explainTotal ?? null) : job.totalQuestions;
}

export function importJobProgressPct(job: Pick<ImportJob, 'status' | 'processedCount' | 'totalQuestions' | 'explainTotal'>): number {
  const total = importJobProgressTotal(job);
  return total ? Math.min(100, (job.processedCount / total) * 100) : 0;
}
