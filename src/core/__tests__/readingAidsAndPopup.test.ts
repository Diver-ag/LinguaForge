import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { db, hasImportedDictionary, hasOfficialLevelList } from '../../db/db';
import { romanizeKorean } from '../koreanRomanization';
import {
  deduplicateMandarinReadings,
  formatPinyinReading,
  getPinyinSyllableTone,
  splitMandarinMeasureWordMeanings,
  splitMeaningsForDisplay,
} from '../pinyinUtils';
import {
  extractJmdictExamplesFromSenses,
  extractRawPackDataFromParsedJson,
  isJmdictSimplifiedPayload,
  normalizeEntriesToJmdictItems,
} from '../packImportEngine';
import {
  computeHostedLanguageStatus,
  MIN_DICTIONARY_ENTRIES_FOR_INSTALLED,
  type HostedCatalogLanguage,
} from '../hostedCatalog';
import {
  buildKoreanRomanizationSegments,
  buildMandarinPinyinSegments,
  explainMultilingualInflection,
  invalidateMandarinLexiconCache,
} from '../../packs/multilingualPack';
import { JapaneseLanguagePack } from '../../packs/japanese';
import { getLanguagePack } from '../../packs/registry';
import { importCustomLanguageJsonOrCsv } from '../packManager';
import { useAppStore } from '../../store/useAppStore';

async function runTests() {
  console.log('--- Running Korean Romanization, Mandarin Pinyin & Popup Polish Tests ---');

  await db.delete();
  await db.open();
  invalidateMandarinLexiconCache();

  // 1. Korean Revised Romanization unit tests (all required examples + phonological rules)
  const requiredKoreanCases: Array<[string, string]> = [
    ['학교', 'hakgyo'],
    ['한국어', 'hangugeo'],
    ['갑니다', 'gamnida'],
    ['저는', 'jeoneun'],
    ['오늘', 'oneul'],
    ['좋아요', 'joayo'],
    ['같이', 'gachi'],
    ['있어요', 'isseoyo'],
    ['학교에', 'hakgyoe'],
  ];

  for (const [hangul, expected] of requiredKoreanCases) {
    assert.equal(
      romanizeKorean(hangul),
      expected,
      `Expected romanizeKorean("${hangul}") === "${expected}"`
    );
  }

  // Additional phonological checks matching the provided Revised Romanization rules
  assert.equal(romanizeKorean('좋다'), 'jota');
  assert.equal(romanizeKorean('많다'), 'manta');
  assert.equal(romanizeKorean('많아요'), 'manayo');
  assert.equal(romanizeKorean('닫히다'), 'dachida');
  assert.equal(romanizeKorean('강아지'), 'gangaji');
  assert.equal(romanizeKorean('신라'), 'silla');
  assert.equal(romanizeKorean('설날'), 'seollal');
  assert.equal(romanizeKorean('종로'), 'jongno');
  assert.equal(romanizeKorean('심리'), 'simni');
  assert.equal(romanizeKorean('독립'), 'dongnip');
  assert.equal(romanizeKorean('섭리'), 'seomni');
  assert.equal(romanizeKorean('먹다'), 'meokda');
  assert.equal(romanizeKorean('굳이'), 'guji');
  assert.equal(romanizeKorean('오늘 날씨가 좋아요'), 'oneul nalssiga joayo');

  assert.deepEqual(buildKoreanRomanizationSegments('학교에'), [
    { text: '학교에', ruby: 'hakgyoe' },
  ]);
  assert.deepEqual(buildKoreanRomanizationSegments('2024년!'), [
    { text: '2024' },
    { text: '년', ruby: 'nyeon' },
    { text: '!' },
  ]);
  console.log('PASS: Korean Revised Romanization (all 9 required words + phonological rules)');

  // 2. Mandarin pinyin consistency: spacing, tone marks <-> tone numbers, ü/v, dedup, tone numbers
  assert.equal(formatPinyinReading('zhōngwén', 'marks'), 'zhōng wén');
  assert.equal(formatPinyinReading('zhōng wén', 'numbers'), 'zhong1 wen2');
  assert.equal(formatPinyinReading('zhong1 wen2', 'marks'), 'zhōng wén');
  assert.equal(formatPinyinReading('nǐ hǎo', 'numbers'), 'ni3 hao3');
  assert.equal(formatPinyinReading('nǐ hǎo', 'off'), '');

  // ü / v / u: consistency between tone marks and tone numbers
  assert.equal(formatPinyinReading('nv3 er2', 'marks'), 'nǚ ér');
  assert.equal(formatPinyinReading('nv3 er2', 'numbers'), 'nü3 er2');
  assert.equal(formatPinyinReading('nǚ ér', 'numbers'), 'nü3 er2');
  assert.equal(formatPinyinReading('lu:4', 'marks'), 'lǜ');
  assert.equal(formatPinyinReading('lǜ', 'numbers'), 'lü4');

  // Tone detection
  assert.equal(getPinyinSyllableTone('zhōng'), 1);
  assert.equal(getPinyinSyllableTone('wen2'), 2);
  assert.equal(getPinyinSyllableTone('nǚ'), 3);
  assert.equal(getPinyinSyllableTone('qù'), 4);
  assert.equal(getPinyinSyllableTone('de'), 5);

  // Deduplication of lowercase/capitalised/number variants
  assert.deepEqual(
    deduplicateMandarinReadings(['Zhōngwén', 'zhōng wén', 'zhong1 wen2']),
    ['zhōng wén']
  );
  assert.deepEqual(
    deduplicateMandarinReadings(['yín háng', 'Yínháng', 'yín xíng']),
    ['yín háng', 'yín xíng']
  );

  // Measure word splitting
  const mwMarks = splitMandarinMeasureWordMeanings(
    ['building', 'measure word: 所 (suǒ)', 'place'],
    'marks'
  );
  assert.deepEqual(mwMarks.definitions, ['building', 'place']);
  assert.deepEqual(mwMarks.measureWords, ['所 (suǒ)']);

  const mwNumbers = splitMandarinMeasureWordMeanings(
    ['building', 'measure word: 所 (suǒ)'],
    'numbers'
  );
  assert.deepEqual(mwNumbers.definitions, ['building']);
  assert.deepEqual(mwNumbers.measureWords, ['所 (suo3)']);

  const mwCedict = splitMandarinMeasureWordMeanings(
    ['person', 'measure word: 個|个[ge4]'],
    'marks'
  );
  assert.deepEqual(mwCedict.definitions, ['person']);
  assert.deepEqual(mwCedict.measureWords, ['个 (gè)']);

  // Long grammar explanations (>80 chars) moved into Grammar notes for zh & ko, untouched for ja/fr
  const longNote =
    'Marks a continuous action that is ongoing in the present or past, often following a verb stem in Mandarin sentences.';
  const zhDisplay = splitMeaningsForDisplay(
    ['continuous particle', 'measure word: 个[ge4]', longNote],
    'zh',
    'marks'
  );
  assert.deepEqual(zhDisplay.definitions, ['continuous particle']);
  assert.deepEqual(zhDisplay.measureWords, ['个 (gè)']);
  assert.deepEqual(zhDisplay.grammarExplanations, [longNote]);

  const jaDisplay = splitMeaningsForDisplay(['short', longNote], 'ja', 'marks');
  assert.deepEqual(jaDisplay.definitions, ['short', longNote]);
  assert.deepEqual(jaDisplay.grammarExplanations, []);
  console.log('PASS: Mandarin pinyin consistency, ü/v roundtrip, deduplication, measure words & grammar notes');

  // 3. Mandarin dictionary-first reading vs per-character fallback
  const zhPack = getLanguagePack('zh');
  await importCustomLanguageJsonOrCsv(
    'zh',
    JSON.stringify([
      {
        word: '便宜',
        readings: ['pián yi', 'Piányi'],
        meanings: ['inexpensive', 'cheap'],
        partsOfSpeech: ['adjective'],
      },
      {
        word: '银行',
        readings: ['yín háng', 'Yínháng'],
        meanings: ['bank', 'measure word: 家 (jiā)'],
        partsOfSpeech: ['noun'],
      },
    ]),
    'dictionary',
    'zh-reading-test.json'
  );
  invalidateMandarinLexiconCache();

  const zhTokens = await zhPack.tokenize('这家银行很便宜，宇宙飞船。');
  const pianyiTok = zhTokens.find((t) => t.surface === '便宜');
  assert.ok(pianyiTok, 'Token for 便宜 must exist');
  assert.equal(
    pianyiTok.reading,
    'pián yi',
    'Tokenizer must use dictionary reading "pián yi" for 便宜 instead of fallback guessing biàn yí'
  );
  assert.deepEqual(pianyiTok.furiganaSegments, [
    { text: '便', ruby: 'pián' },
    { text: '宜', ruby: 'yi' },
  ]);

  const pianyiLookup = await zhPack.lookup('便宜');
  assert.ok(pianyiLookup);
  assert.deepEqual(
    pianyiLookup.readings,
    ['pián yi'],
    'Lookup must deduplicate lowercase and capitalised variants of the same reading'
  );

  assert.equal(
    await hasOfficialLevelList('zh'),
    false,
    'Before any level data exists for zh, hasOfficialLevelList must be false ("No level list")'
  );

  // Imported CSV dictionary level column ("HSK 2", "HSK 7-9") preserved on lookup
  await importCustomLanguageJsonOrCsv(
    'zh',
    'word,reading,meaning,pos,level\n准备,zhǔn bèi,to prepare; to intend,verb,HSK 2\n斟酌,zhēn zhuó,to consider; to deliberate,verb,HSK 7-9\n',
    'dictionary',
    'zh-hsk-csv.csv'
  );
  const zhLevel2 = await zhPack.lookup('准备');
  assert.equal(zhLevel2?.level, 'HSK 2');
  assert.equal(zhLevel2?.isSampleFallback, false);
  const zhLevel79 = await zhPack.lookup('斟酌');
  assert.equal(zhLevel79?.level, 'HSK 7-9');
  assert.equal(zhLevel79?.isSampleFallback, false);

  assert.equal(
    await hasOfficialLevelList('zh'),
    true,
    'Once any zh dictionary entry has a level value, hasOfficialLevelList must be true ("Not in HSK list")'
  );
  assert.equal(
    await hasOfficialLevelList('ko'),
    false,
    'Other languages without level data must still report false ("No level list")'
  );

  // Unindexed word falls back to per-character pinyin-pro readings
  const unindexed = buildMandarinPinyinSegments('宇宙');
  assert.equal(unindexed.reading, 'yǔ zhòu');
  assert.deepEqual(unindexed.furiganaSegments, [
    { text: '宇', ruby: 'yǔ' },
    { text: '宙', ruby: 'zhòu' },
  ]);
  console.log('PASS: Mandarin dictionary-first readings, per-character fallback & HSK level badges');

  // 4. Korean particle vs verb conjugation metadata for Breakdown / Popup labels
  await importCustomLanguageJsonOrCsv(
    'ko',
    JSON.stringify([
      { word: '학교', meanings: ['school'], partsOfSpeech: ['noun'] },
      { word: '먹다', meanings: ['to eat'], partsOfSpeech: ['verb'] },
    ]),
    'dictionary',
    'ko-particle-test.json'
  );

  const koPack = getLanguagePack('ko');
  const koParticleLookup = await koPack.lookup('학교에');
  assert.ok(koParticleLookup && koParticleLookup.word === '학교');
  assert.equal(koParticleLookup.grammarSuffix, '-에');
  assert.equal(koParticleLookup.grammarMeaning, 'to / at / in');
  assert.ok(
    koParticleLookup.grammarSteps &&
      koParticleLookup.grammarSteps.length > 0 &&
      koParticleLookup.grammarSteps.every((s) => s.kind === 'particle'),
    'Stripped Korean particle must carry kind === "particle"'
  );

  const koVerbInflection = explainMultilingualInflection('ko', '먹었습니다', {
    word: '먹다',
    meanings: ['to eat'],
    partsOfSpeech: ['verb'],
  });
  assert.ok(
    koVerbInflection.grammarSteps?.every((s) => s.kind === 'ending'),
    'Korean verb ending must remain kind === "ending"'
  );
  console.log('PASS: Korean particle vs verb ending metadata');

  // 5. Store defaults & persistence for per-language reading aids
  await useAppStore.getState().loadInitialSettings();
  assert.equal(useAppStore.getState().zhPinyinMode, 'marks');
  assert.equal(useAppStore.getState().zhToneColors, false);
  assert.equal(useAppStore.getState().koRomanizationMode, 'off');
  assert.equal(useAppStore.getState().furiganaMode, 'always');

  await useAppStore.getState().setZhPinyinMode('numbers');
  await useAppStore.getState().setZhToneColors(true);
  await useAppStore.getState().setKoRomanizationMode('rr');

  // Reset in-memory state and reload from Dexie to verify persistence
  useAppStore.setState({
    zhPinyinMode: 'marks',
    zhToneColors: false,
    koRomanizationMode: 'off',
  });
  await useAppStore.getState().loadInitialSettings();
  assert.equal(useAppStore.getState().zhPinyinMode, 'numbers');
  assert.equal(useAppStore.getState().zhToneColors, true);
  assert.equal(useAppStore.getState().koRomanizationMode, 'rr');
  console.log('PASS: Per-language reading aid settings defaults & Dexie persistence');

  // 6. Multi-import headword + POS merging (newest import preferred for differing metadata; meanings unioned newest-first)
  const olderImp = await importCustomLanguageJsonOrCsv(
    'zh',
    JSON.stringify([
      {
        word: '锻炼',
        readings: ['duan4 lian4'],
        meanings: ['to exercise', 'to temper (metal)'],
        partsOfSpeech: ['verb'],
        level: 'HSK 2',
        frequencyRank: 900,
      },
      {
        word: '锻炼',
        readings: ['duan4 lian4'],
        meanings: ['physical training'],
        partsOfSpeech: ['noun'],
        level: 'HSK 3',
      },
    ]),
    'dictionary',
    'zh-older-common.json'
  );
  // Ensure strictly newer timestamp on the second import
  await new Promise((resolve) => setTimeout(resolve, 15));
  const newerImp = await importCustomLanguageJsonOrCsv(
    'zh',
    JSON.stringify([
      {
        word: '锻炼',
        readings: ['duàn liàn'],
        meanings: ['to work out', 'to exercise'],
        partsOfSpeech: ['Verb'],
        frequencyRank: 450,
      },
    ]),
    'dictionary',
    'zh-newer-complete.json'
  );

  const duanlianHit = await zhPack.lookup('锻炼');
  assert.ok(duanlianHit, 'Merged lookup for 锻炼 must succeed');
  const duanlianAll = duanlianHit.allEntries || [duanlianHit];
  assert.equal(
    duanlianAll.length,
    2,
    'Same headword+POS (verb) must merge across imports while noun stays separate'
  );
  const verbEntry = duanlianAll.find((e) => e.partsOfSpeech[0]?.toLowerCase() === 'verb')!;
  assert.ok(verbEntry);
  assert.equal(verbEntry.level, 'HSK 2', 'Level taken from older import when newer omits it');
  assert.equal(
    verbEntry.frequencyRank,
    450,
    'Newer import frequency rank (450) preferred over older (900)'
  );
  assert.deepEqual(verbEntry.readings, ['duàn liàn'], 'Newer reading preferred');
  assert.deepEqual(
    verbEntry.meanings,
    ['to work out', 'to exercise', 'to temper (metal)'],
    'Meanings unioned without duplicates, keeping newest import order first'
  );
  assert.ok(
    verbEntry.importIds?.includes(olderImp.importId) &&
      verbEntry.importIds?.includes(newerImp.importId),
    'Merged entry tracks all contributing importIds'
  );
  console.log('PASS: Multi-import headword + POS merging with newest-import precedence');

  // 7. Japanese sentence isolation, lookup order, jmdict-simplified classification, and >=10,000 Installed check
  await db.jmdictEntries.where('languageCode').equals('ja').delete();
  await db.imports.where('languageCode').equals('ja').delete();

  // Seed ONLY a sentences-kind import in Japanese (e.g. ja-examples.csv)
  const sentImportId = 'imp-ja-sentences-only';
  await db.imports.put({
    importId: sentImportId,
    languageCode: 'ja',
    kind: 'sentences',
    fileName: 'ja-examples.csv',
    fileSize: 512,
    fingerprint: 'sent-fp',
    date: Date.now(),
    entryCount: 2,
    version: '1.0',
  });
  await db.jmdictEntries.bulkPut([
    {
      id: 'ja-sent-tokoro-1',
      languageCode: 'ja',
      forms: ['所', 'ところ', '彼の住んでいる所は静かだ。'],
      kanji: [{ text: '彼の住んでいる所は静かだ。' }],
      kana: [{ text: 'かれのすんでいるところはしずかだ。' }],
      senses: [{ partsOfSpeech: ['Example'], glosses: ['The place where he lives is quiet.'] }],
      primaryWord: '彼の住んでいる所は静かだ。',
      primaryReading: 'かれのすんでいるところはしずかだ。',
      priorityScore: 10,
      priorityTags: [],
      importIds: [sentImportId],
      kinds: ['sentences'],
    },
  ]);

  assert.equal(
    await hasImportedDictionary('ja'),
    false,
    'Imports of kind "sentences" alone must NOT count as an installed Japanese dictionary'
  );

  const jaPack = getLanguagePack('ja');
  const tokoroOnlySent = await jaPack.lookup('所');
  assert.ok(tokoroOnlySent, 'Should return carrier entry so matched examples can still be shown');
  assert.equal(
    tokoroOnlySent.word,
    '所',
    'Popup title must ALWAYS be the word or lemma, never a sentence'
  );
  assert.deepEqual(
    tokoroOnlySent.meanings,
    [],
    'Sentences must never become dictionary definitions when no real dictionary is installed'
  );
  assert.equal(tokoroOnlySent.conjugatedForm, undefined);
  assert.equal((tokoroOnlySent.allEntries || []).length, 0);
  assert.ok(
    tokoroOnlySent.examples &&
      tokoroOnlySent.examples.length === 1 &&
      tokoroOnlySent.examples[0].original === '彼の住んでいる所は静かだ。',
    'Matched sentence must appear ONLY in examples'
  );

  // Content-based jmdict-simplified detection + sense[].examples[] extraction (supports both lang and land)
  const jmdictWithExamples = {
    version: '3.6.2',
    words: [
      {
        id: '1343100',
        kanji: [{ common: true, text: '所', tags: [] }],
        kana: [{ common: true, text: 'ところ', tags: [] }],
        sense: [
          {
            partOfSpeech: ['n'],
            gloss: [{ lang: 'eng', text: 'place; spot; scene' }],
            examples: [
              {
                text: '所',
                sentences: [
                  { lang: 'jpn', text: 'ここが私の働く所です。' },
                  { lang: 'eng', text: 'This is the place where I work.' },
                ],
              },
              {
                text: '所',
                sentences: [
                  { land: 'jpn', text: '静かな所が好きです。' },
                  { land: 'eng', text: 'I like quiet places.' },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  assert.equal(isJmdictSimplifiedPayload(jmdictWithExamples), true);
  assert.equal(
    isJmdictSimplifiedPayload([{ sentence: 'テスト。', translation: 'Test.' }]),
    false
  );
  assert.equal(extractJmdictExamplesFromSenses(jmdictWithExamples.words[0].sense).length, 2);

  const extractedJmdict = extractRawPackDataFromParsedJson(
    jmdictWithExamples,
    undefined,
    'ja'
  );
  assert.equal(extractedJmdict.entries.length, 1);
  assert.equal(extractedJmdict.entries[0].examples?.length, 2);

  // Store dictionary entry alongside names/kanji & sentences -> verify dictionary > names > kanji order and sentence exclusion
  const dictImportId = 'imp-ja-dict-examples';
  const normalizedDictItems = normalizeEntriesToJmdictItems(
    'ja',
    dictImportId,
    extractedJmdict.entries,
    'dictionary'
  );
  await db.jmdictEntries.bulkPut([
    ...normalizedDictItems,
    {
      id: 'ja-name-tokoro',
      languageCode: 'ja',
      forms: ['所'],
      kanji: [{ text: '所' }],
      kana: [{ text: 'ところ' }],
      senses: [{ partsOfSpeech: ['surname'], glosses: ['Tokoro'] }],
      primaryWord: '所',
      primaryReading: 'ところ',
      priorityScore: 99999,
      priorityTags: [],
      importIds: ['imp-ja-names'],
      kinds: ['names'],
    },
  ]);
  await db.imports.put({
    importId: dictImportId,
    languageCode: 'ja',
    kind: 'dictionary',
    fileName: 'ja-jmdict-examples.json.gz',
    fileSize: 2048,
    fingerprint: 'dict-ex-fp',
    date: Date.now(),
    entryCount: 1,
    version: '3.6.2',
  });

  assert.equal(await hasImportedDictionary('ja'), true);
  const tokoroReal = await jaPack.lookup('所');
  assert.ok(tokoroReal);
  assert.equal(tokoroReal.sourceKind, 'dictionary', 'Real dictionary entry must rank before names');
  assert.deepEqual(tokoroReal.meanings, ['place; spot; scene']);
  assert.equal(
    tokoroReal.allEntries?.some((e) => e.sourceKind === 'sentences'),
    false,
    'Sentence entries must never appear in allEntries'
  );
  assert.equal(
    tokoroReal.examples?.length,
    3,
    'Should include both jmdict sense[].examples[] (2) and sentences import match (1)'
  );

  // Hardcoded Japanese ASSETS_MANIFEST removed & 10,000-entry threshold enforced on hosted status
  assert.equal(
    JapaneseLanguagePack.assetsManifest?.length ?? 0,
    0,
    'Japanese pack must not ship hardcoded fake asset manifest entries'
  );

  await db.imports.where('languageCode').equals('pt').delete();
  const ptMockLang: HostedCatalogLanguage = {
    code: 'pt',
    name: 'Portuguese',
    nativeName: 'Português',
    badge: '🇧🇷',
    levelSystem: 'CEFR',
    license: 'CC BY-SA 4.0',
    sources: 'Wiktionary',
    defaultDownloadBytes: 1000,
    files: [
      {
        id: 'pt-dict',
        kind: 'dictionary',
        variant: 'common',
        label: 'Portuguese Dict',
        url: 'https://cdn.example.com/pt.csv',
        sizeBytes: 1000,
        sha256: 'abc',
        installByDefault: true,
      },
    ],
  };

  await db.imports.put({
    importId: 'imp-pt-sentences',
    languageCode: 'pt',
    kind: 'sentences',
    fileName: 'pt-examples.csv',
    fileSize: 500,
    fingerprint: 'pt-s',
    date: Date.now(),
    entryCount: 50000,
    version: '1.0',
  });
  const ptSentOnlyStatus = await computeHostedLanguageStatus(ptMockLang);
  assert.equal(
    ptSentOnlyStatus.hasQualifiedDictionary,
    false,
    'Sentences-only import >=10k must NOT qualify as an Installed dictionary'
  );

  await db.imports.put({
    importId: 'imp-pt-small-dict',
    languageCode: 'pt',
    kind: 'dictionary',
    fileName: 'pt-small.csv',
    fileSize: 500,
    fingerprint: 'pt-d1',
    date: Date.now(),
    entryCount: MIN_DICTIONARY_ENTRIES_FOR_INSTALLED - 1,
    version: '1.0',
  });
  const ptSmallStatus = await computeHostedLanguageStatus(ptMockLang);
  assert.equal(
    ptSmallStatus.hasQualifiedDictionary,
    false,
    'Dictionary < 10,000 entries must NOT qualify as Installed'
  );

  await db.imports.put({
    importId: 'imp-pt-big-dict',
    languageCode: 'pt',
    kind: 'dictionary',
    fileName: 'pt-big.csv',
    fileSize: 500000,
    fingerprint: 'pt-d2',
    date: Date.now(),
    entryCount: MIN_DICTIONARY_ENTRIES_FOR_INSTALLED,
    version: '1.0',
  });
  const ptBigStatus = await computeHostedLanguageStatus(ptMockLang);
  assert.equal(
    ptBigStatus.hasQualifiedDictionary,
    true,
    'Dictionary with >= 10,000 entries must qualify as Installed'
  );
  console.log('PASS: Sentence isolation, jmdict-simplified example extraction & 10,000-entry Installed check');

  console.log('ALL READING AIDS & POPUP POLISH TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
