import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { db, type CardItem } from '../../db/db';
import {
  FREQUENCY_LEVEL_DISCLAIMER,
  FREQUENCY_LEVEL_SYSTEM,
  HSK_LEVEL_SYSTEM,
  INSTALL_PACK_FOR_DIFFICULTY_LABEL,
  JLPT_LEVEL_SYSTEM,
  NO_FREQUENCY_DATA_LABEL,
  UNRANKED_LEVEL_LABEL,
  computeTextDifficultyEstimate,
  detectOfficialLevelSystem,
  estimateDocumentReadingLevel,
  formatFrequencyBandDisplay,
  getDefaultLevelSystemForLanguage,
  getLanguageLevelState,
  getLevelBadgePresentation,
  getLevelSortOrder,
  invalidateLanguageLevelStateCache,
  rankToFrequencyLevel,
  resolveLevelsForCards,
  resolveWordLevel,
  sanitizeLevelForLanguage,
} from '../levelSystems';
import {
  DEFAULT_STUDY_SETTINGS,
  getColorByLevelForLanguage,
  getShowLevelsForLanguage,
  getStudySettings,
  saveStudySettings,
} from '../studySettings';
import { computeDashboardStats } from '../statsEngine';

async function runTests() {
  console.log('--- Running Per-Language Level Systems Tests ---');

  await db.delete();
  await db.open();
  invalidateLanguageLevelStateCache();

  // 1. Frequency rank thresholds & labels
  assert.equal(rankToFrequencyLevel(1), '1');
  assert.equal(rankToFrequencyLevel(1000), '1');
  assert.equal(rankToFrequencyLevel(1001), '2');
  assert.equal(rankToFrequencyLevel(2000), '2');
  assert.equal(rankToFrequencyLevel(2001), '3');
  assert.equal(rankToFrequencyLevel(4000), '3');
  assert.equal(rankToFrequencyLevel(4001), '4');
  assert.equal(rankToFrequencyLevel(8000), '4');
  assert.equal(rankToFrequencyLevel(8001), '5');
  assert.equal(rankToFrequencyLevel(16000), '5');
  assert.equal(rankToFrequencyLevel(16001), '6');
  assert.equal(rankToFrequencyLevel(0), undefined);
  assert.equal(rankToFrequencyLevel(undefined), undefined);

  assert.equal(FREQUENCY_LEVEL_SYSTEM.name, 'Frequency levels');
  assert.deepEqual(
    FREQUENCY_LEVEL_SYSTEM.levels.map((l) => l.code),
    ['1', '2', '3', '4', '5', '6']
  );
  assert.equal(getLevelBadgePresentation('de', '1')?.badgeText, 'Level 1 · Beginner');
  assert.equal(getLevelBadgePresentation('de', '2')?.badgeText, 'Level 2 · Elementary');
  assert.equal(getLevelBadgePresentation('de', '3')?.badgeText, 'Level 3 · Intermediate');
  assert.equal(getLevelBadgePresentation('de', '4')?.badgeText, 'Level 4 · Upper-intermediate');
  assert.equal(getLevelBadgePresentation('de', '5')?.badgeText, 'Level 5 · Advanced');
  assert.equal(getLevelBadgePresentation('de', '6')?.badgeText, 'Level 6 · Rare');

  assert.equal(getDefaultLevelSystemForLanguage('ja').id, JLPT_LEVEL_SYSTEM.id);
  assert.equal(getDefaultLevelSystemForLanguage('zh').id, HSK_LEVEL_SYSTEM.id);
  assert.equal(getDefaultLevelSystemForLanguage('de').id, FREQUENCY_LEVEL_SYSTEM.id);
  assert.equal(getDefaultLevelSystemForLanguage('ko').id, FREQUENCY_LEVEL_SYSTEM.id);

  // 2. No Japanese JLPT leakage & no 'Uncommon' fallback
  assert.equal(sanitizeLevelForLanguage('de', 'N5'), undefined);
  assert.equal(sanitizeLevelForLanguage('fr', 'N1'), undefined);
  assert.equal(sanitizeLevelForLanguage('de', 'Uncommon'), undefined);
  assert.equal(sanitizeLevelForLanguage('ja', 'N5'), 'N5');
  assert.equal(getLevelBadgePresentation('de', 'N5'), null);

  assert.equal(formatFrequencyBandDisplay('Uncommon', undefined), NO_FREQUENCY_DATA_LABEL);
  assert.equal(formatFrequencyBandDisplay(undefined, undefined), NO_FREQUENCY_DATA_LABEL);
  assert.equal(formatFrequencyBandDisplay('Uncommon', 1250), 'Top 1,500');

  // Sort order respects frequency rank and numeric levels
  assert.ok(getLevelSortOrder('de', '1') < getLevelSortOrder('de', '2'));
  assert.ok(getLevelSortOrder('de', '6') < getLevelSortOrder('de', undefined));
  assert.ok(getLevelSortOrder('de', undefined, 500) < getLevelSortOrder('de', undefined, 5000));

  // Mandarin HSK strictly from level column (never derived from rank)
  const zhRankOnly = resolveWordLevel({
    languageId: 'zh',
    explicitLevel: undefined,
    frequencyRank: 300,
  });
  assert.equal(zhRankOnly.level, undefined);
  assert.equal(zhRankOnly.isApproximateFrequency, false);

  const zhOfficial = resolveWordLevel({
    languageId: 'zh',
    explicitLevel: 'HSK 2',
    frequencyRank: 300,
    systemInfo: detectOfficialLevelSystem('zh', ['HSK 1', 'HSK 2']),
  });
  assert.equal(zhOfficial.level, 'HSK 2');
  assert.equal(zhOfficial.systemName, 'HSK');

  // 3. Official list detection overrides Frequency levels when installed
  const deOfficial = detectOfficialLevelSystem('de', ['A1', 'A2', 'B1']);
  assert.equal(deOfficial.hasOfficialList, true);
  assert.equal(deOfficial.systemName, 'CEFR');
  assert.equal(deOfficial.isApproximateFrequency, false);

  const koOfficial = detectOfficialLevelSystem('ko', ['TOPIK 1', 'TOPIK 2']);
  assert.equal(koOfficial.hasOfficialList, true);
  assert.equal(koOfficial.systemName, 'TOPIK');

  const deDefault = detectOfficialLevelSystem('de', []);
  assert.equal(deDefault.hasOfficialList, false);
  assert.equal(deDefault.systemName, 'Frequency levels');
  assert.equal(deDefault.isApproximateFrequency, true);
  assert.equal(deDefault.unrankedLabel, UNRANKED_LEVEL_LABEL);
  assert.match(FREQUENCY_LEVEL_DISCLAIMER, /approximate frequency levels/i);

  // 4. Difficulty estimate (90% threshold & missing pack message)
  const missingPackEst = computeTextDifficultyEstimate({
    languageId: 'de',
    levelCounts: {},
    totalUniqueWords: 10,
    unrankedCount: 10,
    hasInstalledData: false,
    systemInfo: deDefault,
  });
  assert.equal(missingPackEst.label, INSTALL_PACK_FOR_DIFFICULTY_LABEL);
  assert.equal(missingPackEst.hasData, false);

  const ninetyPctEst = computeTextDifficultyEstimate({
    languageId: 'de',
    levelCounts: { '1': 5, '2': 2, '3': 2, '4': 1 },
    totalUniqueWords: 10,
    unrankedCount: 0,
    hasInstalledData: true,
    systemInfo: deDefault,
  });
  assert.equal(ninetyPctEst.levelCode, '3');
  assert.equal(ninetyPctEst.label, 'Reading level: Intermediate (3)');
  assert.equal(ninetyPctEst.coveredPercent, 90);

  // Document estimate returns missing-pack message when German data is not installed
  const emptyDeState = await getLanguageLevelState('de');
  assert.equal(emptyDeState.hasInstalledData, false);
  const emptyDocEst = await estimateDocumentReadingLevel({
    languageId: 'de',
    content: 'Hallo Welt, ich lerne Deutsch heute.',
  });
  assert.equal(emptyDocEst.label, INSTALL_PACK_FOR_DIFFICULTY_LABEL);
  assert.equal(emptyDocEst.hasData, false);

  // 5. On-the-fly card level resolution from installed data without mutating db.cards
  await db.frequencyEntries.bulkPut([
    {
      id: 'de:haus',
      languageCode: 'de',
      word: 'Haus',
      normalizedWord: 'haus',
      rank: 250,
      importIds: ['freq-de-test'],
      updatedAt: Date.now(),
    },
    {
      id: 'de:fernweh',
      languageCode: 'de',
      word: 'Fernweh',
      normalizedWord: 'fernweh',
      rank: 12000,
      importIds: ['freq-de-test'],
      updatedAt: Date.now(),
    },
  ]);
  invalidateLanguageLevelStateCache('de');

  const deStateAfterFreq = await getLanguageLevelState('de');
  assert.equal(deStateAfterFreq.hasInstalledData, true);
  assert.equal(deStateAfterFreq.systemInfo.systemName, 'Frequency levels');

  const sampleCards: CardItem[] = [
    {
      id: 'card-de-1',
      deckId: 'default-de',
      languageId: 'de',
      cardType: 'word_to_meaning',
      word: 'Haus',
      lemma: 'Haus',
      reading: '',
      meaning: 'house',
      level: 'N5', // stale/wrong Japanese tag on an existing German card
      frequencyBand: 'Uncommon',
      tags: [],
      notes: '',
      suspended: false,
      buried: false,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'card-de-2',
      deckId: 'default-de',
      languageId: 'de',
      cardType: 'word_to_meaning',
      word: 'Fernweh',
      lemma: 'Fernweh',
      reading: '',
      meaning: 'wanderlust',
      tags: [],
      notes: '',
      suspended: false,
      buried: false,
      createdAt: 2,
      updatedAt: 2,
    },
    {
      id: 'card-de-unranked',
      deckId: 'default-de',
      languageId: 'de',
      cardType: 'word_to_meaning',
      word: 'Unbekanntwort',
      lemma: 'Unbekanntwort',
      reading: '',
      meaning: 'unknown',
      tags: [],
      notes: '',
      suspended: false,
      buried: false,
      createdAt: 3,
      updatedAt: 3,
    },
  ];
  await db.cards.bulkPut(sampleCards);

  const resolvedMap = await resolveLevelsForCards(sampleCards);
  assert.equal(resolvedMap.get('card-de-1')?.level, '1');
  assert.equal(resolvedMap.get('card-de-1')?.presentation?.badgeText, 'Level 1 · Beginner');
  assert.equal(resolvedMap.get('card-de-1')?.frequencyBand, 'Top 500');

  assert.equal(resolvedMap.get('card-de-2')?.level, '5');
  assert.equal(resolvedMap.get('card-de-2')?.presentation?.badgeText, 'Level 5 · Advanced');
  assert.equal(resolvedMap.get('card-de-2')?.frequencyBand, 'Top 12,000');

  assert.equal(resolvedMap.get('card-de-unranked')?.level, undefined);
  assert.equal(resolvedMap.get('card-de-unranked')?.frequencyBand, NO_FREQUENCY_DATA_LABEL);

  // Confirm DB card rows remain untouched
  const storedDe1 = await db.cards.get('card-de-1');
  const storedDe2 = await db.cards.get('card-de-2');
  assert.equal(storedDe1?.level, 'N5');
  assert.equal(storedDe2?.level, undefined);

  // 6. Stats engine uses card's/selected language level system & hides kanji for non-ja
  await db.wordStatuses.put({
    word: 'Haus',
    languageId: 'de',
    status: 'known',
    updatedAt: Date.now(),
  });
  const deStats = await computeDashboardStats({
    languageId: 'de',
    deckId: 'all',
    period: '30d',
    includeDemoData: false,
    studySettings: DEFAULT_STUDY_SETTINGS,
  });
  assert.equal(deStats.levelProgress.supportsKanji, false);
  assert.equal(deStats.levelProgress.systemName, 'Frequency levels');
  assert.equal(deStats.levelProgress.isApproximateFrequency, true);
  assert.equal(deStats.levelProgress.unrankedLabel, UNRANKED_LEVEL_LABEL);
  const lvl1Row = deStats.levelProgress.rows.find((r) => r.code === '1');
  assert.ok(lvl1Row);
  assert.equal(lvl1Row.wordsKnownOrLearned, 1);
  assert.equal(lvl1Row.wordsImportedTotal, 1);
  assert.equal(deStats.levelProgress.rows.some((r) => /^N[1-5]$/.test(r.code)), false);

  // 7. Per-language study settings: showLevelsByLang & colorByLevelByLang
  assert.equal(getShowLevelsForLanguage(DEFAULT_STUDY_SETTINGS, 'de'), true);
  assert.equal(getColorByLevelForLanguage(DEFAULT_STUDY_SETTINGS, 'de'), false);

  await saveStudySettings({
    showLevelsByLang: { de: false, ja: true },
    colorByLevelByLang: { de: true, ja: false },
  });
  const reloadedSettings = await getStudySettings();
  assert.equal(getShowLevelsForLanguage(reloadedSettings, 'de'), false);
  assert.equal(getShowLevelsForLanguage(reloadedSettings, 'ja'), true);
  assert.equal(getColorByLevelForLanguage(reloadedSettings, 'de'), true);
  assert.equal(getColorByLevelForLanguage(reloadedSettings, 'ja'), false);

  console.log('PASS: All per-language level systems, estimators, on-the-fly resolution, stats, and settings tests passed!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
