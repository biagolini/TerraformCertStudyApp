import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import { STUDY_TRACKS, STUDY_TRACK_CONFIG, resolveTrack, trackConfig, trackOf } from './study-track.model';
import { I18nService } from '../i18n/i18n.service';
import { SettingsService } from '../services/settings.service';
import { StorageService } from '../services/storage.service';
import { PacksService } from '../services/packs.service';
import { EN } from '../i18n/en';
import { InterfaceLanguage } from './i18n.model';
import { Pack } from './pack.model';
import { DEFAULT_SETTINGS } from './settings.model';

describe('study tracks', () => {
  it('resolves missing, unknown and malformed values to certification', () => {
    for (const v of [undefined, null, '', 'Concurso', 'other', 1, {}, true]) expect(resolveTrack(v)).toBe('certification');
    expect(resolveTrack('concurso')).toBe('concurso');
    expect(resolveTrack('certification')).toBe('certification');
    expect(trackOf(null)).toBe('certification');
    expect(trackOf({})).toBe('certification');
    expect(trackOf({ track: 'concurso' })).toBe('concurso');
  });

  it('has a complete config for every track', () => {
    for (const t of STUDY_TRACKS) {
      expect(STUDY_TRACK_CONFIG[t].id).toBe(t);
      expect(STUDY_TRACK_CONFIG[t].maxDomains).toBeGreaterThan(0);
    }
    // Certification keeps every behavior the app had before tracks existed.
    expect(trackConfig(undefined)).toEqual({
      id: 'certification',
      i18nVariant: '',
      showCatalog: true,
      showStarterKit: true,
      showEcosystemInterests: true,
      showCertificationFields: true,
      showConcursoFields: false,
      maxDomains: 20,
    });
  });
});

describe('I18nService.tt', () => {
  const lang = signal<InterfaceLanguage>('en');
  let i18n: I18nService;

  beforeEach(() => {
    lang.set('en');
    TestBed.configureTestingModule({
      providers: [I18nService, { provide: SettingsService, useValue: { interfaceLanguage: computed(() => lang()) } }],
    });
    i18n = TestBed.inject(I18nService);
  });

  it('is exactly t() for the certification track and for a pack saved before tracks existed', () => {
    const overridden = Object.keys(EN).filter((k) => k.endsWith('.concurso')).map((k) => k.slice(0, -'.concurso'.length));
    expect(overridden.length).toBeGreaterThan(0);
    for (const l of ['en', 'pt', 'es', 'it'] as InterfaceLanguage[]) {
      lang.set(l);
      for (const key of overridden) {
        expect(i18n.tt(key, 'certification')).toBe(i18n.t(key));
        expect(i18n.tt(key, trackOf({}))).toBe(i18n.t(key));
      }
    }
  });

  it('uses the concurso override when there is one, the base key otherwise', () => {
    lang.set('pt');
    expect(i18n.tt('home.title', 'concurso')).toBe('Meus concursos');
    expect(i18n.tt('certDialog.domains', 'concurso', { n: 3 })).toBe('Disciplinas (3)');
    expect(i18n.tt('common.cancel', 'concurso')).toBe(i18n.t('common.cancel'));
  });
});

describe('PacksService track fields', () => {
  let packs: PacksService;
  let saved: Pack[] = [];

  beforeEach(() => {
    saved = [];
    const settingsState = signal({ ...DEFAULT_SETTINGS });
    TestBed.configureTestingModule({
      providers: [
        PacksService,
        {
          provide: StorageService,
          useValue: { ready: signal(false), getPacks: () => [], getSettings: () => settingsState(), savePacks: (p: Pack[]) => (saved = p) },
        },
        { provide: SettingsService, useValue: { activePackId: computed(() => settingsState().activePackId), setActivePackId: (id: string) => settingsState.update((s) => ({ ...s, activePackId: id })) } },
      ],
    });
    packs = TestBed.inject(PacksService);
  });

  const base = { name: 'Sample', description: '', version: '', domains: [], color: '#6c5ce7' };

  it('stores no track or concurso field on a certification', () => {
    const pack = packs.create({ ...base, examBoard: 'Banca A', agency: 'Agency' });
    const stored = JSON.parse(JSON.stringify(pack));
    for (const k of ['track', 'examBoard', 'agency', 'position', 'examDate']) expect(k in stored).toBe(false);
    expect(trackOf(pack)).toBe('certification');
  });

  it('keeps concurso fields and allows more subjects on a concurso', () => {
    const domains = Array.from({ length: 30 }, (_, i) => ({ name: `Subject ${i}`, description: '' }));
    const pack = packs.create({ ...base, track: 'concurso', examBoard: ' Banca A ', position: 'Analyst', examDate: '2027-03-14', domains });
    expect(pack).toMatchObject({ track: 'concurso', examBoard: 'Banca A', position: 'Analyst', examDate: '2027-03-14' });
    expect(pack.domains.length).toBe(30);
    const cert = packs.create({ ...base, domains });
    expect(cert.domains.length).toBe(20);
  });

  it('keeps the stored track when an update does not set one', () => {
    const pack = packs.create({ ...base, track: 'concurso', examBoard: 'Banca A' });
    packs.update(pack.id, { ...base, name: 'Renamed', examBoard: 'Banca A' });
    expect(saved.find((p) => p.id === pack.id)).toMatchObject({ name: 'Renamed', track: 'concurso', examBoard: 'Banca A' });
  });

  it('drops an invalid exam date', () => {
    const pack = packs.create({ ...base, track: 'concurso', examDate: '14/03/2027' });
    expect(pack.examDate).toBeUndefined();
  });
});
