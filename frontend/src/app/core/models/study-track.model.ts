/**
 * Study track: what kind of exam a container (`Pack`) prepares for. The
 * container's own `track` drives its workspace; the profile's `studyGoal` is
 * the default for new containers and drives the global screens (Home,
 * Profile). See docs/study-tracks.md.
 *
 * Components read the per-track config below instead of testing the track
 * value, so a third track is one more union member plus its config entry
 * and i18n variant.
 */
export type StudyTrack = 'certification' | 'concurso';

export const STUDY_TRACKS: readonly StudyTrack[] = ['certification', 'concurso'];

export const DEFAULT_STUDY_TRACK: StudyTrack = 'certification';

/** Unset, unknown or malformed values all mean 'certification', the app's
 * behavior before tracks existed, so stored items never need a migration. */
export function resolveTrack(value: unknown): StudyTrack {
  return value === 'concurso' ? 'concurso' : DEFAULT_STUDY_TRACK;
}

export function isStudyTrack(value: unknown): value is StudyTrack {
  return typeof value === 'string' && (STUDY_TRACKS as readonly string[]).includes(value);
}

export function trackOf(pack: { track?: unknown } | null | undefined): StudyTrack {
  return resolveTrack(pack?.track);
}

export interface StudyTrackConfig {
  id: StudyTrack;
  /** '' uses the plain i18n keys; any other value selects `<key>.<variant>` overrides (see I18nService.tt). */
  i18nVariant: '' | 'concurso';
  /** Home catalog of suggested certifications and the quick-start cards. */
  showCatalog: boolean;
  /** One-click sample certification on Home. */
  showStarterKit: boolean;
  /** Profile "ecosystems of interest" (certification vendors). */
  showEcosystemInterests: boolean;
  /** Exam code, ecosystem and level in the container editor. */
  showCertificationFields: boolean;
  /** Banca, órgão, cargo and exam date in the container editor. */
  showConcursoFields: boolean;
  /** How many domains (disciplines) a container may list. An edital often
   * lists more disciplines than a certification has domains. */
  maxDomains: number;
}

export const STUDY_TRACK_CONFIG: Record<StudyTrack, StudyTrackConfig> = {
  certification: {
    id: 'certification',
    i18nVariant: '',
    showCatalog: true,
    showStarterKit: true,
    showEcosystemInterests: true,
    showCertificationFields: true,
    showConcursoFields: false,
    maxDomains: 20,
  },
  concurso: {
    id: 'concurso',
    i18nVariant: 'concurso',
    showCatalog: false,
    showStarterKit: false,
    showEcosystemInterests: false,
    showCertificationFields: false,
    showConcursoFields: true,
    maxDomains: 40,
  },
};

export function trackConfig(track: unknown): StudyTrackConfig {
  return STUDY_TRACK_CONFIG[resolveTrack(track)];
}
