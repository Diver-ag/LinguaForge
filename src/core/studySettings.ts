import { db, type DeckItem } from '../db/db';
import { logEvent } from './eventLogger';
import { invalidateStatsCache } from './statsCache';
import type { ClozeHintMode } from './cloze';
export type { ClozeHintMode };

export type NewCardOrder = 'added' | 'random';
export type NewCardMix = 'first' | 'mixed' | 'after';

export interface DeckStudySettings {
  newCardsPerDay?: number;
  maxReviewsPerDay?: number;
  newCardOrder?: NewCardOrder;
}

export interface StudySettings {
  newCardsPerDay: number;
  maxReviewsPerDay: number;
  newCardOrder: NewCardOrder;
  newCardMix: NewCardMix;
  dayResetHour: number; // 0-23 local hour (default 4 -> 4:00 AM)
  desiredRetention: number; // 0.70 - 0.97 (default 0.90)
  maximumInterval: number; // max days (default 36500)
  enableFuzz: boolean; // default true
  leechThreshold: number; // default 8 lapses
  dailyGoalReviews: number; // default 30 reviews/day
  streakMinReviews: number; // default 1 review/day to count toward streak
  streakFreezeEnabled: boolean; // optional 1 free skipped day/week (default false)
  clozeHintMode: ClozeHintMode; // hint shown under blank on cloze cards (default 'meaning')
  speechVoiceByLang: Record<string, string>; // remembered TTS voiceURI/name per language pack ID or ttsCode
  speechRate: number; // default speech playback rate (0.5 - 1.5, default 0.9)
  listeningAutoPlay: boolean; // auto-play audio when a listening card is shown (default true)
  showLevelsByLang: Record<string, boolean>; // per-language level badge visibility (default true)
  colorByLevelByLang: Record<string, boolean>; // per-language word coloring by level in Reader (default false)
}

export const DEFAULT_STUDY_SETTINGS: StudySettings = {
  newCardsPerDay: 20,
  maxReviewsPerDay: 200,
  newCardOrder: 'added',
  newCardMix: 'mixed',
  dayResetHour: 4,
  desiredRetention: 0.9,
  maximumInterval: 36500,
  enableFuzz: true,
  leechThreshold: 8,
  dailyGoalReviews: 30,
  streakMinReviews: 1,
  streakFreezeEnabled: false,
  clozeHintMode: 'meaning',
  speechVoiceByLang: {},
  speechRate: 0.9,
  listeningAutoPlay: true,
  showLevelsByLang: {},
  colorByLevelByLang: {},
};

export function getShowLevelsForLanguage(
  settings: Pick<StudySettings, 'showLevelsByLang'> | null | undefined,
  langId: string
): boolean {
  if (!settings?.showLevelsByLang) return true;
  return settings.showLevelsByLang[langId] !== false;
}

export function getColorByLevelForLanguage(
  settings: Pick<StudySettings, 'colorByLevelByLang'> | null | undefined,
  langId: string
): boolean {
  if (!settings?.colorByLevelByLang) return false;
  return settings.colorByLevelByLang[langId] === true;
}

export const STUDY_SETTINGS_KEY = 'studySettings';
export const DEVELOPER_SETTINGS_KEY = 'developerSettings';
export const DEMO_SYNTHETIC_META_KEY = 'demoSyntheticMeta';
export const PACK_MANIFEST_URL_KEY = 'packManifestUrl';

export const HOSTED_MANIFEST_CACHE_KEY = 'hostedCatalogManifestCache';
export const LEGACY_HOSTED_MANIFEST_CACHE_KEY = 'hostedManifestCacheV1';
export const LOCAL_STORAGE_MANIFEST_CACHE_KEY = 'linguaforge:hostedCatalogManifestCache';
export const LEGACY_LOCAL_STORAGE_MANIFEST_CACHE_KEY = 'linguaforge:hostedManifestCacheV1';

export const DEFAULT_HOSTED_MANIFEST_URL =
  'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v5.0/manifest.json';

const FORMER_DEFAULT_HOSTED_MANIFEST_REGEX =
  /^https?:\/\/cdn\.jsdelivr\.net\/gh\/Diver-ag\/linguaforge-packs@[^/?#]+\/(?:packs\/)?manifest\.json(?:[?#].*)?$/i;

export function isFormerDefaultHostedManifestUrl(url?: string | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  return FORMER_DEFAULT_HOSTED_MANIFEST_REGEX.test(trimmed);
}

export async function clearHostedManifestCache(): Promise<void> {
  try {
    await Promise.all([
      db.settings.delete(HOSTED_MANIFEST_CACHE_KEY),
      db.settings.delete(LEGACY_HOSTED_MANIFEST_CACHE_KEY),
    ]);
  } catch {
    // Ignore DB errors
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(LOCAL_STORAGE_MANIFEST_CACHE_KEY);
      localStorage.removeItem(LEGACY_LOCAL_STORAGE_MANIFEST_CACHE_KEY);
    } catch {
      // Ignore storage quota errors
    }
  }
}

export interface DeveloperSettings {
  showDeveloperTools: boolean;
  includeDemoData: boolean;
  hostedManifestUrl: string;
  hostedManifestUrlIsCustom: boolean;
}

interface StoredDeveloperSettings {
  showDeveloperTools: boolean;
  includeDemoData: boolean;
  hostedManifestUrl?: string;
  hostedManifestUrlIsCustom: boolean;
}

export const DEFAULT_DEVELOPER_SETTINGS: DeveloperSettings = {
  showDeveloperTools: false,
  includeDemoData: false,
  hostedManifestUrl: DEFAULT_HOSTED_MANIFEST_URL,
  hostedManifestUrlIsCustom: false,
};

export function normalizeStudySettings(raw?: Partial<StudySettings> | null): StudySettings {
  const s = raw || {};
  const clampNum = (val: unknown, fallback: number, min: number, max: number) => {
    const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
    return Math.min(max, Math.max(min, n));
  };

  const cleanVoiceMap: Record<string, string> = {};
  if (s.speechVoiceByLang && typeof s.speechVoiceByLang === 'object') {
    for (const [k, v] of Object.entries(s.speechVoiceByLang)) {
      if (typeof k === 'string' && typeof v === 'string' && k.trim() && v.trim()) {
        cleanVoiceMap[k.trim()] = v.trim();
      }
    }
  }

  const cleanBoolMap = (input: unknown): Record<string, boolean> => {
    const out: Record<string, boolean> = {};
    if (input && typeof input === 'object') {
      for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
        if (typeof k === 'string' && k.trim() && typeof v === 'boolean') {
          out[k.trim()] = v;
        }
      }
    }
    return out;
  };

  return {
    newCardsPerDay: Math.round(clampNum(s.newCardsPerDay, DEFAULT_STUDY_SETTINGS.newCardsPerDay, 0, 9999)),
    maxReviewsPerDay: Math.round(clampNum(s.maxReviewsPerDay, DEFAULT_STUDY_SETTINGS.maxReviewsPerDay, 0, 99999)),
    newCardOrder: s.newCardOrder === 'random' ? 'random' : 'added',
    newCardMix: s.newCardMix === 'first' || s.newCardMix === 'after' ? s.newCardMix : 'mixed',
    dayResetHour: Math.round(clampNum(s.dayResetHour, DEFAULT_STUDY_SETTINGS.dayResetHour, 0, 23)),
    desiredRetention: Number(clampNum(s.desiredRetention, DEFAULT_STUDY_SETTINGS.desiredRetention, 0.7, 0.97).toFixed(2)),
    maximumInterval: Math.round(clampNum(s.maximumInterval, DEFAULT_STUDY_SETTINGS.maximumInterval, 1, 36500)),
    enableFuzz: s.enableFuzz !== undefined ? Boolean(s.enableFuzz) : DEFAULT_STUDY_SETTINGS.enableFuzz,
    leechThreshold: Math.round(clampNum(s.leechThreshold, DEFAULT_STUDY_SETTINGS.leechThreshold, 1, 100)),
    dailyGoalReviews: Math.round(clampNum(s.dailyGoalReviews, DEFAULT_STUDY_SETTINGS.dailyGoalReviews, 1, 9999)),
    streakMinReviews: Math.round(clampNum(s.streakMinReviews, DEFAULT_STUDY_SETTINGS.streakMinReviews, 1, 999)),
    streakFreezeEnabled:
      s.streakFreezeEnabled !== undefined
        ? Boolean(s.streakFreezeEnabled)
        : DEFAULT_STUDY_SETTINGS.streakFreezeEnabled,
    clozeHintMode:
      s.clozeHintMode === 'reading' ||
      s.clozeHintMode === 'both' ||
      s.clozeHintMode === 'none'
        ? s.clozeHintMode
        : 'meaning',
    speechVoiceByLang: cleanVoiceMap,
    speechRate: Number(clampNum(s.speechRate, DEFAULT_STUDY_SETTINGS.speechRate, 0.5, 1.5).toFixed(2)),
    listeningAutoPlay:
      s.listeningAutoPlay !== undefined
        ? Boolean(s.listeningAutoPlay)
        : DEFAULT_STUDY_SETTINGS.listeningAutoPlay,
    showLevelsByLang: cleanBoolMap(s.showLevelsByLang),
    colorByLevelByLang: cleanBoolMap(s.colorByLevelByLang),
  };
}

export async function getStudySettings(): Promise<StudySettings> {
  try {
    const item = await db.settings.get(STUDY_SETTINGS_KEY);
    return normalizeStudySettings(item?.value);
  } catch {
    return { ...DEFAULT_STUDY_SETTINGS };
  }
}

export async function saveStudySettings(patch: Partial<StudySettings>): Promise<StudySettings> {
  const current = await getStudySettings();
  const next = normalizeStudySettings({ ...current, ...patch });
  await db.settings.put({ key: STUDY_SETTINGS_KEY, value: next });
  invalidateStatsCache();
  await logEvent('study_settings_updated', next);
  return next;
}

/**
 * Migrates stored hosted catalog addresses in db.settings (`developerSettings` and legacy `packManifestUrl`):
 * - Any former Diver-ag/linguaforge-packs@<ref> default URL is deleted so DEFAULT_HOSTED_MANIFEST_URL applies.
 * - A pre-flag custom URL on another host is upgraded to `hostedManifestUrlIsCustom: true`.
 * - A stored URL explicitly marked `hostedManifestUrlIsCustom: false` is deleted and ignored.
 * - Clears cached manifest if migration changed the effective address.
 */
export async function migrateHostedManifestUrlSettings(): Promise<DeveloperSettings> {
  try {
    const [devRow, packUrlRow] = await Promise.all([
      db.settings.get(DEVELOPER_SETTINGS_KEY),
      db.settings.get(PACK_MANIFEST_URL_KEY),
    ]);

    const val = (devRow?.value && typeof devRow.value === 'object' ? devRow.value : {}) as Record<
      string,
      unknown
    >;
    const hasDevRow = Boolean(devRow?.value && typeof devRow.value === 'object');
    const rawDevUrl =
      typeof val.hostedManifestUrl === 'string' ? val.hostedManifestUrl.trim() : '';
    const hasCustomFlag = typeof val.hostedManifestUrlIsCustom === 'boolean';
    const rawPackUrl =
      typeof packUrlRow?.value === 'string' ? packUrlRow.value.trim() : '';

    let customUrl: string | undefined;
    let isCustom = false;
    let shouldUpdateDevRow = false;
    let effectiveChanged = false;

    if (hasCustomFlag && val.hostedManifestUrlIsCustom === false) {
      isCustom = false;
      customUrl = undefined;
      if (rawDevUrl) {
        shouldUpdateDevRow = true;
        if (!isFormerDefaultHostedManifestUrl(rawDevUrl)) {
          effectiveChanged = true;
        }
      }
    } else if (rawDevUrl) {
      if (isFormerDefaultHostedManifestUrl(rawDevUrl)) {
        isCustom = false;
        customUrl = undefined;
        shouldUpdateDevRow = true;
        if (rawDevUrl !== DEFAULT_HOSTED_MANIFEST_URL) {
          effectiveChanged = true;
        }
      } else {
        isCustom = true;
        customUrl = rawDevUrl;
        if (!hasCustomFlag) {
          shouldUpdateDevRow = true;
        }
      }
    }

    if (rawPackUrl) {
      if (isFormerDefaultHostedManifestUrl(rawPackUrl)) {
        if (!isCustom && rawPackUrl !== DEFAULT_HOSTED_MANIFEST_URL) {
          effectiveChanged = true;
        }
      } else if (!isCustom && !(hasCustomFlag && val.hostedManifestUrlIsCustom === false)) {
        isCustom = true;
        customUrl = rawPackUrl;
        shouldUpdateDevRow = true;
      }
      await db.settings.delete(PACK_MANIFEST_URL_KEY).catch(() => {});
    }

    const showDeveloperTools = Boolean(val.showDeveloperTools);
    const includeDemoData = Boolean(val.includeDemoData);

    if (shouldUpdateDevRow && (hasDevRow || isCustom)) {
      const cleaned: StoredDeveloperSettings = {
        showDeveloperTools,
        includeDemoData,
        hostedManifestUrlIsCustom: isCustom,
        ...(isCustom && customUrl ? { hostedManifestUrl: customUrl } : {}),
      };
      await db.settings.put({ key: DEVELOPER_SETTINGS_KEY, value: cleaned });
    }

    if (effectiveChanged) {
      await clearHostedManifestCache();
    }

    return {
      showDeveloperTools,
      includeDemoData,
      hostedManifestUrl: isCustom && customUrl ? customUrl : DEFAULT_HOSTED_MANIFEST_URL,
      hostedManifestUrlIsCustom: isCustom,
    };
  } catch {
    return { ...DEFAULT_DEVELOPER_SETTINGS };
  }
}

export async function getDeveloperSettings(): Promise<DeveloperSettings> {
  return migrateHostedManifestUrlSettings();
}

export async function saveDeveloperSettings(
  patch: Partial<DeveloperSettings>
): Promise<DeveloperSettings> {
  const current = await getDeveloperSettings();
  const prevEffectiveUrl = current.hostedManifestUrl;

  let nextIsCustom = current.hostedManifestUrlIsCustom;
  let nextCustomUrl: string | undefined = current.hostedManifestUrlIsCustom
    ? current.hostedManifestUrl
    : undefined;

  if (patch.hostedManifestUrlIsCustom === false) {
    nextIsCustom = false;
    nextCustomUrl = undefined;
  } else if (patch.hostedManifestUrl !== undefined) {
    const trimmed =
      typeof patch.hostedManifestUrl === 'string' ? patch.hostedManifestUrl.trim() : '';
    if (!trimmed || isFormerDefaultHostedManifestUrl(trimmed)) {
      nextIsCustom = false;
      nextCustomUrl = undefined;
    } else {
      nextIsCustom = true;
      nextCustomUrl = trimmed;
    }
  } else if (
    !nextIsCustom ||
    !nextCustomUrl ||
    isFormerDefaultHostedManifestUrl(nextCustomUrl)
  ) {
    nextIsCustom = false;
    nextCustomUrl = undefined;
  }

  const stored: StoredDeveloperSettings = {
    showDeveloperTools:
      patch.showDeveloperTools !== undefined
        ? Boolean(patch.showDeveloperTools)
        : current.showDeveloperTools,
    includeDemoData:
      patch.includeDemoData !== undefined
        ? Boolean(patch.includeDemoData)
        : current.includeDemoData,
    hostedManifestUrlIsCustom: nextIsCustom,
    ...(nextIsCustom && nextCustomUrl ? { hostedManifestUrl: nextCustomUrl } : {}),
  };

  await db.settings.put({ key: DEVELOPER_SETTINGS_KEY, value: stored });
  await db.settings.delete(PACK_MANIFEST_URL_KEY).catch(() => {});

  const nextEffectiveUrl =
    nextIsCustom && nextCustomUrl ? nextCustomUrl : DEFAULT_HOSTED_MANIFEST_URL;
  if (prevEffectiveUrl !== nextEffectiveUrl) {
    await clearHostedManifestCache();
  }

  invalidateStatsCache();
  return {
    showDeveloperTools: stored.showDeveloperTools,
    includeDemoData: stored.includeDemoData,
    hostedManifestUrl: nextEffectiveUrl,
    hostedManifestUrlIsCustom: nextIsCustom,
  };
}

export async function resetHostedManifestUrl(): Promise<DeveloperSettings> {
  return saveDeveloperSettings({
    hostedManifestUrl: undefined,
    hostedManifestUrlIsCustom: false,
  });
}

export function getEffectiveDeckLimits(
  deck: DeckItem | undefined,
  globalSettings: StudySettings
): {
  newCardsPerDay: number;
  maxReviewsPerDay: number;
  newCardOrder: NewCardOrder;
  hasOverrides: boolean;
} {
  const ds = deck?.studySettings;
  const newCardsPerDay =
    typeof ds?.newCardsPerDay === 'number' && Number.isFinite(ds.newCardsPerDay)
      ? Math.max(0, Math.round(ds.newCardsPerDay))
      : globalSettings.newCardsPerDay;
  const maxReviewsPerDay =
    typeof ds?.maxReviewsPerDay === 'number' && Number.isFinite(ds.maxReviewsPerDay)
      ? Math.max(0, Math.round(ds.maxReviewsPerDay))
      : globalSettings.maxReviewsPerDay;
  const newCardOrder: NewCardOrder =
    ds?.newCardOrder === 'random' || ds?.newCardOrder === 'added'
      ? ds.newCardOrder
      : globalSettings.newCardOrder;

  const hasOverrides = Boolean(
    ds &&
      (ds.newCardsPerDay !== undefined ||
        ds.maxReviewsPerDay !== undefined ||
        ds.newCardOrder !== undefined)
  );

  return {
    newCardsPerDay,
    maxReviewsPerDay,
    newCardOrder,
    hasOverrides,
  };
}

export async function saveDeckStudySettings(
  deckId: string,
  studySettings: DeckStudySettings | undefined
): Promise<void> {
  const clean: DeckStudySettings | undefined = studySettings
    ? {
        ...(studySettings.newCardsPerDay !== undefined
          ? { newCardsPerDay: Math.max(0, Math.round(studySettings.newCardsPerDay)) }
          : {}),
        ...(studySettings.maxReviewsPerDay !== undefined
          ? { maxReviewsPerDay: Math.max(0, Math.round(studySettings.maxReviewsPerDay)) }
          : {}),
        ...(studySettings.newCardOrder !== undefined
          ? { newCardOrder: studySettings.newCardOrder }
          : {}),
      }
    : undefined;

  const isEmpty = !clean || Object.keys(clean).length === 0;
  await db.decks.update(deckId, {
    studySettings: isEmpty ? undefined : clean,
  });
  invalidateStatsCache();
  await logEvent('deck_study_settings_updated', { deckId, hasOverrides: !isEmpty });
}

/**
 * Computes the local study day start and next reset boundary for a given timestamp and reset hour.
 * If local time is 2:00 AM and resetHour is 4, the study day started yesterday at 4:00 AM.
 */
export function getStudyDayBounds(
  nowMs: number = Date.now(),
  resetHour: number = 4
): { dayStartMs: number; nextDayStartMs: number } {
  const safeResetHour = Math.min(23, Math.max(0, Math.round(resetHour)));
  const d = new Date(nowMs);
  const todayReset = new Date(d.getFullYear(), d.getMonth(), d.getDate(), safeResetHour, 0, 0, 0);

  if (nowMs < todayReset.getTime()) {
    const yesterdayReset = new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate() - 1,
      safeResetHour,
      0,
      0,
      0
    );
    return {
      dayStartMs: yesterdayReset.getTime(),
      nextDayStartMs: todayReset.getTime(),
    };
  }

  const tomorrowReset = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + 1,
    safeResetHour,
    0,
    0,
    0
  );
  return {
    dayStartMs: todayReset.getTime(),
    nextDayStartMs: tomorrowReset.getTime(),
  };
}

export function formatLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function shiftLocalDateKey(key: string, deltaDays: number): string {
  const d = parseLocalDateKey(key);
  d.setDate(d.getDate() + deltaDays);
  return formatLocalDateKey(d);
}

/**
 * Returns the YYYY-MM-DD key for the study day containing timestampMs given dayResetHour.
 */
export function getStudyDayKey(timestampMs: number, resetHour: number = 4): string {
  const safeResetHour = Math.min(23, Math.max(0, Math.round(resetHour)));
  const d = new Date(timestampMs);
  if (d.getHours() < safeResetHour) {
    d.setDate(d.getDate() - 1);
  }
  return formatLocalDateKey(d);
}
