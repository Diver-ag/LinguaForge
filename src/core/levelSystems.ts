import type { CardItem, DocumentItem, JmdictEntryItem } from '../db/db';
import { db } from '../db/db';
import type { DifficultyLevelSystem } from './languagePack';
import { collectNormalizedForms, normalizeLookupKey } from './textNormalize';
import { JAPANESE_DICTIONARY_SAMPLE } from '../packs/japanese/dictionaryData';
import { STARTER_LEXICONS } from '../packs/starterData';

export const FREQUENCY_LEVEL_DISCLAIMER =
  'Approximate frequency levels based on word rank, not CEFR or an official exam.';
export const NO_FREQUENCY_DATA_LABEL = 'No frequency data';
export const UNRANKED_LEVEL_LABEL = 'Not ranked';
export const INSTALL_PACK_FOR_DIFFICULTY_LABEL =
  'Install the language pack to estimate difficulty';

export const JLPT_LEVEL_SYSTEM: DifficultyLevelSystem = {
  id: 'jlpt',
  name: 'JLPT',
  levels: [
    { code: 'N5', label: 'JLPT N5 (Beginner)', color: 'emerald', rankOrder: 1 },
    { code: 'N4', label: 'JLPT N4 (Elementary)', color: 'sky', rankOrder: 2 },
    { code: 'N3', label: 'JLPT N3 (Intermediate)', color: 'amber', rankOrder: 3 },
    { code: 'N2', label: 'JLPT N2 (Upper Intermediate)', color: 'indigo', rankOrder: 4 },
    { code: 'N1', label: 'JLPT N1 (Advanced)', color: 'rose', rankOrder: 5 },
  ],
  defaultLevel: 'N5',
};

export const HSK_LEVEL_SYSTEM: DifficultyLevelSystem = {
  id: 'hsk',
  name: 'HSK',
  levels: [
    { code: 'HSK 1', label: 'HSK 1 (Foundations)', color: 'emerald', rankOrder: 1 },
    { code: 'HSK 2', label: 'HSK 2 (Elementary)', color: 'sky', rankOrder: 2 },
    { code: 'HSK 3', label: 'HSK 3 (Intermediate)', color: 'amber', rankOrder: 3 },
    { code: 'HSK 4', label: 'HSK 4 (Upper Intermediate)', color: 'indigo', rankOrder: 4 },
    { code: 'HSK 5', label: 'HSK 5 (Advanced)', color: 'purple', rankOrder: 5 },
    { code: 'HSK 6', label: 'HSK 6 (Proficient)', color: 'rose', rankOrder: 6 },
  ],
  defaultLevel: 'HSK 1',
};

export const CEFR_LEVEL_SYSTEM: DifficultyLevelSystem = {
  id: 'cefr',
  name: 'CEFR',
  levels: [
    { code: 'A1', label: 'A1 (Breakthrough)', color: 'emerald', rankOrder: 1 },
    { code: 'A2', label: 'A2 (Waystage)', color: 'sky', rankOrder: 2 },
    { code: 'B1', label: 'B1 (Threshold)', color: 'amber', rankOrder: 3 },
    { code: 'B2', label: 'B2 (Vantage)', color: 'indigo', rankOrder: 4 },
    { code: 'C1', label: 'C1 (Effective)', color: 'purple', rankOrder: 5 },
    { code: 'C2', label: 'C2 (Mastery)', color: 'rose', rankOrder: 6 },
  ],
  defaultLevel: 'A1',
};

export const TOPIK_LEVEL_SYSTEM: DifficultyLevelSystem = {
  id: 'topik',
  name: 'TOPIK',
  levels: [
    { code: 'TOPIK 1', label: 'TOPIK 1 (Beginner)', color: 'emerald', rankOrder: 1 },
    { code: 'TOPIK 2', label: 'TOPIK 2 (Elementary)', color: 'sky', rankOrder: 2 },
    { code: 'TOPIK 3', label: 'TOPIK 3 (Intermediate I)', color: 'amber', rankOrder: 3 },
    { code: 'TOPIK 4', label: 'TOPIK 4 (Intermediate II)', color: 'indigo', rankOrder: 4 },
    { code: 'TOPIK 5', label: 'TOPIK 5 (Advanced I)', color: 'purple', rankOrder: 5 },
    { code: 'TOPIK 6', label: 'TOPIK 6 (Advanced II)', color: 'rose', rankOrder: 6 },
  ],
  defaultLevel: 'TOPIK 1',
};

export const FREQUENCY_LEVEL_SYSTEM: DifficultyLevelSystem = {
  id: 'frequency',
  name: 'Frequency levels',
  levels: [
    { code: '1', label: 'Level 1 · Beginner (Rank ≤ 1,000)', color: 'emerald', rankOrder: 1 },
    { code: '2', label: 'Level 2 · Elementary (Rank ≤ 2,000)', color: 'sky', rankOrder: 2 },
    { code: '3', label: 'Level 3 · Intermediate (Rank ≤ 4,000)', color: 'amber', rankOrder: 3 },
    { code: '4', label: 'Level 4 · Upper-intermediate (Rank ≤ 8,000)', color: 'orange', rankOrder: 4 },
    { code: '5', label: 'Level 5 · Advanced (Rank ≤ 16,000)', color: 'rose', rankOrder: 5 },
    { code: '6', label: 'Level 6 · Rare (Rank > 16,000)', color: 'purple', rankOrder: 6 },
  ],
  defaultLevel: '1',
};

export const FREQUENCY_LEVEL_SHORT_LABELS: Record<string, string> = {
  '1': 'Beginner',
  '2': 'Elementary',
  '3': 'Intermediate',
  '4': 'Upper-intermediate',
  '5': 'Advanced',
  '6': 'Rare',
};

export const FREQUENCY_LEVEL_RANGES: Record<string, string> = {
  '1': '≤ 1,000',
  '2': '≤ 2,000',
  '3': '≤ 4,000',
  '4': '≤ 8,000',
  '5': '≤ 16,000',
  '6': '> 16,000',
};

export const JLPT_SHORT_LABELS: Record<string, string> = {
  N5: 'Beginner',
  N4: 'Elementary',
  N3: 'Intermediate',
  N2: 'Upper Intermediate',
  N1: 'Advanced',
};

export function rankToFrequencyLevel(rank?: number): string | undefined {
  if (typeof rank !== 'number' || !Number.isFinite(rank) || rank <= 0) {
    return undefined;
  }
  if (rank <= 1000) return '1';
  if (rank <= 2000) return '2';
  if (rank <= 4000) return '3';
  if (rank <= 8000) return '4';
  if (rank <= 16000) return '5';
  return '6';
}

export function rankToJlptLevel(rank?: number): string | undefined {
  if (typeof rank !== 'number' || !Number.isFinite(rank) || rank <= 0) {
    return undefined;
  }
  if (rank <= 1000) return 'N5';
  if (rank <= 2500) return 'N4';
  if (rank <= 5000) return 'N3';
  if (rank <= 10000) return 'N2';
  return 'N1';
}

export function isJapaneseLevelCode(level?: string): boolean {
  if (!level) return false;
  return /^N[1-5]$/i.test(level.trim());
}

export function sanitizeLevelForLanguage(languageId: string, level?: string): string | undefined {
  if (typeof level !== 'string') return undefined;
  const trimmed = level.trim();
  if (!trimmed) return undefined;
  if (
    trimmed === 'No level' ||
    trimmed === 'Not ranked' ||
    trimmed === 'No level list' ||
    trimmed === 'Uncommon' ||
    trimmed === NO_FREQUENCY_DATA_LABEL
  ) {
    return undefined;
  }
  if (languageId !== 'ja' && isJapaneseLevelCode(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function formatFrequencyBandDisplay(band?: string, rank?: number): string {
  if (typeof rank === 'number' && Number.isFinite(rank) && rank > 0) {
    if (!band || band === 'Uncommon' || band === NO_FREQUENCY_DATA_LABEL) {
      if (rank <= 500) return 'Top 500';
      const block = Math.ceil(rank / 500) * 500;
      return `Top ${block.toLocaleString()}`;
    }
    return band;
  }
  if (!band || band === 'Uncommon' || band === NO_FREQUENCY_DATA_LABEL) {
    return NO_FREQUENCY_DATA_LABEL;
  }
  return band;
}

export function getDefaultLevelSystemForLanguage(languageId: string): DifficultyLevelSystem {
  if (languageId === 'ja') return JLPT_LEVEL_SYSTEM;
  if (languageId === 'zh') return HSK_LEVEL_SYSTEM;
  return FREQUENCY_LEVEL_SYSTEM;
}

export interface OfficialLevelSystemInfo {
  system: DifficultyLevelSystem;
  systemName: string;
  hasOfficialList: boolean;
  isApproximateFrequency: boolean;
  unrankedLabel: string;
}

export function detectOfficialLevelSystem(
  languageId: string,
  sampleLevels: string[]
): OfficialLevelSystemInfo {
  const cleaned = Array.from(
    new Set(
      sampleLevels
        .map((l) => sanitizeLevelForLanguage(languageId, l))
        .filter((l): l is string => Boolean(l))
    )
  );

  if (languageId === 'ja') {
    const hasOfficialList = cleaned.length > 0;
    return {
      system: JLPT_LEVEL_SYSTEM,
      systemName: JLPT_LEVEL_SYSTEM.name,
      hasOfficialList,
      isApproximateFrequency: false,
      unrankedLabel: hasOfficialList ? 'Not in JLPT list' : 'No level list',
    };
  }

  if (languageId === 'zh') {
    const hasOfficialList = cleaned.length > 0;
    return {
      system: HSK_LEVEL_SYSTEM,
      systemName: HSK_LEVEL_SYSTEM.name,
      hasOfficialList,
      isApproximateFrequency: false,
      unrankedLabel: hasOfficialList ? 'Not in HSK list' : 'No level list',
    };
  }

  if (cleaned.length > 0) {
    if (cleaned.some((l) => /^[ABC][12]$/i.test(l))) {
      return {
        system: CEFR_LEVEL_SYSTEM,
        systemName: CEFR_LEVEL_SYSTEM.name,
        hasOfficialList: true,
        isApproximateFrequency: false,
        unrankedLabel: 'Not in CEFR list',
      };
    }
    if (cleaned.some((l) => /^TOPIK\s*[1-6]$/i.test(l))) {
      return {
        system: TOPIK_LEVEL_SYSTEM,
        systemName: TOPIK_LEVEL_SYSTEM.name,
        hasOfficialList: true,
        isApproximateFrequency: false,
        unrankedLabel: 'Not in TOPIK list',
      };
    }
    if (cleaned.some((l) => /^HSK\s*[1-9]$/i.test(l))) {
      return {
        system: HSK_LEVEL_SYSTEM,
        systemName: HSK_LEVEL_SYSTEM.name,
        hasOfficialList: true,
        isApproximateFrequency: false,
        unrankedLabel: 'Not in HSK list',
      };
    }
    const sortedCodes = cleaned.slice().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const palette: DifficultyLevelSystem['levels'][number]['color'][] = ['emerald', 'sky', 'amber', 'orange', 'rose', 'purple'];
    const customSystem: DifficultyLevelSystem = {
      id: 'official',
      name: 'Official levels',
      levels: sortedCodes.map((code, idx) => ({
        code,
        label: code,
        color: palette[Math.min(idx, palette.length - 1)],
        rankOrder: idx + 1,
      })),
      defaultLevel: sortedCodes[0],
    };
    return {
      system: customSystem,
      systemName: customSystem.name,
      hasOfficialList: true,
      isApproximateFrequency: false,
      unrankedLabel: 'Not in level list',
    };
  }

  return {
    system: FREQUENCY_LEVEL_SYSTEM,
    systemName: FREQUENCY_LEVEL_SYSTEM.name,
    hasOfficialList: false,
    isApproximateFrequency: true,
    unrankedLabel: UNRANKED_LEVEL_LABEL,
  };
}

export interface LevelBadgePresentation {
  code: string;
  shortLabel: string;
  badgeText: string;
  tier: number;
  pillClass: string;
  underlineClass: string;
  barClass: string;
}

const TIER_STYLES: Record<
  number,
  { pillClass: string; underlineClass: string; barClass: string }
> = {
  1: {
    pillClass:
      'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800',
    underlineClass: 'underline decoration-emerald-500 decoration-2 underline-offset-4',
    barClass: 'bg-emerald-500',
  },
  2: {
    pillClass:
      'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-200 dark:border-sky-800',
    underlineClass: 'underline decoration-sky-500 decoration-2 underline-offset-4',
    barClass: 'bg-sky-500',
  },
  3: {
    pillClass:
      'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800',
    underlineClass: 'underline decoration-amber-500 decoration-2 underline-offset-4',
    barClass: 'bg-amber-500',
  },
  4: {
    pillClass:
      'bg-orange-50 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300 border border-orange-200 dark:border-orange-800',
    underlineClass: 'underline decoration-orange-500 decoration-2 underline-offset-4',
    barClass: 'bg-orange-500',
  },
  5: {
    pillClass:
      'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-800',
    underlineClass: 'underline decoration-rose-500 decoration-2 underline-offset-4',
    barClass: 'bg-rose-500',
  },
  6: {
    pillClass:
      'bg-purple-50 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-200 dark:border-purple-800',
    underlineClass: 'underline decoration-purple-500 decoration-2 underline-offset-4',
    barClass: 'bg-purple-500',
  },
};

export function getTierStyles(tier: number) {
  const safeTier = Math.min(6, Math.max(1, Math.round(tier)));
  return TIER_STYLES[safeTier];
}

export function getLevelTier(languageId: string, level?: string): number {
  const clean = sanitizeLevelForLanguage(languageId, level);
  if (!clean) return 99;
  const upper = clean.toUpperCase();

  if (upper === 'N5') return 1;
  if (upper === 'N4') return 2;
  if (upper === 'N3') return 3;
  if (upper === 'N2') return 4;
  if (upper === 'N1') return 5;

  if (/^[1-6]$/.test(upper)) return Number(upper);

  if (upper === 'A1') return 1;
  if (upper === 'A2') return 2;
  if (upper === 'B1') return 3;
  if (upper === 'B2') return 4;
  if (upper === 'C1') return 5;
  if (upper === 'C2') return 6;

  const hskMatch = /^HSK\s*([1-9])$/i.exec(upper);
  if (hskMatch) return Math.min(6, Number(hskMatch[1]));

  const topikMatch = /^TOPIK\s*([1-6])$/i.exec(upper);
  if (topikMatch) return Number(topikMatch[1]);

  return 3;
}

export function getShortLevelLabel(languageId: string, code: string): string {
  const clean = sanitizeLevelForLanguage(languageId, code) || code;
  const upper = clean.toUpperCase();
  if (upper in JLPT_SHORT_LABELS) return JLPT_SHORT_LABELS[upper];
  if (upper in FREQUENCY_LEVEL_SHORT_LABELS) return FREQUENCY_LEVEL_SHORT_LABELS[upper];
  if (upper === 'A1' || upper === 'HSK 1' || upper === 'TOPIK 1') return 'Beginner';
  if (upper === 'A2' || upper === 'HSK 2' || upper === 'TOPIK 2') return 'Elementary';
  if (upper === 'B1' || upper === 'HSK 3' || upper === 'TOPIK 3') return 'Intermediate';
  if (upper === 'B2' || upper === 'HSK 4' || upper === 'TOPIK 4') return 'Upper Intermediate';
  if (upper === 'C1' || upper === 'HSK 5' || upper === 'TOPIK 5') return 'Advanced';
  if (upper === 'C2' || upper === 'HSK 6' || upper === 'TOPIK 6') return 'Proficient';
  return clean;
}

export function getLevelBadgePresentation(
  languageId: string,
  level?: string
): LevelBadgePresentation | null {
  const clean = sanitizeLevelForLanguage(languageId, level);
  if (!clean) return null;

  const tier = getLevelTier(languageId, clean);
  const styles = getTierStyles(tier <= 6 ? tier : 3);
  const shortLabel = getShortLevelLabel(languageId, clean);

  let badgeText = clean;
  if (/^[1-6]$/.test(clean) && languageId !== 'ja' && languageId !== 'zh') {
    badgeText = `Level ${clean} · ${shortLabel}`;
  } else if (/^N[1-5]$/i.test(clean)) {
    badgeText = `${clean.toUpperCase()} (${shortLabel})`;
  }

  return {
    code: clean,
    shortLabel,
    badgeText,
    tier,
    ...styles,
  };
}

export function getLevelSortOrder(
  languageId: string,
  level?: string,
  frequencyRank?: number
): number {
  const clean = sanitizeLevelForLanguage(languageId, level);
  if (clean) {
    const tier = getLevelTier(languageId, clean);
    if (tier < 99) return tier;
    return 50;
  }
  const freqCode =
    languageId === 'ja'
      ? rankToJlptLevel(frequencyRank)
      : languageId === 'zh'
      ? undefined
      : rankToFrequencyLevel(frequencyRank);
  if (freqCode) {
    return getLevelTier(languageId, freqCode);
  }
  return 999;
}

export function resolveWordLevel(params: {
  languageId: string;
  explicitLevel?: string;
  frequencyRank?: number;
  systemInfo?: OfficialLevelSystemInfo;
}): {
  level?: string;
  source: 'official' | 'frequency' | 'none';
  presentation: LevelBadgePresentation | null;
  missingLabel: string;
  isApproximateFrequency: boolean;
  systemName: string;
} {
  const { languageId, explicitLevel, frequencyRank, systemInfo } = params;
  const effectiveSystem =
    systemInfo || detectOfficialLevelSystem(languageId, []);
  const cleanExplicit = sanitizeLevelForLanguage(languageId, explicitLevel);

  if (languageId === 'zh') {
    const presentation = getLevelBadgePresentation('zh', cleanExplicit);
    return {
      level: cleanExplicit,
      source: cleanExplicit ? 'official' : 'none',
      presentation,
      missingLabel: effectiveSystem.unrankedLabel,
      isApproximateFrequency: false,
      systemName: effectiveSystem.systemName,
    };
  }

  if (languageId === 'ja') {
    const presentation = getLevelBadgePresentation('ja', cleanExplicit);
    return {
      level: cleanExplicit,
      source: cleanExplicit ? 'official' : 'none',
      presentation,
      missingLabel: effectiveSystem.unrankedLabel,
      isApproximateFrequency: false,
      systemName: effectiveSystem.systemName,
    };
  }

  // Non-ja, non-zh languages:
  // If an official list is installed, prefer explicit level from that list.
  if (effectiveSystem.hasOfficialList) {
    const presentation = getLevelBadgePresentation(languageId, cleanExplicit);
    return {
      level: cleanExplicit,
      source: cleanExplicit ? 'official' : 'none',
      presentation,
      missingLabel: effectiveSystem.unrankedLabel,
      isApproximateFrequency: false,
      systemName: effectiveSystem.systemName,
    };
  }

  // Default for other languages: Frequency levels derived from frequencyRank
  const freqLevel = rankToFrequencyLevel(frequencyRank);
  const resolved = freqLevel || cleanExplicit;
  const source: 'official' | 'frequency' | 'none' = freqLevel
    ? 'frequency'
    : cleanExplicit
    ? 'official'
    : 'none';
  return {
    level: resolved,
    source,
    presentation: getLevelBadgePresentation(languageId, resolved),
    missingLabel: UNRANKED_LEVEL_LABEL,
    isApproximateFrequency: true,
    systemName: FREQUENCY_LEVEL_SYSTEM.name,
  };
}

export interface TextDifficultyEstimate {
  label: string;
  levelCode?: string;
  shortLabel?: string;
  coveredPercent: number;
  hasData: boolean;
}

export function formatReadingLevelEstimate(
  languageId: string,
  levelCode: string
): string {
  const clean = sanitizeLevelForLanguage(languageId, levelCode) || levelCode;
  const shortLabel = getShortLevelLabel(languageId, clean);
  if (/^[1-6]$/.test(clean) || /^N[1-5]$/i.test(clean)) {
    return `Reading level: ${shortLabel} (${clean.toUpperCase()})`;
  }
  return `Reading level: ${clean} (${shortLabel})`;
}

export function computeTextDifficultyEstimate(params: {
  languageId: string;
  levelCounts: Record<string, number>;
  totalUniqueWords: number;
  unrankedCount: number;
  hasInstalledData: boolean;
  systemInfo: OfficialLevelSystemInfo;
}): TextDifficultyEstimate {
  const {
    languageId,
    levelCounts,
    totalUniqueWords,
    unrankedCount,
    hasInstalledData,
    systemInfo,
  } = params;

  if (!hasInstalledData) {
    return {
      label: INSTALL_PACK_FOR_DIFFICULTY_LABEL,
      coveredPercent: 0,
      hasData: false,
    };
  }

  if (totalUniqueWords <= 0) {
    return {
      label: `Reading level: ${systemInfo.unrankedLabel}`,
      coveredPercent: 0,
      hasData: true,
    };
  }

  const orderedLevels = systemInfo.system.levels
    .slice()
    .sort((a, b) => a.rankOrder - b.rankOrder);

  const rankedTotal = Math.max(0, totalUniqueWords - unrankedCount);
  if (rankedTotal === 0) {
    return {
      label: `Reading level: ${systemInfo.unrankedLabel}`,
      coveredPercent: 0,
      hasData: true,
    };
  }

  let cumulative = 0;
  for (const lvl of orderedLevels) {
    cumulative += levelCounts[lvl.code] || 0;
    const share = cumulative / totalUniqueWords;
    if (share >= 0.9) {
      return {
        label: formatReadingLevelEstimate(languageId, lvl.code),
        levelCode: lvl.code,
        shortLabel: getShortLevelLabel(languageId, lvl.code),
        coveredPercent: Math.round(share * 100),
        hasData: true,
      };
    }
  }

  // Fallback when >10% of words are unranked: pick the highest populated level (or hardest level)
  const hardestLevel = orderedLevels[orderedLevels.length - 1];
  if (hardestLevel) {
    return {
      label: formatReadingLevelEstimate(languageId, hardestLevel.code),
      levelCode: hardestLevel.code,
      shortLabel: getShortLevelLabel(languageId, hardestLevel.code),
      coveredPercent: Math.round((cumulative / totalUniqueWords) * 100),
      hasData: true,
    };
  }

  return {
    label: `Reading level: ${systemInfo.unrankedLabel}`,
    coveredPercent: 0,
    hasData: true,
  };
}

// ---------------------------------------------------------------------------
// Async DB Inspection & On-the-Fly Card/Document Level Computation
// ---------------------------------------------------------------------------

export interface LanguageLevelState {
  languageId: string;
  systemInfo: OfficialLevelSystemInfo;
  hasInstalledData: boolean;
  hasLevelList: boolean;
}

const LANGUAGE_STATE_TTL_MS = 3000;
const languageStateCache = new Map<string, { value: LanguageLevelState; expiresAt: number }>();

export function invalidateLanguageLevelStateCache(languageId?: string): void {
  if (languageId) {
    languageStateCache.delete(languageId);
  } else {
    languageStateCache.clear();
  }
}

export async function getLanguageLevelState(languageId: string): Promise<LanguageLevelState> {
  const now = Date.now();
  const cached = languageStateCache.get(languageId);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  let sampleLevels: string[] = [];
  let hasDictData = false;
  let hasFreqData = false;
  let hasKanjiData = false;

  try {
    const levelRows = await db.jmdictEntries
      .where('languageCode')
      .equals(languageId)
      .filter(
        (r) =>
          !r.kinds?.includes('sentences') &&
          Boolean(sanitizeLevelForLanguage(languageId, r.jlptLevel))
      )
      .limit(25)
      .toArray();

    sampleLevels = levelRows
      .map((r) => sanitizeLevelForLanguage(languageId, r.jlptLevel))
      .filter((l): l is string => Boolean(l));

    if (sampleLevels.length > 0) {
      hasDictData = true;
    } else {
      const anyRankedDict = await db.jmdictEntries
        .where('languageCode')
        .equals(languageId)
        .filter(
          (r) =>
            !r.kinds?.includes('sentences') &&
            ((typeof r.frequencyRank === 'number' && r.frequencyRank > 0) ||
              (languageId === 'ja' && Boolean(r.priorityTags && r.priorityTags.length > 0)))
        )
        .first();
      hasDictData = Boolean(anyRankedDict);
    }

    const anyFreq = await db.frequencyEntries
      .where('languageCode')
      .equals(languageId)
      .first();
    hasFreqData = Boolean(anyFreq);

    if (languageId === 'ja') {
      const anyKanji = await db.kanjiEntries.limit(1).first();
      hasKanjiData = Boolean(anyKanji);
    }
  } catch {
    // Fallback cleanly in non-DB environments
  }

  const systemInfo = detectOfficialLevelSystem(languageId, sampleLevels);
  const hasInstalledData =
    languageId === 'zh'
      ? sampleLevels.length > 0 || hasDictData || hasFreqData
      : hasDictData || hasFreqData || hasKanjiData;

  const value: LanguageLevelState = {
    languageId,
    systemInfo,
    hasInstalledData,
    hasLevelList: sampleLevels.length > 0,
  };
  languageStateCache.set(languageId, { value, expiresAt: now + LANGUAGE_STATE_TTL_MS });
  return value;
}

export interface ResolvedCardLevel {
  cardId: string;
  languageId: string;
  level?: string;
  frequencyRank?: number;
  frequencyBand: string;
  presentation: LevelBadgePresentation | null;
  systemName: string;
  isApproximateFrequency: boolean;
  missingLabel: string;
}

export async function resolveLevelsForCards(
  cards: CardItem[]
): Promise<Map<string, ResolvedCardLevel>> {
  const result = new Map<string, ResolvedCardLevel>();
  if (cards.length === 0) return result;

  const byLang = new Map<string, CardItem[]>();
  for (const card of cards) {
    const langId = card.languageId || 'ja';
    const list = byLang.get(langId) || [];
    list.push(card);
    byLang.set(langId, list);
  }

  for (const [langId, langCards] of byLang.entries()) {
    const langState = await getLanguageLevelState(langId);
    const { systemInfo } = langState;

    const termsToLookup = new Set<string>();
    const cardsNeedingLookup: CardItem[] = [];

    for (const card of langCards) {
      const cleanCardLevel = sanitizeLevelForLanguage(langId, card.level);
      const parsedBandRank =
        typeof card.frequencyBand === 'string' && /^#\d+$/.test(card.frequencyBand.trim())
          ? Number(card.frequencyBand.trim().slice(1))
          : undefined;
      const hasRank = typeof parsedBandRank === 'number' && parsedBandRank > 0;
      const needsLevel =
        !cleanCardLevel ||
        (langId !== 'ja' && langId !== 'zh' && !systemInfo.hasOfficialList && !hasRank);
      const needsRank = !hasRank;

      if (needsLevel || needsRank) {
        cardsNeedingLookup.push(card);
        if (card.word) termsToLookup.add(card.word);
        if (card.lemma) termsToLookup.add(card.lemma);
      }
    }

    const rankByNorm = new Map<string, number>();
    const dictMetaByNorm = new Map<string, { level?: string; rank?: number; band?: string }>();

    if (cardsNeedingLookup.length > 0 && termsToLookup.size > 0) {
      const rawTerms = Array.from(termsToLookup);
      const normKeys = Array.from(
        new Set(rawTerms.map((t) => normalizeLookupKey(t, langId)).filter(Boolean))
      );

      // 1. Standalone frequency table lookup
      try {
        if (normKeys.length > 0) {
          const ids = normKeys.map((k) => `${langId}:${k}`);
          const freqRows = await db.frequencyEntries.bulkGet(ids);
          for (let i = 0; i < normKeys.length; i++) {
            const row = freqRows[i];
            if (row && typeof row.rank === 'number' && row.rank > 0) {
              const prev = rankByNorm.get(normKeys[i]);
              if (prev === undefined || row.rank < prev) {
                rankByNorm.set(normKeys[i], row.rank);
              }
            }
          }
        }
      } catch {
        // Ignore DB lookup errors
      }

      // 2. Installed dictionary lookup
      try {
        const forms = collectNormalizedForms(rawTerms, langId);
        if (forms.length > 0) {
          const rows: JmdictEntryItem[] = await db.jmdictEntries
            .where('forms')
            .anyOf(forms)
            .filter((r) => (r.languageCode || 'ja') === langId && !r.kinds?.includes('sentences'))
            .toArray();

          for (const r of rows) {
            const lvl = sanitizeLevelForLanguage(langId, r.jlptLevel);
            const rRank =
              typeof r.frequencyRank === 'number' && r.frequencyRank > 0
                ? r.frequencyRank
                : undefined;
            const keys = new Set<string>();
            const pKey = normalizeLookupKey(r.primaryWord, langId);
            if (pKey) keys.add(pKey);
            for (const f of r.forms || []) {
              const fk = normalizeLookupKey(f, langId);
              if (fk) keys.add(fk);
            }
            for (const k of keys) {
              const prev = dictMetaByNorm.get(k);
              if (!prev) {
                dictMetaByNorm.set(k, { level: lvl, rank: rRank, band: r.frequencyBand });
              } else {
                dictMetaByNorm.set(k, {
                  level: prev.level || lvl,
                  rank:
                    prev.rank && rRank
                      ? Math.min(prev.rank, rRank)
                      : prev.rank || rRank,
                  band: prev.band || r.frequencyBand,
                });
              }
            }
          }
        }
      } catch {
        // Ignore DB lookup errors
      }
    }

    for (const card of langCards) {
      const kWord = normalizeLookupKey(card.word, langId);
      const kLemma = card.lemma ? normalizeLookupKey(card.lemma, langId) : '';
      const dictMeta = dictMetaByNorm.get(kLemma) || dictMetaByNorm.get(kWord);
      const tableRank =
        (kLemma ? rankByNorm.get(kLemma) : undefined) ?? rankByNorm.get(kWord);

      const parsedBandRank =
        typeof card.frequencyBand === 'string' && /^#\d+$/.test(card.frequencyBand.trim())
          ? Number(card.frequencyBand.trim().slice(1))
          : undefined;
      const candidateRanks = [parsedBandRank, dictMeta?.rank, tableRank].filter(
        (r): r is number => typeof r === 'number' && Number.isFinite(r) && r > 0
      );
      const resolvedRank =
        candidateRanks.length > 0 ? Math.min(...candidateRanks) : undefined;

      const cleanStoredLevel = sanitizeLevelForLanguage(langId, card.level);
      let effectiveExplicitLevel = cleanStoredLevel || dictMeta?.level;

      // For ja sample fallback if DB has nothing yet
      if (langId === 'ja' && !effectiveExplicitLevel) {
        const sample = JAPANESE_DICTIONARY_SAMPLE.find(
          (s) => s.word === card.lemma || s.word === card.word
        );
        if (sample?.level) effectiveExplicitLevel = sample.level;
      }

      // Compute level on the fly using card's own languageId system
      let finalLevel = effectiveExplicitLevel;
      let sourceIsFreq = false;

      if (langId === 'ja') {
        if (!finalLevel && resolvedRank) {
          finalLevel = rankToJlptLevel(resolvedRank);
        }
      } else if (langId === 'zh') {
        // HSK comes strictly from explicit level column
        finalLevel = effectiveExplicitLevel;
      } else if (systemInfo.hasOfficialList) {
        finalLevel = dictMeta?.level || cleanStoredLevel;
      } else {
        // Frequency levels: derive from frequencyRank; only keep explicit non-JLPT card level if no rank
        const freqLvl = rankToFrequencyLevel(resolvedRank);
        if (freqLvl) {
          finalLevel = freqLvl;
          sourceIsFreq = true;
        } else {
          finalLevel = cleanStoredLevel;
        }
      }

      const presentation = getLevelBadgePresentation(langId, finalLevel);
      const band = formatFrequencyBandDisplay(
        card.frequencyBand || dictMeta?.band,
        resolvedRank
      );

      result.set(card.id, {
        cardId: card.id,
        languageId: langId,
        level: finalLevel,
        frequencyRank: resolvedRank,
        frequencyBand: band,
        presentation,
        systemName: systemInfo.systemName,
        isApproximateFrequency:
          langId !== 'ja' && langId !== 'zh' && (!systemInfo.hasOfficialList || sourceIsFreq),
        missingLabel: systemInfo.unrankedLabel,
      });
    }
  }

  return result;
}

export interface DocumentReadingEstimateResult extends TextDifficultyEstimate {
  languageId: string;
  systemName: string;
  isApproximateFrequency: boolean;
}

export async function estimateDocumentReadingLevel(
  doc: Pick<DocumentItem, 'content' | 'languageId'>
): Promise<DocumentReadingEstimateResult> {
  const langId = doc.languageId || 'ja';
  const langState = await getLanguageLevelState(langId);
  const { systemInfo, hasInstalledData } = langState;

  if (!hasInstalledData) {
    return {
      languageId: langId,
      systemName: systemInfo.systemName,
      isApproximateFrequency: systemInfo.isApproximateFrequency,
      label: INSTALL_PACK_FOR_DIFFICULTY_LABEL,
      coveredPercent: 0,
      hasData: false,
    };
  }

  const { getLanguagePack } = await import('../packs/registry');
  const pack = getLanguagePack(langId);
  const sampleText = doc.content.slice(0, 3500);
  const tokens = await pack.tokenize(sampleText);

  const uniqueKeys: string[] = [];
  const seenKeys = new Set<string>();
  const keyToTerm = new Map<string, string>();
  const termForms = new Set<string>();

  for (const tok of tokens) {
    if (tok.isPunctuation || !tok.isWord || /^\s*$/.test(tok.surface) || /^\d+$/.test(tok.surface)) continue;
    const base = tok.baseForm || tok.surface;
    const k = normalizeLookupKey(base, langId);
    if (!k || seenKeys.has(k)) continue;
    seenKeys.add(k);
    uniqueKeys.push(k);
    keyToTerm.set(k, base);
    termForms.add(base);
    if (tok.surface !== base) termForms.add(tok.surface);
  }

  if (uniqueKeys.length === 0) {
    return {
      languageId: langId,
      systemName: systemInfo.systemName,
      isApproximateFrequency: systemInfo.isApproximateFrequency,
      label: `Reading level: ${systemInfo.unrankedLabel}`,
      coveredPercent: 0,
      hasData: true,
    };
  }

  const rankByKey = new Map<string, number>();
  const levelByKey = new Map<string, string>();

  try {
    const freqIds = uniqueKeys.map((k) => `${langId}:${k}`);
    const freqRows = await db.frequencyEntries.bulkGet(freqIds);
    for (let i = 0; i < uniqueKeys.length; i++) {
      const row = freqRows[i];
      if (row && typeof row.rank === 'number' && row.rank > 0) {
        rankByKey.set(uniqueKeys[i], row.rank);
      }
    }
  } catch {
    // Ignore DB errors
  }

  try {
    const forms = collectNormalizedForms(Array.from(termForms), langId);
    if (forms.length > 0) {
      const rows = await db.jmdictEntries
        .where('forms')
        .anyOf(forms)
        .filter((r) => (r.languageCode || 'ja') === langId && !r.kinds?.includes('sentences'))
        .toArray();
      for (const r of rows) {
        const lvl = sanitizeLevelForLanguage(langId, r.jlptLevel);
        const rank =
          typeof r.frequencyRank === 'number' && r.frequencyRank > 0
            ? r.frequencyRank
            : undefined;
        const pKey = normalizeLookupKey(r.primaryWord, langId);
        if (pKey && seenKeys.has(pKey)) {
          if (lvl && !levelByKey.has(pKey)) levelByKey.set(pKey, lvl);
          if (rank && (!rankByKey.has(pKey) || rank < (rankByKey.get(pKey) || Infinity))) {
            rankByKey.set(pKey, rank);
          }
        }
        for (const f of r.forms || []) {
          const fk = normalizeLookupKey(f, langId);
          if (fk && seenKeys.has(fk)) {
            if (lvl && !levelByKey.has(fk)) levelByKey.set(fk, lvl);
            if (rank && (!rankByKey.has(fk) || rank < (rankByKey.get(fk) || Infinity))) {
              rankByKey.set(fk, rank);
            }
          }
        }
      }
    }
  } catch {
    // Ignore DB errors
  }

  // Fallback to language's own starter/sample data ONLY when needed (strictly matching langId)
  if (langId === 'ja') {
    for (const s of JAPANESE_DICTIONARY_SAMPLE) {
      const sk = normalizeLookupKey(s.word, 'ja');
      if (sk && seenKeys.has(sk)) {
        if (s.level && !levelByKey.has(sk)) levelByKey.set(sk, s.level);
        if (s.frequencyRank && !rankByKey.has(sk)) rankByKey.set(sk, s.frequencyRank);
      }
    }
  } else {
    for (const s of STARTER_LEXICONS[langId] || []) {
      const sk = normalizeLookupKey(s.word, langId);
      if (sk && seenKeys.has(sk)) {
        const cleanLvl = sanitizeLevelForLanguage(langId, s.level);
        if (cleanLvl && !levelByKey.has(sk)) levelByKey.set(sk, cleanLvl);
        if (s.frequencyRank && !rankByKey.has(sk)) rankByKey.set(sk, s.frequencyRank);
      }
    }
  }

  const levelCounts: Record<string, number> = {};
  for (const lvl of systemInfo.system.levels) {
    levelCounts[lvl.code] = 0;
  }
  let unrankedCount = 0;

  for (const k of uniqueKeys) {
    const resolved = resolveWordLevel({
      languageId: langId,
      explicitLevel:
        levelByKey.get(k) ||
        (langId === 'ja' ? rankToJlptLevel(rankByKey.get(k)) : undefined),
      frequencyRank: rankByKey.get(k),
      systemInfo,
    });
    if (resolved.level && levelCounts[resolved.level] !== undefined) {
      levelCounts[resolved.level]++;
    } else if (resolved.level) {
      levelCounts[resolved.level] = (levelCounts[resolved.level] || 0) + 1;
    } else {
      unrankedCount++;
    }
  }

  const estimate = computeTextDifficultyEstimate({
    languageId: langId,
    levelCounts,
    totalUniqueWords: uniqueKeys.length,
    unrankedCount,
    hasInstalledData,
    systemInfo,
  });

  return {
    ...estimate,
    languageId: langId,
    systemName: systemInfo.systemName,
    isApproximateFrequency: systemInfo.isApproximateFrequency,
  };
}
