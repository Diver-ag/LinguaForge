import React, { useState, useEffect, useMemo } from 'react';
import type { LanguagePack, Token } from '../../core/languagePack';
import { db, type WordStatusType } from '../../db/db';
import { useAppStore } from '../../store/useAppStore';
import { JAPANESE_DICTIONARY_SAMPLE } from '../../packs/japanese/dictionaryData';
import { STARTER_LEXICONS } from '../../packs/starterData';
import { deriveBandFromRank, deriveFrequencyInfo } from '../../packs/japanese/jmdictFrequency';
import { getKanjiStatsForText } from '../../packs/japanese/kanjiLookup';
import { collectNormalizedForms, normalizeLookupKey } from '../../core/textNormalize';
import {
  FREQUENCY_LEVEL_DISCLAIMER,
  NO_FREQUENCY_DATA_LABEL,
  computeTextDifficultyEstimate,
  formatFrequencyBandDisplay,
  getLanguageLevelState,
  getLevelBadgePresentation,
  getShortLevelLabel,
  rankToJlptLevel,
  resolveWordLevel,
  sanitizeLevelForLanguage,
  type LanguageLevelState,
} from '../../core/levelSystems';
import {
  X,
  PieChart,
  Award,
  CheckCircle2,
  Sparkles,
  ArrowRight,
  BarChart3,
  TrendingUp,
  Filter,
} from 'lucide-react';

interface TextStatsModalProps {
  tokens: Token[];
  pack: LanguagePack;
  documentTitle: string;
  onClose: () => void;
  onSelectWord: (token: Token) => void;
}

interface WordMeta {
  levelCode?: string;
  levelLabel: string;
  frequencyBand: string;
  priorityBadge?: string;
  reading?: string;
  gloss?: string;
}

export const TextStatsModal: React.FC<TextStatsModalProps> = ({
  tokens,
  pack,
  documentTitle,
  onClose,
  onSelectWord,
}) => {
  const { wordStatuses, setWordStatus, showLevelsByLang } = useAppStore();
  const isJapanese = pack.id === 'ja';
  const showLevels = showLevelsByLang[pack.id] !== false;

  const [activeTab, setActiveTab] = useState<'overview' | 'level' | 'frequency' | 'kanji'>('overview');
  const [selectedLevelFilter, setSelectedLevelFilter] = useState<string>('all');
  const [wordMetaMap, setWordMetaMap] = useState<Record<string, WordMeta>>({});
  const [langLevelState, setLangLevelState] = useState<LanguageLevelState | null>(null);
  const [kanjiStats, setKanjiStats] = useState<{
    totalUnique: number;
    counts: Record<'N5' | 'N4' | 'N3' | 'N2' | 'N1' | 'unlisted', number>;
    kanjiByLevel: Record<'N5' | 'N4' | 'N3' | 'N2' | 'N1' | 'unlisted', string[]>;
    unlisted: string[];
  }>({
    totalUnique: 0,
    counts: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unlisted: 0 },
    kanjiByLevel: { N5: [], N4: [], N3: [], N2: [], N1: [], unlisted: [] },
    unlisted: [],
  });

  // Reset kanji tab or level filter when language changes
  useEffect(() => {
    if (!isJapanese && activeTab === 'kanji') {
      setActiveTab('overview');
    }
    if (!showLevels && activeTab === 'level') {
      setActiveTab('overview');
    }
  }, [isJapanese, showLevels, activeTab]);

  useEffect(() => {
    setSelectedLevelFilter('all');
  }, [pack.id]);

  // Load Kanji stats strictly for Japanese
  useEffect(() => {
    if (!isJapanese) {
      setKanjiStats({
        totalUnique: 0,
        counts: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unlisted: 0 },
        kanjiByLevel: { N5: [], N4: [], N3: [], N2: [], N1: [], unlisted: [] },
        unlisted: [],
      });
      return;
    }
    let isCancelled = false;
    async function loadKanji() {
      const fullText = tokens.map((t) => t.surface).join('');
      const res = await getKanjiStatsForText(fullText);
      if (!isCancelled) {
        setKanjiStats(res);
      }
    }
    loadKanji();
    return () => {
      isCancelled = true;
    };
  }, [tokens, isJapanese]);

  // Extract unique word tokens
  const uniqueWords = useMemo(() => {
    const wordTokens = tokens.filter((t) => t.isWord && t.surface.trim().length > 0);
    const uniqueMap = new Map<string, Token>();
    for (const t of wordTokens) {
      const key = t.baseForm || t.surface;
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, t);
      }
    }
    return Array.from(uniqueMap.values());
  }, [tokens]);

  // Load language-specific level & frequency metadata from IndexedDB (strictly scoped to pack.id)
  useEffect(() => {
    let isCancelled = false;

    async function loadMeta() {
      const state = await getLanguageLevelState(pack.id);
      if (isCancelled) return;
      setLangLevelState(state);

      const uniqueTerms = Array.from(
        new Set(uniqueWords.flatMap((t) => [t.baseForm || t.surface, t.surface]).filter(Boolean))
      );
      if (uniqueTerms.length === 0) {
        setWordMetaMap({});
        return;
      }

      const metaMap: Record<string, WordMeta> = {};
      const normKeys = Array.from(
        new Set(uniqueTerms.map((term) => normalizeLookupKey(term, pack.id)).filter(Boolean))
      );

      const rankByNorm = new Map<string, number>();
      const dictByNorm = new Map<string, any>();

      try {
        if (normKeys.length > 0) {
          const freqIds = normKeys.map((k) => `${pack.id}:${k}`);
          const freqRows = await db.frequencyEntries.bulkGet(freqIds);
          for (let i = 0; i < normKeys.length; i++) {
            const row = freqRows[i];
            if (row && typeof row.rank === 'number' && row.rank > 0) {
              rankByNorm.set(normKeys[i], row.rank);
            }
          }
        }
      } catch {
        // ignore DB errors
      }

      try {
        const forms = collectNormalizedForms(uniqueTerms, pack.id);
        if (forms.length > 0) {
          const dbEntries = await db.jmdictEntries
            .where('forms')
            .anyOf(forms)
            .filter(
              (r) => (r.languageCode || 'ja') === pack.id && !r.kinds?.includes('sentences')
            )
            .toArray();

          for (const entry of dbEntries) {
            const candidateTerms = [entry.primaryWord, ...(entry.forms || [])];
            for (const f of candidateTerms) {
              const nk = normalizeLookupKey(f, pack.id);
              if (!nk) continue;
              const prev = dictByNorm.get(nk);
              if (!prev) {
                dictByNorm.set(nk, entry);
              } else {
                const prevScore = prev.priorityScore || 0;
                const nextScore = entry.priorityScore || 0;
                const prevHasLvl = Boolean(sanitizeLevelForLanguage(pack.id, prev.jlptLevel));
                const nextHasLvl = Boolean(sanitizeLevelForLanguage(pack.id, entry.jlptLevel));
                if ((!prevHasLvl && nextHasLvl) || (prevHasLvl === nextHasLvl && nextScore > prevScore)) {
                  dictByNorm.set(nk, entry);
                }
              }
            }
          }
        }
      } catch (err) {
        console.warn('Failed to load word metadata for stats:', err);
      }

      for (const t of uniqueWords) {
        const key = t.baseForm || t.surface;
        const normKey = normalizeLookupKey(key, pack.id);
        const normSurface = normalizeLookupKey(t.surface, pack.id);
        const entry = dictByNorm.get(normKey) || dictByNorm.get(normSurface);

        let explicitLevel = sanitizeLevelForLanguage(pack.id, entry?.jlptLevel);
        let rank: number | undefined =
          typeof entry?.frequencyRank === 'number' && entry.frequencyRank > 0
            ? entry.frequencyRank
            : rankByNorm.get(normKey) ?? rankByNorm.get(normSurface);

        let freqBand: string | undefined = entry?.frequencyBand;
        let pBadge: string | undefined = undefined;
        let reading = t.reading;
        let gloss: string | undefined = entry?.senses?.[0]?.glosses?.[0];

        if (entry?.priorityTags && entry.priorityTags.length > 0) {
          const derived = deriveFrequencyInfo(entry.priorityTags, rank);
          if (!freqBand || freqBand === 'Uncommon') freqBand = derived.frequencyBand;
          if (!rank && derived.frequencyRank) rank = derived.frequencyRank;
          if (derived.priorityBadge !== NO_FREQUENCY_DATA_LABEL) {
            pBadge = derived.priorityBadge;
          }
        }

        if (!reading && entry) {
          reading = entry.primaryReading || entry.kana?.[0]?.text;
        }

        // Strict per-language fallback only (never fall back to Japanese sample for non-ja texts)
        if (!entry) {
          if (pack.id === 'ja') {
            const sample = JAPANESE_DICTIONARY_SAMPLE.find(
              (s) => s.word === key || s.word === t.surface || s.readings.includes(key)
            );
            if (sample) {
              explicitLevel = sanitizeLevelForLanguage('ja', sample.level);
              if (!rank && sample.frequencyRank) rank = sample.frequencyRank;
              if (sample.priorityTags) {
                const derived = deriveFrequencyInfo(sample.priorityTags, rank);
                freqBand = derived.frequencyBand;
                pBadge = derived.priorityBadge;
              }
              reading = reading || sample.readings[0];
              gloss = gloss || sample.meanings[0];
            }
          } else {
            const starterList = STARTER_LEXICONS[pack.id] || [];
            const sample = starterList.find(
              (s) =>
                normalizeLookupKey(s.word, pack.id) === normKey ||
                normalizeLookupKey(s.word, pack.id) === normSurface
            );
            if (sample) {
              explicitLevel = sanitizeLevelForLanguage(pack.id, sample.level);
              if (!rank && sample.frequencyRank) rank = sample.frequencyRank;
              reading = reading || sample.readings?.[0];
              gloss = gloss || sample.meanings?.[0];
            }
          }
        }

        if (pack.id === 'ja' && !explicitLevel && rank) {
          explicitLevel = rankToJlptLevel(rank);
        }

        const resolvedLvl = resolveWordLevel({
          languageId: pack.id,
          explicitLevel,
          frequencyRank: rank,
          systemInfo: state.systemInfo,
        });

        const resolvedBand =
          rank && rank > 0
            ? deriveBandFromRank(rank)
            : formatFrequencyBandDisplay(freqBand, rank);

        metaMap[key] = {
          levelCode: resolvedLvl.level,
          levelLabel: resolvedLvl.level || state.systemInfo.unrankedLabel,
          frequencyBand: resolvedBand,
          priorityBadge: pBadge,
          reading,
          gloss,
        };
      }

      if (!isCancelled) {
        setWordMetaMap(metaMap);
      }
    }

    loadMeta();
    return () => {
      isCancelled = true;
    };
  }, [uniqueWords, pack.id]);

  const effectiveSystemInfo = useMemo(() => {
    return (
      langLevelState?.systemInfo || {
        system: pack.levelSystem,
        systemName: pack.levelSystem.name,
        hasOfficialList: pack.id === 'ja',
        isApproximateFrequency: pack.id !== 'ja' && pack.id !== 'zh',
        unrankedLabel: pack.id === 'ja' ? 'No level' : pack.id === 'zh' ? 'No level list' : 'Not ranked',
      }
    );
  }, [langLevelState, pack]);

  const orderedLevels = useMemo(
    () =>
      effectiveSystemInfo.system.levels
        .slice()
        .sort((a, b) => a.rankOrder - b.rankOrder),
    [effectiveSystemInfo]
  );

  // Aggregate statistics
  const stats = useMemo(() => {
    let knownCount = 0;
    let learningCount = 0;
    let newCount = 0;

    const levelCounts: Record<string, number> = {};
    for (const lvl of orderedLevels) {
      levelCounts[lvl.code] = 0;
    }
    const unrankedKey = effectiveSystemInfo.unrankedLabel;
    levelCounts[unrankedKey] = 0;
    let unrankedCount = 0;

    const freqCounts: Record<string, number> = {
      'Top 500': 0,
      'Top 1,000': 0,
      'Top 2,500': 0,
      'Top 5,000': 0,
      'Top 10,000+': 0,
      [NO_FREQUENCY_DATA_LABEL]: 0,
    };

    const unknownList: { token: Token; meta: WordMeta }[] = [];

    for (const t of uniqueWords) {
      const key = t.baseForm || t.surface;
      const status: WordStatusType = wordStatuses[key] || 'new';
      const meta: WordMeta = wordMetaMap[key] || {
        levelCode: undefined,
        levelLabel: unrankedKey,
        frequencyBand: NO_FREQUENCY_DATA_LABEL,
        reading: t.reading,
      };

      if (status === 'known') {
        knownCount++;
      } else if (status === 'learning') {
        learningCount++;
        unknownList.push({ token: t, meta });
      } else {
        newCount++;
        unknownList.push({ token: t, meta });
      }

      if (meta.levelCode && levelCounts[meta.levelCode] !== undefined) {
        levelCounts[meta.levelCode]++;
      } else if (meta.levelCode) {
        levelCounts[meta.levelCode] = (levelCounts[meta.levelCode] || 0) + 1;
      } else {
        levelCounts[unrankedKey]++;
        unrankedCount++;
      }

      const band = meta.frequencyBand;
      if (band === 'Top 500') {
        freqCounts['Top 500']++;
      } else if (band === 'Top 1,000' || band === 'Top 1000') {
        freqCounts['Top 1,000']++;
      } else if (band === 'Top 2,000' || band === 'Top 2,500' || band === 'Top 3,000') {
        freqCounts['Top 2,500']++;
      } else if (
        band === 'Top 3,500' ||
        band === 'Top 4,000' ||
        band === 'Top 4,500' ||
        band === 'Top 5,000' ||
        band === 'Core Vocab' ||
        band === 'Common'
      ) {
        freqCounts['Top 5,000']++;
      } else if (band.startsWith('Top ')) {
        freqCounts['Top 10,000+']++;
      } else {
        freqCounts[NO_FREQUENCY_DATA_LABEL]++;
      }
    }

    const totalUnique = uniqueWords.length;
    const knownPercent = totalUnique > 0 ? Math.round((knownCount / totalUnique) * 100) : 0;
    const learningPercent = totalUnique > 0 ? Math.round((learningCount / totalUnique) * 100) : 0;

    const difficultyEstimate = computeTextDifficultyEstimate({
      languageId: pack.id,
      levelCounts,
      totalUniqueWords: totalUnique,
      unrankedCount,
      hasInstalledData: langLevelState?.hasInstalledData ?? false,
      systemInfo: effectiveSystemInfo,
    });

    return {
      totalTokens: tokens.length,
      totalWords: tokens.filter((t) => t.isWord).length,
      totalUnique,
      knownCount,
      learningCount,
      newCount,
      knownPercent,
      learningPercent,
      levelCounts,
      unrankedKey,
      freqCounts,
      difficultyEstimate,
      unknownList,
    };
  }, [uniqueWords, tokens, wordStatuses, wordMetaMap, orderedLevels, effectiveSystemInfo, pack.id, langLevelState]);

  const filteredUnknownList = useMemo(() => {
    if (selectedLevelFilter === 'all') return stats.unknownList;
    return stats.unknownList.filter((item) => item.meta.levelLabel === selectedLevelFilter);
  }, [stats.unknownList, selectedLevelFilter]);

  const freqColors: Record<string, string> = {
    'Top 500': 'bg-emerald-500',
    'Top 1,000': 'bg-teal-500',
    'Top 2,500': 'bg-indigo-500',
    'Top 5,000': 'bg-purple-500',
    'Top 10,000+': 'bg-amber-500',
    [NO_FREQUENCY_DATA_LABEL]: 'bg-slate-400 dark:bg-slate-600',
  };

  const levelTabLabel = `${effectiveSystemInfo.systemName} Breakdown`;
  const levelFilterOptions = useMemo(() => {
    const base = orderedLevels.map((l) => l.code);
    base.push(stats.unrankedKey);
    return ['all', ...base];
  }, [orderedLevels, stats.unrankedKey]);

  const formatFilterChipText = (code: string) => {
    if (code === 'all') return 'All';
    if (code === stats.unrankedKey) return code;
    if (/^[1-6]$/.test(code) && !isJapanese && pack.id !== 'zh') {
      return `${code} (${getShortLevelLabel(pack.id, code)})`;
    }
    return code;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden my-6 animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-800/40 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-indigo-100 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 rounded-xl">
              <PieChart className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900 dark:text-white text-base">
                Text Comprehension & Vocabulary Stats
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-xs sm:max-w-md">
                {pack.flagEmoji} {pack.name} · {documentTitle}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 px-5 pt-3 bg-white dark:bg-slate-900 shrink-0 gap-2 overflow-x-auto">
          <button
            onClick={() => setActiveTab('overview')}
            className={`pb-2.5 px-3 text-xs font-bold border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'overview'
                ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <PieChart className="w-3.5 h-3.5" />
            Overview & Status
          </button>
          {showLevels && (
            <button
              onClick={() => setActiveTab('level')}
              className={`pb-2.5 px-3 text-xs font-bold border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'level'
                  ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Award className="w-3.5 h-3.5 text-amber-500" />
              {levelTabLabel}
            </button>
          )}
          <button
            onClick={() => setActiveTab('frequency')}
            className={`pb-2.5 px-3 text-xs font-bold border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
              activeTab === 'frequency'
                ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5 text-teal-500" />
            Frequency Bands
          </button>
          {isJapanese && (
            <button
              onClick={() => setActiveTab('kanji')}
              className={`pb-2.5 px-3 text-xs font-bold border-b-2 transition flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === 'kanji'
                  ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-purple-500" />
              Kanji by Level ({kanjiStats.totalUnique})
            </button>
          )}
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-6 overflow-y-auto flex-1">
          {/* Top Quick Stats */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Known % Card */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50/40 dark:from-slate-800/80 dark:to-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40 flex items-center gap-4">
              <div className="relative w-14 h-14 flex items-center justify-center shrink-0">
                <svg className="w-14 h-14 transform -rotate-90" viewBox="0 0 36 36">
                  <path
                    className="text-slate-200 dark:text-slate-700"
                    strokeWidth="3.5"
                    stroke="currentColor"
                    fill="none"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  />
                  <path
                    className="text-emerald-500"
                    strokeDasharray={`${stats.knownPercent}, 100`}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    stroke="currentColor"
                    fill="none"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  />
                </svg>
                <span className="absolute text-xs font-bold text-slate-900 dark:text-white">
                  {stats.knownPercent}%
                </span>
              </div>
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">Vocabulary Known</div>
                <div className="text-base font-bold text-slate-900 dark:text-white">
                  {stats.knownCount} / {stats.totalUnique} words ({stats.knownPercent}%)
                </div>
                <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {stats.knownPercent >= 95
                    ? 'Easy reading (95%+)'
                    : stats.knownPercent >= 80
                    ? 'Good for study (80-95%)'
                    : 'Challenging (<80%)'}
                </div>
              </div>
            </div>

            {/* Estimated Difficulty Card */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-indigo-50 to-purple-50/40 dark:from-slate-800/80 dark:to-indigo-950/30 border border-indigo-100 dark:border-indigo-900/40 flex items-center gap-4">
              <div className="p-3 bg-indigo-100 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-300 rounded-xl shrink-0">
                <Award className="w-7 h-7" />
              </div>
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Difficulty Estimate ({effectiveSystemInfo.systemName})
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-white">
                  {stats.difficultyEstimate.label}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {stats.difficultyEstimate.hasData && stats.difficultyEstimate.coveredPercent > 0
                    ? `${stats.difficultyEstimate.coveredPercent}% of unique words at or below this level · ${stats.knownPercent}% known`
                    : `${stats.totalWords} total occurrences (${stats.totalUnique} unique) · ${stats.knownPercent}% known`}
                </div>
                {effectiveSystemInfo.isApproximateFrequency && stats.difficultyEstimate.hasData && (
                  <div className="text-[10px] text-slate-400 dark:text-slate-500">
                    {FREQUENCY_LEVEL_DISCLAIMER}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* TAB 1: OVERVIEW & STATUS */}
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* Study Status Distribution */}
              <div className="space-y-2 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-800">
                <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300">
                  <span>Vocabulary Status Distribution</span>
                  <span>{stats.totalUnique} unique words</span>
                </div>
                <div className="h-3 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                  <div
                    style={{ width: `${stats.knownPercent}%` }}
                    className="bg-emerald-500 transition-all duration-300"
                    title={`Known: ${stats.knownCount}`}
                  />
                  <div
                    style={{ width: `${stats.learningPercent}%` }}
                    className="bg-amber-500 transition-all duration-300"
                    title={`Learning: ${stats.learningCount}`}
                  />
                  <div
                    style={{ width: `${Math.max(0, 100 - stats.knownPercent - stats.learningPercent)}%` }}
                    className="bg-indigo-500 transition-all duration-300"
                    title={`New: ${stats.newCount}`}
                  />
                </div>
                <div className="flex items-center justify-between text-xs pt-1 flex-wrap gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                    <span className="text-slate-600 dark:text-slate-300">
                      Known: <strong>{stats.knownCount}</strong> ({stats.knownPercent}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                    <span className="text-slate-600 dark:text-slate-300">
                      Learning: <strong>{stats.learningCount}</strong> ({stats.learningPercent}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                    <span className="text-slate-600 dark:text-slate-300">
                      New: <strong>{stats.newCount}</strong> ({Math.max(0, 100 - stats.knownPercent - stats.learningPercent)}%)
                    </span>
                  </div>
                </div>
              </div>

              {/* Quick Summary of Level & Frequency */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {showLevels && (
                  <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                    <span className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <Award className="w-4 h-4 text-amber-500" />
                      {effectiveSystemInfo.systemName} Summary
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {[...orderedLevels.map((l) => l.code), stats.unrankedKey].map((lvl) => {
                        const count = stats.levelCounts[lvl] || 0;
                        if (count === 0) return null;
                        const pres =
                          lvl === stats.unrankedKey
                            ? null
                            : getLevelBadgePresentation(pack.id, lvl);
                        return (
                          <span
                            key={lvl}
                            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                              pres?.pillClass ||
                              'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {pres ? pres.badgeText : lvl}: {count}
                          </span>
                        );
                      })}
                    </div>
                    {effectiveSystemInfo.isApproximateFrequency && (
                      <p className="text-[10px] text-slate-400 dark:text-slate-500">
                        {FREQUENCY_LEVEL_DISCLAIMER}
                      </p>
                    )}
                  </div>
                )}

                <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                  <span className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-teal-500" />
                    Frequency Profile
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(stats.freqCounts).map(([band, count]) => {
                      if (count === 0) return null;
                      return (
                        <span
                          key={band}
                          className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                        >
                          {band}: {count}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: PER-LANGUAGE LEVEL BREAKDOWN */}
          {showLevels && activeTab === 'level' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                    Breakdown by {effectiveSystemInfo.systemName}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {effectiveSystemInfo.isApproximateFrequency
                      ? FREQUENCY_LEVEL_DISCLAIMER
                      : `Distribution of unique ${pack.name} vocabulary across ${effectiveSystemInfo.systemName} levels.`}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {[...orderedLevels.map((l) => l.code), stats.unrankedKey].map((lvl) => {
                  const count = stats.levelCounts[lvl] || 0;
                  const pct = stats.totalUnique > 0 ? Math.round((count / stats.totalUnique) * 100) : 0;
                  const isUnranked = lvl === stats.unrankedKey;
                  const pres = isUnranked ? null : getLevelBadgePresentation(pack.id, lvl);
                  const levelObj = orderedLevels.find((o) => o.code === lvl);

                  return (
                    <div
                      key={lvl}
                      className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-black px-2 py-0.5 rounded-lg text-[11px] ${
                              pres?.pillClass ||
                              'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {lvl}
                          </span>
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {isUnranked ? stats.unrankedKey : levelObj?.label || getShortLevelLabel(pack.id, lvl)}
                          </span>
                        </div>
                        <div className="font-mono text-slate-600 dark:text-slate-400">
                          <strong>{count}</strong> words ({pct}%)
                        </div>
                      </div>

                      <div className="h-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full ${pres?.barClass || 'bg-slate-400 dark:bg-slate-600'} transition-all duration-300`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: FREQUENCY BREAKDOWN */}
          {activeTab === 'frequency' && (
            <div className="space-y-4">
              <div>
                <h4 className="font-bold text-sm text-slate-900 dark:text-white">
                  Breakdown by Frequency Band
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Calculated from installed {pack.name} dictionary ranks and frequency lists.
                </p>
              </div>

              <div className="space-y-3">
                {Object.entries(stats.freqCounts).map(([band, count]) => {
                  const pct = stats.totalUnique > 0 ? Math.round((count / stats.totalUnique) * 100) : 0;
                  const barColor = freqColors[band] || 'bg-indigo-500';

                  return (
                    <div
                      key={band}
                      className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-bold font-mono px-2 py-0.5 rounded-lg bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200 text-[11px]">
                            {band}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 text-[11px]">
                            {band === 'Top 500'
                              ? 'Highest frequency core vocabulary'
                              : band === 'Top 1,000'
                              ? 'Everyday common vocabulary'
                              : band === 'Top 2,500'
                              ? 'Standard conversational vocabulary'
                              : band === 'Top 5,000'
                              ? 'Broad reading vocabulary'
                              : band === 'Top 10,000+'
                              ? 'Specific or literary vocabulary'
                              : 'Not found in installed frequency lists'}
                          </span>
                        </div>
                        <div className="font-mono text-slate-600 dark:text-slate-400">
                          <strong>{count}</strong> words ({pct}%)
                        </div>
                      </div>

                      <div className="h-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full ${barColor} transition-all duration-300`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 4: KANJI BY LEVEL BREAKDOWN (JAPANESE ONLY) */}
          {isJapanese && activeTab === 'kanji' && (
            <div className="space-y-5">
              <div>
                <h4 className="font-bold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                  <span>Unique Kanji by JLPT Level</span>
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-mono font-bold border border-purple-200 dark:border-purple-800">
                    {kanjiStats.totalUnique} unique characters
                  </span>
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Extracted from this text and categorized using your imported kanji datasets. Unlisted kanji are separated so you can identify gaps in your kanji knowledge.
                </p>
              </div>

              <div className="space-y-3">
                {(['N5', 'N4', 'N3', 'N2', 'N1'] as const).map((lvl) => {
                  const chars = kanjiStats.kanjiByLevel[lvl] || [];
                  const count = chars.length;
                  const pct = kanjiStats.totalUnique > 0 ? Math.round((count / kanjiStats.totalUnique) * 100) : 0;
                  const pres = getLevelBadgePresentation('ja', lvl);

                  return (
                    <div
                      key={lvl}
                      className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className={`font-black px-2 py-0.5 rounded-lg text-[11px] ${pres?.pillClass || ''}`}>
                            {lvl}
                          </span>
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {getShortLevelLabel('ja', lvl)}
                          </span>
                        </div>
                        <div className="font-mono text-slate-600 dark:text-slate-400">
                          <strong>{count}</strong> kanji ({pct}%)
                        </div>
                      </div>

                      <div className="h-2 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                        <div style={{ width: `${pct}%` }} className={`h-full ${pres?.barClass || 'bg-indigo-500'} transition-all duration-300`} />
                      </div>

                      {chars.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {chars.map((ch) => (
                            <span
                              key={ch}
                              className="w-7 h-7 flex items-center justify-center rounded-lg bg-white dark:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-600 shadow-2xs hover:scale-110 transition cursor-default"
                              title={`${ch} (${lvl})`}
                            >
                              {ch}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="p-4 rounded-2xl border border-dashed border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-bold px-2 py-0.5 rounded-lg text-[11px] bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                      Unlisted Kanji
                    </span>
                    <span className="text-slate-600 dark:text-slate-400 font-medium">
                      (No level assigned in installed kanji data)
                    </span>
                  </div>
                  <div className="font-mono text-amber-700 dark:text-amber-400 font-bold">
                    {kanjiStats.counts.unlisted} kanji
                  </div>
                </div>

                {kanjiStats.unlisted.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {kanjiStats.unlisted.map((ch) => (
                      <span
                        key={ch}
                        className="w-7 h-7 flex items-center justify-center rounded-lg bg-white dark:bg-slate-800 text-xs font-bold text-amber-900 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 shadow-2xs"
                        title={`${ch} (Unlisted / No Level)`}
                      >
                        {ch}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium pt-1">
                    ✓ All kanji in this text have recognized JLPT levels!
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Interactive Unknown & Learning Words Section */}
          <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-indigo-500" />
                Unknown & Learning Words ({filteredUnknownList.length})
              </h4>

              {showLevels && (
                <div className="flex items-center gap-1 overflow-x-auto text-[11px] flex-wrap">
                  <span className="text-slate-400 flex items-center gap-0.5 mr-1">
                    <Filter className="w-3 h-3" /> Filter:
                  </span>
                  {levelFilterOptions.map((lvl) => (
                    <button
                      key={lvl}
                      onClick={() => setSelectedLevelFilter(lvl)}
                      className={`px-2 py-0.5 rounded-lg font-semibold transition whitespace-nowrap ${
                        selectedLevelFilter === lvl
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200'
                      }`}
                    >
                      {formatFilterChipText(lvl)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {filteredUnknownList.length === 0 ? (
              <div className="p-6 text-center rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300 text-xs">
                {selectedLevelFilter === 'all'
                  ? 'All words in this text are marked as known.'
                  : `No unknown words found for level ${selectedLevelFilter}.`}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                {filteredUnknownList.map(({ token, meta }) => {
                  const key = token.baseForm || token.surface;
                  const pres = meta.levelCode
                    ? getLevelBadgePresentation(pack.id, meta.levelCode)
                    : null;

                  return (
                    <div
                      key={token.id}
                      className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 hover:border-indigo-400 dark:hover:border-indigo-600 transition flex items-center justify-between gap-2 group cursor-pointer"
                      onClick={() => {
                        onClose();
                        onSelectWord(token);
                      }}
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-sm text-slate-900 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
                            {key}
                          </span>
                          {meta.reading && (
                            <span className="text-xs text-slate-400 truncate">({meta.reading})</span>
                          )}
                        </div>

                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                          {showLevels && (
                            <span
                              className={`px-1.5 py-0.2 rounded font-bold text-[10px] ${
                                pres?.pillClass ||
                                'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                              }`}
                            >
                              {pres ? pres.badgeText : meta.levelLabel}
                            </span>
                          )}
                          <span className="px-1.5 py-0.2 rounded font-mono text-[10px] bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                            {meta.frequencyBand}
                          </span>
                          {meta.gloss && (
                            <span className="truncate max-w-[120px] text-slate-400">
                              • {meta.gloss}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={async (e) => {
                            e.stopPropagation();
                            await setWordStatus(key, 'known');
                          }}
                          title="Mark as Known"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-slate-700 transition"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:translate-x-0.5 transition" />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-slate-50 dark:bg-slate-800/40 border-t border-slate-200 dark:border-slate-800 flex justify-end shrink-0">
          <button
            onClick={onClose}
            className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition shadow-xs"
          >
            Close Stats
          </button>
        </div>
      </div>
    </div>
  );
};
