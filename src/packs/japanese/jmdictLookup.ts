import { db, hasImportedDictionary, lookupFrequencyRank, type JmdictEntryItem, type ImportKind } from '../../db/db';
import type { DictionaryEntry } from '../../core/languagePack';
import { JAPANESE_DICTIONARY_SAMPLE } from './dictionaryData';
import { JAPANESE_KANJI_DATABASE } from './kanjiData';
import { deriveBandFromRank, deriveFrequencyInfo } from './jmdictFrequency';
import { collectNormalizedForms } from '../../core/textNormalize';
import {
  deinflectJapanese,
  explainJapaneseInflection,
  getJapaneseComponentMeaning,
  PROTECTED_JA_GRAMMAR_TOKENS,
  type ProtectedJaGrammarInfo,
} from './deinflector';

function buildProtectedGrammarEntry(
  info: ProtectedJaGrammarInfo,
  extraSample?: DictionaryEntry
): DictionaryEntry {
  return {
    id: `ja-grammar-${info.word}`,
    word: info.word,
    readings: [info.reading],
    meanings: info.meanings,
    partsOfSpeech: [info.badgeLabel],
    level: extraSample?.level || info.level,
    frequencyRank: extraSample?.frequencyRank,
    furiganaSegments: [{ text: info.word }],
    examples: extraSample?.examples,
    grammarNotes: extraSample?.grammarNotes || info.grammarNotes,
    sourceKind: 'dictionary',
    isSampleFallback: false,
  };
}

function determineEntryKind(item: JmdictEntryItem): ImportKind {
  if (item.kinds && item.kinds.length > 0) {
    if (item.kinds.includes('names')) return 'names';
    if (item.kinds.includes('kanji')) return 'kanji';
    if (item.kinds.includes('sentences')) return 'sentences';
    if (item.kinds.includes('dictionary')) return 'dictionary';
    return item.kinds[0];
  }
  // Detect by POS tags
  const allPos = item.senses.flatMap((s) => s.partsOfSpeech).join(' ').toLowerCase();
  if (/name|surname|given|place|person|unclass|company|organization/.test(allPos)) {
    return 'names';
  }
  if (allPos.includes('kanji')) return 'kanji';
  if (allPos.includes('sentence')) return 'sentences';
  return 'dictionary';
}

function mapJmdictItemToEntry(
  item: JmdictEntryItem,
  requestedSurface: string,
  requestedLemma?: string
): DictionaryEntry {
  const readings = item.kana.map((k) => k.text).filter(Boolean);
  const meanings = item.senses.flatMap((s) => s.glosses);
  const partsOfSpeech = Array.from(new Set(item.senses.flatMap((s) => s.partsOfSpeech)));
  const kind = determineEntryKind(item);
  const freqInfo = deriveFrequencyInfo(item.priorityTags || [], item.frequencyRank);

  const prelimExplained =
    requestedSurface && item.primaryWord !== requestedSurface
      ? explainJapaneseInflection(requestedSurface, item.primaryWord)
      : undefined;

  const isConjugated = Boolean(
    requestedSurface &&
      item.primaryWord !== requestedSurface &&
      ((requestedLemma && requestedLemma === item.primaryWord) ||
        (prelimExplained && prelimExplained.reasons.length > 0) ||
        deinflectJapanese(requestedSurface).some(
          (c) => c.reasons.length > 0 && (c.lemma === item.primaryWord || readings.includes(c.lemma))
        ))
  );

  const explained = isConjugated ? prelimExplained : undefined;
  const hasFreq = Boolean(
    (item.frequencyRank && item.frequencyRank > 0) || (item.priorityTags && item.priorityTags.length > 0)
  );

  return {
    id: `jmdict-${item.id}`,
    word: item.primaryWord,
    readings,
    meanings,
    partsOfSpeech: partsOfSpeech.length > 0 ? partsOfSpeech : [kind === 'names' ? 'Name' : 'Word'],
    frequencyBand: hasFreq ? item.frequencyBand || freqInfo.frequencyBand : undefined,
    frequencyRank: item.frequencyRank || freqInfo.frequencyRank,
    priorityBadge: hasFreq ? freqInfo.priorityBadge : undefined,
    level: item.jlptLevel,
    priorityTags: item.priorityTags,
    isSampleFallback: false,
    sourceKind: kind,
    importIds: item.importIds,
    ...(item.examples && item.examples.length > 0 ? { examples: item.examples } : {}),
    conjugatedForm: isConjugated ? requestedSurface : undefined,
    inflectedSurface: isConjugated ? requestedSurface : undefined,
    grammarSuffix: explained?.grammarSuffix,
    grammarMeaning: explained?.grammarMeaning,
    grammarSteps: explained?.grammarSteps?.length ? explained.grammarSteps : undefined,
  };
}

async function attachStandaloneFrequencyToJa(
  languageCode: string,
  terms: string[],
  primary: DictionaryEntry | null,
  allEntries: DictionaryEntry[]
): Promise<void> {
  if (!primary && allEntries.length === 0) return;
  try {
    const queryTerms = Array.from(
      new Set([
        ...terms,
        ...(primary ? [primary.word, ...(primary.readings || [])] : []),
      ].filter(Boolean))
    );
    const freqRow = await lookupFrequencyRank(languageCode, queryTerms);
    if (!freqRow || !freqRow.rank || freqRow.rank <= 0) return;

    const apply = (entry: DictionaryEntry) => {
      if (!entry.frequencyRank || freqRow.rank < entry.frequencyRank) {
        entry.frequencyRank = freqRow.rank;
        entry.frequencyBand = deriveBandFromRank(freqRow.rank);
      } else if (!entry.frequencyBand && entry.frequencyRank > 0) {
        entry.frequencyBand = deriveBandFromRank(entry.frequencyRank);
      }
    };

    if (primary) apply(primary);
    for (const entry of allEntries) apply(entry);
  } catch {
    // Ignore DB errors in non-DB test contexts
  }
}

export function lookupSampleDictionary(
  cleanWord: string,
  cleanLemma?: string
): DictionaryEntry | null {
  const protectedInfo = PROTECTED_JA_GRAMMAR_TOKENS[cleanWord];
  if (protectedInfo && (!cleanLemma || cleanLemma === cleanWord)) {
    const sampleHit = JAPANESE_DICTIONARY_SAMPLE.find((e) => e.word === cleanWord);
    return buildProtectedGrammarEntry(protectedInfo, sampleHit);
  }

  let found: DictionaryEntry | null = null;
  let matchedLemma = cleanLemma;

  if (cleanLemma) {
    found =
      JAPANESE_DICTIONARY_SAMPLE.find(
        (e) => e.word === cleanLemma || e.readings.includes(cleanLemma)
      ) || null;
  }
  if (!found) {
    found =
      JAPANESE_DICTIONARY_SAMPLE.find(
        (e) => e.word === cleanWord || e.readings.includes(cleanWord)
      ) || null;
  }
  if (!found && cleanWord) {
    const deinflected = deinflectJapanese(cleanWord);
    for (const cand of deinflected) {
      const hit = JAPANESE_DICTIONARY_SAMPLE.find(
        (e) => e.word === cand.lemma || e.readings.includes(cand.lemma)
      );
      if (hit) {
        found = hit;
        matchedLemma = hit.word;
        break;
      }
    }
  }
  if (!found) {
    found =
      JAPANESE_DICTIONARY_SAMPLE.find(
        (e) => cleanWord.includes(e.word) || (cleanLemma && cleanLemma.includes(e.word))
      ) || null;
  }
  if (!found && cleanWord) {
    const compGloss = getJapaneseComponentMeaning(cleanWord, cleanLemma);
    if (compGloss) {
      return {
        id: `ja-particle-${cleanWord}`,
        word: cleanWord,
        readings: [cleanWord],
        meanings: [compGloss],
        partsOfSpeech: ['Particle / Auxiliary'],
        sourceKind: 'dictionary',
        isSampleFallback: true,
      };
    }
  }
  if (!found && cleanWord.length === 1 && JAPANESE_KANJI_DATABASE[cleanWord]) {
    const k = JAPANESE_KANJI_DATABASE[cleanWord];
    return {
      id: `kanji-${cleanWord}`,
      word: cleanWord,
      readings: [...(k.readings.on || []), ...(k.readings.kun || [])],
      meanings: k.meanings,
      partsOfSpeech: ['Kanji'],
      level: k.jlptLevel,
      frequencyRank: k.frequencyRank,
      kanjiBreakdown: [k],
      sourceKind: 'kanji',
      isSampleFallback: true,
    };
  }

  if (found) {
    const freqInfo = deriveFrequencyInfo(found.priorityTags || [], found.frequencyRank);
    const isConjugated =
      (matchedLemma && matchedLemma !== cleanWord && matchedLemma === found.word) ||
      (found.word !== cleanWord && !found.readings.includes(cleanWord));
    const explained = isConjugated
      ? explainJapaneseInflection(cleanWord, found.word)
      : undefined;
    return {
      ...found,
      sourceKind: 'dictionary',
      isSampleFallback: true,
      frequencyBand: found.frequencyBand || freqInfo.frequencyBand,
      priorityBadge: freqInfo.priorityBadge,
      conjugatedForm: isConjugated ? cleanWord : undefined,
      inflectedSurface: isConjugated ? cleanWord : undefined,
      grammarSuffix: explained?.grammarSuffix,
      grammarMeaning: explained?.grammarMeaning,
      grammarSteps: explained?.grammarSteps?.length ? explained.grammarSteps : undefined,
    };
  }

  return null;
}

function isSentenceEntry(item: JmdictEntryItem): boolean {
  return Boolean(item.kinds?.includes('sentences')) || determineEntryKind(item) === 'sentences';
}

function jmdictItemToExampleSentence(item: JmdictEntryItem): {
  original: string;
  translation: string;
  reading?: string;
} | null {
  const original = item.primaryWord?.trim();
  if (!original) return null;
  const translation = item.senses?.[0]?.glosses?.[0]?.trim() || '';
  const reading = item.primaryReading?.trim() || undefined;
  return { original, translation, ...(reading ? { reading } : {}) };
}

async function fetchSentenceExamplesByTerms(
  terms: string[],
  languageCode: string
): Promise<Array<{ original: string; translation: string; reading?: string }>> {
  const queryForms = collectNormalizedForms(terms.filter(Boolean), languageCode);
  if (queryForms.length === 0) return [];
  try {
    const rows = await db.jmdictEntries.where('forms').anyOf(queryForms).toArray();
    const out: Array<{ original: string; translation: string; reading?: string }> = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (r.languageCode && r.languageCode !== languageCode) continue;
      if (!isSentenceEntry(r)) continue;
      const ex = jmdictItemToExampleSentence(r);
      if (ex && !seen.has(ex.original)) {
        seen.add(ex.original);
        out.push(ex);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function mergeExamplesUnique(
  ...lists: Array<Array<{ original: string; translation: string; reading?: string }> | undefined>
): Array<{ original: string; translation: string; reading?: string }> {
  const out: Array<{ original: string; translation: string; reading?: string }> = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const ex of list) {
      if (!ex.original || seen.has(ex.original)) continue;
      seen.add(ex.original);
      out.push(ex);
    }
  }
  return out;
}

/**
 * Searches across all installed imports of the active language.
 * Imports of kind 'sentences' are NEVER returned as dictionary entries or titles —
 * they only populate `examples` for matching headwords/lemmas.
 */
export async function lookupJmdict(
  surface: string,
  lemma?: string,
  reading?: string,
  languageCode = 'ja'
): Promise<{
  primaryEntry: DictionaryEntry | null;
  allEntries: DictionaryEntry[];
  groupedResults: {
    words: DictionaryEntry[];
    names: DictionaryEntry[];
    kanji: DictionaryEntry[];
    examples: DictionaryEntry[];
  };
  isSampleFallback: boolean;
}> {
  const cleanSurface = surface.trim();
  const cleanLemma = lemma?.trim();
  const cleanReading = reading?.trim();

  // Protect standalone 1–2 kana grammatical particles and copulas from false kanji homonyms
  // (e.g. never map standalone "な" to 菜 "vegetables").
  const protectedInfo = languageCode === 'ja' ? PROTECTED_JA_GRAMMAR_TOKENS[cleanSurface] : undefined;
  if (protectedInfo && (!cleanLemma || cleanLemma === cleanSurface)) {
    const sampleHit = JAPANESE_DICTIONARY_SAMPLE.find((e) => e.word === cleanSurface);
    const primary = buildProtectedGrammarEntry(protectedInfo, sampleHit);
    const sentenceExamples = await fetchSentenceExamplesByTerms(
      [cleanSurface, ...(cleanLemma ? [cleanLemma] : [])],
      languageCode
    );
    if (sentenceExamples.length > 0) {
      primary.examples = mergeExamplesUnique(primary.examples, sentenceExamples);
    }
    return {
      primaryEntry: primary,
      allEntries: [primary],
      groupedResults: {
        words: [primary],
        names: [],
        kanji: [],
        examples: [],
      },
      isSampleFallback: false,
    };
  }

  // Check if a real dictionary/names/kanji import exists for this language (excludes 'sentences')
  const hasImported = await hasImportedDictionary(languageCode);

  if (!hasImported) {
    const sampleEntry = lookupSampleDictionary(cleanSurface, cleanLemma);
    const kanjiMatches: DictionaryEntry[] = [];
    if (cleanSurface.length === 1 && JAPANESE_KANJI_DATABASE[cleanSurface]) {
      const k = JAPANESE_KANJI_DATABASE[cleanSurface];
      kanjiMatches.push({
        id: `kanji-${cleanSurface}`,
        word: cleanSurface,
        readings: [...(k.readings.on || []), ...(k.readings.kun || [])],
        meanings: k.meanings,
        partsOfSpeech: ['Kanji'],
        level: k.jlptLevel,
        frequencyRank: k.frequencyRank,
        kanjiBreakdown: [k],
        sourceKind: 'kanji',
        isSampleFallback: true,
      });
    }

    const exampleTerms = [
      cleanSurface,
      ...(cleanLemma ? [cleanLemma] : []),
      ...(sampleEntry ? [sampleEntry.word, ...(sampleEntry.readings || [])] : []),
    ];
    const sentenceExamples = await fetchSentenceExamplesByTerms(exampleTerms, languageCode);

    if (sampleEntry) {
      if (sentenceExamples.length > 0) {
        sampleEntry.examples = mergeExamplesUnique(sampleEntry.examples, sentenceExamples);
      }
      const words = [sampleEntry];
      await attachStandaloneFrequencyToJa(
        languageCode,
        [cleanSurface, ...(cleanLemma ? [cleanLemma] : [])],
        sampleEntry,
        words
      );
      return {
        primaryEntry: sampleEntry,
        allEntries: words,
        groupedResults: {
          words,
          names: [],
          kanji: kanjiMatches,
          examples: [],
        },
        isSampleFallback: true,
      };
    }

    if (sentenceExamples.length > 0) {
      const headword = cleanLemma || cleanSurface;
      const carrier: DictionaryEntry = {
        id: `no-def-${headword}`,
        word: headword,
        readings: cleanReading ? [cleanReading] : [],
        meanings: [],
        partsOfSpeech: [],
        examples: sentenceExamples,
        allEntries: [],
        groupedResults: {
          words: [],
          names: [],
          kanji: kanjiMatches,
          examples: [],
        },
        sourceKind: 'dictionary',
        isSampleFallback: true,
      };
      return {
        primaryEntry: carrier,
        allEntries: [],
        groupedResults: {
          words: [],
          names: [],
          kanji: kanjiMatches,
          examples: [],
        },
        isSampleFallback: true,
      };
    }

    return {
      primaryEntry: null,
      allEntries: [],
      groupedResults: {
        words: [],
        names: [],
        kanji: kanjiMatches,
        examples: [],
      },
      isSampleFallback: true,
    };
  }

  // Real dictionary entries only (dictionary, names, kanji) vs isolated sentence examples
  const matchesMap = new Map<string, { item: JmdictEntryItem; matchTier: number }>();
  const sentenceMap = new Map<string, { original: string; translation: string; reading?: string }>();

  const collectDbRows = (rows: JmdictEntryItem[], matchTier: number) => {
    for (const item of rows) {
      if (item.languageCode && item.languageCode !== languageCode) continue;
      if (isSentenceEntry(item)) {
        const ex = jmdictItemToExampleSentence(item);
        if (ex && !sentenceMap.has(ex.original)) {
          sentenceMap.set(ex.original, ex);
        }
        continue;
      }
      if (!matchesMap.has(item.id)) {
        matchesMap.set(item.id, { item, matchTier });
      }
    }
  };

  // 1. Exact & normalized surface search
  if (cleanSurface) {
    const surfaceForms = collectNormalizedForms([cleanSurface], languageCode);
    const surfaceMatches = await db.jmdictEntries.where('forms').anyOf(surfaceForms).toArray();
    collectDbRows(surfaceMatches, 1);
  }

  // 2. Lemma search
  if (cleanLemma && cleanLemma !== cleanSurface) {
    const lemmaForms = collectNormalizedForms([cleanLemma], languageCode);
    const lemmaMatches = await db.jmdictEntries.where('forms').anyOf(lemmaForms).toArray();
    collectDbRows(lemmaMatches, 2);
  }

  // 2b. Indexed packForms inflection-to-lemma search (O(1))
  if (cleanSurface) {
    try {
      const formRow = await db.packForms.get([languageCode, cleanSurface.toLowerCase()]);
      if (formRow && formRow.lemmas.length > 0) {
        const formLemmaMatches = await db.jmdictEntries
          .where('forms')
          .anyOf(formRow.lemmas)
          .toArray();
        collectDbRows(formLemmaMatches, 2);
      }
    } catch {
      // Ignore if packForms not yet populated
    }
  }

  // 2c. Backward-chaining rule-based Japanese deinflection search
  if (matchesMap.size === 0 && cleanSurface) {
    const deinfCandidates = deinflectJapanese(cleanSurface)
      .filter((c) => c.reasons.length > 0)
      .map((c) => c.lemma);
    if (deinfCandidates.length > 0) {
      const deinfMatches = await db.jmdictEntries
        .where('forms')
        .anyOf(Array.from(new Set(deinfCandidates)))
        .toArray();
      collectDbRows(deinfMatches, 2);
    }
  }

  // 3. Reading search
  if (cleanReading && cleanReading !== cleanSurface && cleanReading !== cleanLemma) {
    const readingMatches = await db.jmdictEntries.where('forms').equals(cleanReading).toArray();
    collectDbRows(readingMatches, 3);
  }

  // Fallback to sample dictionary ONLY if no real dictionary/names/kanji entries matched
  if (matchesMap.size === 0) {
    const sampleEntry = lookupSampleDictionary(cleanSurface, cleanLemma);
    const extraSentences = await fetchSentenceExamplesByTerms(
      [
        cleanSurface,
        ...(cleanLemma ? [cleanLemma] : []),
        ...(sampleEntry ? [sampleEntry.word, ...(sampleEntry.readings || [])] : []),
      ],
      languageCode
    );
    const mergedExamples = mergeExamplesUnique(
      sampleEntry?.examples,
      Array.from(sentenceMap.values()),
      extraSentences
    );

    if (sampleEntry) {
      if (mergedExamples.length > 0) {
        sampleEntry.examples = mergedExamples;
      }
      const words = [sampleEntry];
      await attachStandaloneFrequencyToJa(
        languageCode,
        [cleanSurface, ...(cleanLemma ? [cleanLemma] : [])],
        sampleEntry,
        words
      );
      return {
        primaryEntry: sampleEntry,
        allEntries: words,
        groupedResults: {
          words,
          names: [],
          kanji: [],
          examples: [],
        },
        isSampleFallback: true,
      };
    }

    if (mergedExamples.length > 0) {
      const headword = cleanLemma || cleanSurface;
      const carrier: DictionaryEntry = {
        id: `no-def-${headword}`,
        word: headword,
        readings: cleanReading ? [cleanReading] : [],
        meanings: [],
        partsOfSpeech: [],
        examples: mergedExamples,
        allEntries: [],
        groupedResults: { words: [], names: [], kanji: [], examples: [] },
        sourceKind: 'dictionary',
        isSampleFallback: true,
      };
      return {
        primaryEntry: carrier,
        allEntries: [],
        groupedResults: { words: [], names: [], kanji: [], examples: [] },
        isSampleFallback: true,
      };
    }

    return {
      primaryEntry: null,
      allEntries: [],
      groupedResults: { words: [], names: [], kanji: [], examples: [] },
      isSampleFallback: true,
    };
  }

  // Rank real entries by priorityScore & matchTier
  const ranked = Array.from(matchesMap.values()).sort((a, b) => {
    const scoreDiff = b.item.priorityScore - a.item.priorityScore;
    if (a.matchTier === b.matchTier) {
      return scoreDiff;
    }
    if (Math.abs(scoreDiff) >= 2500) {
      return scoreDiff;
    }
    return a.matchTier - b.matchTier;
  });

  const groupedResults = {
    words: [] as DictionaryEntry[],
    names: [] as DictionaryEntry[],
    kanji: [] as DictionaryEntry[],
    examples: [] as DictionaryEntry[],
  };

  const seenIds = new Set<string>();

  for (const { item } of ranked) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);

    const entry = mapJmdictItemToEntry(item, cleanSurface, cleanLemma);
    if (entry.sourceKind === 'names') {
      groupedResults.names.push(entry);
    } else if (entry.sourceKind === 'kanji') {
      groupedResults.kanji.push(entry);
    } else {
      groupedResults.words.push(entry);
    }
  }

  // If no kanji entry in DB for single character, try KANJIDIC sample
  if (cleanSurface.length === 1 && groupedResults.kanji.length === 0 && JAPANESE_KANJI_DATABASE[cleanSurface]) {
    const k = JAPANESE_KANJI_DATABASE[cleanSurface];
    groupedResults.kanji.push({
      id: `kanji-${cleanSurface}`,
      word: cleanSurface,
      readings: [...(k.readings.on || []), ...(k.readings.kun || [])],
      meanings: k.meanings,
      partsOfSpeech: ['Kanji'],
      level: k.jlptLevel,
      frequencyRank: k.frequencyRank,
      kanjiBreakdown: [k],
      sourceKind: 'kanji',
      isSampleFallback: true,
    });
  }

  // Real lookup order: dictionary words -> names -> kanji (never sentences)
  const allEntries: DictionaryEntry[] = [
    ...groupedResults.words,
    ...groupedResults.names,
    ...groupedResults.kanji,
  ];
  const primary = groupedResults.words[0] || groupedResults.names[0] || groupedResults.kanji[0] || null;

  if (primary) {
    const extraTermSentences = await fetchSentenceExamplesByTerms(
      [
        cleanSurface,
        ...(cleanLemma ? [cleanLemma] : []),
        primary.word,
        ...(primary.readings || []),
      ],
      languageCode
    );
    const mergedExamples = mergeExamplesUnique(
      primary.examples,
      Array.from(sentenceMap.values()),
      extraTermSentences
    );
    if (mergedExamples.length > 0) {
      primary.examples = mergedExamples;
    }
    primary.allEntries = allEntries;
    primary.groupedResults = groupedResults;
  }

  await attachStandaloneFrequencyToJa(
    languageCode,
    [cleanSurface, ...(cleanLemma ? [cleanLemma] : []), ...(cleanReading ? [cleanReading] : [])],
    primary,
    allEntries
  );

  return {
    primaryEntry: primary,
    allEntries,
    groupedResults,
    isSampleFallback: false,
  };
}
