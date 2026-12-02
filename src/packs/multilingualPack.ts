import { pinyin } from 'pinyin-pro';
import {
  type DictionaryEntry,
  type DifficultyLevelSystem,
  type ExampleSentence,
  type FuriganaSegment,
  type GrammarComponent,
  type GrammarPoint,
  type GrammarStep,
  type LanguagePack,
  type PackAssetManifestItem,
  type Token,
} from '../core/languagePack';
import { db, type JmdictEntryItem } from '../db/db';
import { deriveBandFromRank, deriveFrequencyInfo } from './japanese/jmdictFrequency';
import {
  FOLD_FORM_PREFIX,
  collectCapitalisationVariants,
  collectNormalizedForms,
  foldAccentInsensitive,
  normalizeExactSpelling,
  normalizeLookupKey,
} from '../core/textNormalize';
import { STARTER_LEXICONS, type StarterLexiconEntry } from './starterData';
import {
  deduplicateMandarinReadings,
  formatPinyinReading,
  formatPinyinSyllable,
  parsePinyinSyllables,
} from '../core/pinyinUtils';
import { romanizeKorean } from '../core/koreanRomanization';
import { turkishCandidates, type TurkishCandidate, type TurkishOptions } from '../core/turkishStemmer';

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

const HANZI_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const HANZI_SPAN_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]+/g;

// ---------------------------------------------------------------------------
// Mandarin Dictionary Cache (Forward Longest-Dictionary-Match)
// ---------------------------------------------------------------------------

let zhLexiconCache: {
  words: Set<string>;
  maxLen: number;
  readingsByWord: Map<string, string>;
} | null = null;

export function invalidateMandarinLexiconCache(): void {
  zhLexiconCache = null;
}

function getStarterZhHeadwords(): {
  words: Set<string>;
  maxLen: number;
  readingsByWord: Map<string, string>;
} {
  const words = new Set<string>();
  const readingsByWord = new Map<string, string>();
  let maxLen = 2;
  for (const entry of STARTER_LEXICONS.zh || []) {
    if (entry.word.length >= 2 && HANZI_REGEX.test(entry.word)) {
      words.add(entry.word);
      if (entry.word.length > maxLen) maxLen = Math.min(12, entry.word.length);
    }
    const rawR = entry.readings?.[0];
    if (rawR && HANZI_REGEX.test(entry.word)) {
      const normalized = formatPinyinReading(rawR, 'marks');
      if (normalized) readingsByWord.set(entry.word, normalized);
    }
  }
  return { words, maxLen, readingsByWord };
}

async function getMandarinLexiconCache(): Promise<{
  words: Set<string>;
  maxLen: number;
  readingsByWord: Map<string, string>;
}> {
  if (zhLexiconCache) return zhLexiconCache;

  const { words, maxLen: starterMax, readingsByWord } = getStarterZhHeadwords();
  let maxLen = starterMax;
  const bestScoreByWord = new Map<string, number>();

  try {
    const entries = await db.jmdictEntries.where('languageCode').equals('zh').toArray();
    for (const item of entries) {
      if (item.kinds?.includes('sentences')) continue;
      const score = item.priorityScore || 0;
      const rawReading = item.primaryReading || item.kana?.[0]?.text || '';
      const normReading = rawReading ? formatPinyinReading(rawReading, 'marks') : '';

      const registerWord = (w?: string) => {
        if (!w || !HANZI_REGEX.test(w)) return;
        if (w.length >= 2) {
          words.add(w);
          if (w.length <= 12 && w.length > maxLen) {
            maxLen = w.length;
          }
        }
        if (normReading) {
          const prevScore = bestScoreByWord.get(w);
          if (prevScore === undefined || score > prevScore) {
            bestScoreByWord.set(w, score);
            readingsByWord.set(w, normReading);
          }
        }
      };

      registerWord(item.primaryWord);
      for (const k of item.kanji || []) {
        registerWord(k.text);
      }
    }
  } catch {
    // Ignore DB errors in SSR/non-browser environments
  }

  zhLexiconCache = { words, maxLen, readingsByWord };
  return zhLexiconCache;
}

/**
 * Generates space-separated tone-marked Pinyin ruby segments for Mandarin text.
 * Uses the provided dictionary reading when available (aligned per Hanzi character),
 * falling back to `pinyin-pro` per-character readings only when not found.
 */
export function buildMandarinPinyinSegments(
  text: string,
  dictionaryReading?: string
): {
  reading: string;
  furiganaSegments?: FuriganaSegment[];
} {
  if (!text || !HANZI_REGEX.test(text)) {
    return { reading: '' };
  }

  const chars = Array.from(text);
  const hanziCount = chars.filter((c) => HANZI_REGEX.test(c)).length;

  // 1. Prefer exact dictionary reading when provided and syllable count aligns
  if (dictionaryReading && dictionaryReading.trim()) {
    const dictSyllables = parsePinyinSyllables(dictionaryReading);
    const validDictSyllables = dictSyllables.filter((s) => !s.raw && s.base);
    if (validDictSyllables.length > 0 && validDictSyllables.length === hanziCount) {
      const segments: FuriganaSegment[] = [];
      const readingParts: string[] = [];
      let sIdx = 0;

      for (const ch of chars) {
        if (HANZI_REGEX.test(ch)) {
          const py = formatPinyinSyllable(validDictSyllables[sIdx++], 'marks');
          segments.push({ text: ch, ruby: py });
          readingParts.push(py);
        } else {
          const last = segments[segments.length - 1];
          if (last && !last.ruby) {
            last.text += ch;
          } else {
            segments.push({ text: ch });
          }
        }
      }

      return {
        reading: readingParts.join(' '),
        furiganaSegments: segments.some((s) => Boolean(s.ruby)) ? segments : undefined,
      };
    }
  }

  // 2. Fallback to per-character pinyin-pro readings for words not found in dictionary
  const segments: FuriganaSegment[] = [];
  const readingParts: string[] = [];

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (HANZI_REGEX.test(ch)) {
      let py = '';
      try {
        py = String(pinyin(ch, { toneType: 'symbol' }) || '').trim();
      } catch {
        py = '';
      }
      if (py && py !== ch) {
        const formatted = formatPinyinReading(py, 'marks') || py;
        segments.push({ text: ch, ruby: formatted });
        readingParts.push(formatted);
      } else {
        segments.push({ text: ch });
      }
    } else {
      const last = segments[segments.length - 1];
      if (last && !last.ruby) {
        last.text += ch;
      } else {
        segments.push({ text: ch });
      }
    }
  }

  const fallbackReading =
    dictionaryReading && dictionaryReading.trim()
      ? formatPinyinReading(dictionaryReading, 'marks') || readingParts.join(' ')
      : readingParts.join(' ');

  return {
    reading: fallbackReading,
    furiganaSegments: segments.some((s) => Boolean(s.ruby)) ? segments : undefined,
  };
}

const HANGUL_RUN_RE = /([\uac00-\ud7a3]+)|([^\uac00-\ud7a3]+)/g;

/**
 * Builds FuriganaSegment[] for a Korean word/token using romanizeKorean() per Hangul run
 * while keeping spaces, numbers, and punctuation plain.
 */
export function buildKoreanRomanizationSegments(text: string): FuriganaSegment[] {
  if (!text) return [];
  if (!/[\uac00-\ud7a3]/.test(text)) return [{ text }];

  const segments: FuriganaSegment[] = [];
  HANGUL_RUN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HANGUL_RUN_RE.exec(text)) !== null) {
    if (m[1]) {
      segments.push({ text: m[1], ruby: romanizeKorean(m[1]) });
    } else if (m[2]) {
      segments.push({ text: m[2] });
    }
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Elision & Language-Specific Tokenization
// ---------------------------------------------------------------------------

const FR_ELISION_RE = /^(jusqu|lorsqu|puisqu|quoiqu|qu|l|d|j|c|s|n|m|t)['’](.+)$/i;
const IT_ELISION_RE = /^(quell|dell|nell|sull|dall|coll|all|dov|un|gl|l|d|c|s|n|m|t)['’](.+)$/i;
const FR_BARE_ELISION_RE = /^(jusqu|lorsqu|puisqu|quoiqu|qu|l|d|j|c|s|n|m|t)['’]$/i;
const IT_BARE_ELISION_RE = /^(quell|dell|nell|sull|dall|coll|all|dov|un|gl|l|d|c|s|n|m|t)['’]$/i;

const FR_ELISION_FULL_WORDS: Record<string, string[]> = {
  "j'": ['je'],
  "l'": ['le', 'la'],
  "d'": ['de'],
  "n'": ['ne'],
  "s'": ['se'],
  "c'": ['ce'],
  "m'": ['me'],
  "t'": ['te'],
  "qu'": ['que'],
  "jusqu'": ['jusque'],
  "lorsqu'": ['lorsque'],
  "puisqu'": ['puisque'],
  "quoiqu'": ['quoique'],
};

const IT_ELISION_FULL_WORDS: Record<string, string[]> = {
  "l'": ['lo', 'la'],
  "un'": ['una', 'uno'],
  "dell'": ['del', 'della', 'dello'],
  "all'": ['al', 'alla', 'allo', 'a'],
  "dov'": ['dove'],
  "c'": ['ci'],
  "quell'": ['quello', 'quella'],
  "sull'": ['sul', 'sulla', 'sullo'],
  "nell'": ['nel', 'nella', 'nello'],
  "dall'": ['dal', 'dalla', 'dallo'],
  "coll'": ['col', 'colla'],
  "gl'": ['gli'],
  "d'": ['di'],
  "s'": ['si'],
  "n'": ['ne'],
  "m'": ['mi'],
  "t'": ['ti'],
};

const ELISION_FALLBACK_ENTRIES: Record<
  string,
  Record<string, { meanings: string[]; pos: string[] }>
> = {
  fr: {
    je: { meanings: ['I (subject pronoun)'], pos: ['pronoun'] },
    le: { meanings: ['the (masculine singular); him, it'], pos: ['article', 'pronoun'] },
    la: { meanings: ['the (feminine singular); her, it'], pos: ['article', 'pronoun'] },
    de: { meanings: ['of, from'], pos: ['preposition'] },
    ne: { meanings: ['not (negative particle)'], pos: ['adverb'] },
    se: { meanings: ['oneself, himself, herself, themselves'], pos: ['pronoun'] },
    ce: { meanings: ['this, that, it'], pos: ['pronoun', 'determiner'] },
    me: { meanings: ['me, to me, myself'], pos: ['pronoun'] },
    te: { meanings: ['you, to you, yourself'], pos: ['pronoun'] },
    que: { meanings: ['that, which, whom, what'], pos: ['conjunction', 'pronoun'] },
    jusque: { meanings: ['until, as far as, up to'], pos: ['preposition'] },
    lorsque: { meanings: ['when'], pos: ['conjunction'] },
    puisque: { meanings: ['since, seeing that'], pos: ['conjunction'] },
    quoique: { meanings: ['although, even though'], pos: ['conjunction'] },
  },
  it: {
    lo: { meanings: ['the (masculine singular); him, it'], pos: ['article', 'pronoun'] },
    la: { meanings: ['the (feminine singular); her, it'], pos: ['article', 'pronoun'] },
    il: { meanings: ['the (masculine singular)'], pos: ['article'] },
    uno: { meanings: ['a, an; one'], pos: ['article', 'numeral'] },
    una: { meanings: ['a, an (feminine); one'], pos: ['article', 'numeral'] },
    del: { meanings: ['of the, some (masculine singular)'], pos: ['preposition', 'article'] },
    della: { meanings: ['of the, some (feminine singular)'], pos: ['preposition', 'article'] },
    dello: { meanings: ['of the, some (masculine singular)'], pos: ['preposition', 'article'] },
    a: { meanings: ['to, at, in'], pos: ['preposition'] },
    al: { meanings: ['to the, at the (masculine singular)'], pos: ['preposition', 'article'] },
    alla: { meanings: ['to the, at the (feminine singular)'], pos: ['preposition', 'article'] },
    allo: { meanings: ['to the, at the (masculine singular)'], pos: ['preposition', 'article'] },
    dove: { meanings: ['where'], pos: ['adverb'] },
    ci: { meanings: ['us, to us; there'], pos: ['pronoun', 'adverb'] },
    quello: { meanings: ['that (masculine)'], pos: ['determiner', 'pronoun'] },
    quella: { meanings: ['that (feminine)'], pos: ['determiner', 'pronoun'] },
    sul: { meanings: ['on the (masculine singular)'], pos: ['preposition', 'article'] },
    sulla: { meanings: ['on the (feminine singular)'], pos: ['preposition', 'article'] },
    sullo: { meanings: ['on the (masculine singular)'], pos: ['preposition', 'article'] },
    nel: { meanings: ['in the (masculine singular)'], pos: ['preposition', 'article'] },
    nella: { meanings: ['in the (feminine singular)'], pos: ['preposition', 'article'] },
    nello: { meanings: ['in the (masculine singular)'], pos: ['preposition', 'article'] },
    dal: { meanings: ['from the, by the (masculine singular)'], pos: ['preposition', 'article'] },
    dalla: { meanings: ['from the, by the (feminine singular)'], pos: ['preposition', 'article'] },
    dallo: { meanings: ['from the, by the (masculine singular)'], pos: ['preposition', 'article'] },
    col: { meanings: ['with the (masculine singular)'], pos: ['preposition', 'article'] },
    colla: { meanings: ['with the (feminine singular)'], pos: ['preposition', 'article'] },
    gli: { meanings: ['the (masculine plural); to him'], pos: ['article', 'pronoun'] },
    di: { meanings: ['of, from'], pos: ['preposition'] },
    si: { meanings: ['oneself, himself, herself, themselves'], pos: ['pronoun'] },
    ne: { meanings: ['of it, some, from there'], pos: ['pronoun', 'adverb'] },
    mi: { meanings: ['me, to me, myself'], pos: ['pronoun'] },
    ti: { meanings: ['you, to you, yourself'], pos: ['pronoun'] },
  },
};

function isBareElisionPrefix(langId: string, token: string): boolean {
  const clean = token.trim();
  if (langId === 'fr') return FR_BARE_ELISION_RE.test(clean);
  if (langId === 'it') return IT_BARE_ELISION_RE.test(clean);
  return false;
}

function splitElisionSegment(
  langId: string,
  segment: string,
  startIndex: number
): Array<{
  surface: string;
  startIndex: number;
  endIndex: number;
  isElisionPrefix?: boolean;
  isHyphen?: boolean;
}> {
  const re = langId === 'fr' ? FR_ELISION_RE : langId === 'it' ? IT_ELISION_RE : null;
  if (!re) {
    return [{ surface: segment, startIndex, endIndex: startIndex + segment.length }];
  }

  const m = re.exec(segment);
  if (!m || !m[2]) {
    return [{ surface: segment, startIndex, endIndex: startIndex + segment.length }];
  }

  const prefixWithAposLen = segment.length - m[2].length;
  const prefix = segment.slice(0, prefixWithAposLen);
  const rest = segment.slice(prefixWithAposLen);

  return [
    {
      surface: prefix,
      startIndex,
      endIndex: startIndex + prefix.length,
      isElisionPrefix: true,
    },
    {
      surface: rest,
      startIndex: startIndex + prefix.length,
      endIndex: startIndex + segment.length,
    },
  ];
}

function splitWordSegmentForLanguage(
  langId: string,
  segment: string,
  startIndex: number
): Array<{
  surface: string;
  startIndex: number;
  endIndex: number;
  isElisionPrefix?: boolean;
  isHyphen?: boolean;
}> {
  // Split hyphenated French questions and imperatives (peux-tu, est-ce, dis-moi, allez-vous, qu'est-ce)
  // while never splitting Italian clitics (dammi) or non-French hyphenated tokens.
  if (langId === 'fr' && segment.includes('-')) {
    const out: Array<{
      surface: string;
      startIndex: number;
      endIndex: number;
      isElisionPrefix?: boolean;
      isHyphen?: boolean;
    }> = [];
    const pieces = segment.split('-');
    let offset = startIndex;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      if (piece.length > 0) {
        out.push(...splitElisionSegment(langId, piece, offset));
        offset += piece.length;
      }
      if (i < pieces.length - 1) {
        out.push({
          surface: '-',
          startIndex: offset,
          endIndex: offset + 1,
          isHyphen: true,
        });
        offset += 1;
      }
    }
    return out;
  }

  return splitElisionSegment(langId, segment, startIndex);
}

function segmentTextFallback(text: string): Array<{ segment: string; index: number; isWordLike: boolean }> {
  const out: Array<{ segment: string; index: number; isWordLike: boolean }> = [];
  const regex = /([\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*)|([^\p{L}\p{N}]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    out.push({
      segment: m[0],
      index: m.index,
      isWordLike: Boolean(m[1]),
    });
  }
  return out;
}

const EDGE_PUNCT_RE = /^([.,!?;:"'()\[\]{}「」『』《》〈〉【】（）…—·<>~。！？、，．：；]+)?(.*?)([.,!?;:"'()\[\]{}「」『』《》〈〉【】（）…—·<>~。！？、，．：；]+)?$/;

/**
 * Space-delimited tokenizer for Korean (keeps each eojeol intact as ONE word token)
 * and Turkish (keeps each agglutinative word intact as ONE word token), separating only
 * attached leading/trailing punctuation while maintaining exact UTF-16 offsets.
 */
function tokenizeWhitespaceLanguage(langId: 'ko' | 'tr', text: string): Token[] {
  const tokens: Token[] = [];
  let tokenSeq = 0;
  let atSentenceStart = true;
  const chunkRe = /(\s+)|(\S+)/g;
  let m: RegExpExecArray | null;

  while ((m = chunkRe.exec(text)) !== null) {
    const chunk = m[0];
    const baseIdx = m.index;

    if (m[1]) {
      // Whitespace span
      if (/\r|\n/.test(chunk)) {
        atSentenceStart = true;
      }
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${baseIdx}`,
        surface: chunk,
        baseForm: chunk,
        isWord: false,
        isPunctuation: false,
        startIndex: baseIdx,
        endIndex: baseIdx + chunk.length,
      });
      continue;
    }

    const edgeMatch = EDGE_PUNCT_RE.exec(chunk);
    const leading = edgeMatch?.[1] || '';
    const core = edgeMatch?.[2] || '';
    const trailing = edgeMatch?.[3] || '';

    if (!core) {
      // Pure punctuation chunk
      if (/[.!?…]/.test(chunk)) {
        atSentenceStart = true;
      }
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${baseIdx}`,
        surface: chunk,
        baseForm: chunk,
        isWord: false,
        isPunctuation: true,
        startIndex: baseIdx,
        endIndex: baseIdx + chunk.length,
      });
      continue;
    }

    if (leading) {
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${baseIdx}`,
        surface: leading,
        baseForm: leading,
        isWord: false,
        isPunctuation: true,
        startIndex: baseIdx,
        endIndex: baseIdx + leading.length,
      });
    }

    const coreStart = baseIdx + leading.length;
    const coreEnd = coreStart + core.length;
    const trAposIdx = langId === 'tr' ? core.search(/['\u2019\u2018\u02bc`\u00b4]/) : -1;

    if (langId === 'tr' && trAposIdx > 0 && trAposIdx < core.length - 1) {
      const trBase = core.slice(0, trAposIdx);
      const trSuffix = core.slice(trAposIdx);
      const baseStarter = findStarterEntry('tr', trBase);
      const baseIsWord = /[\p{L}\p{N}]/u.test(trBase);
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${coreStart}`,
        surface: trBase,
        baseForm: baseStarter?.word || normalizeLookupKey(trBase, 'tr'),
        reading: baseStarter?.readings?.[0],
        isWord: baseIsWord,
        isPunctuation: !baseIsWord,
        ...(baseIsWord ? { isProperNoun: true } : {}),
        level: baseStarter?.level,
        frequencyRank: baseStarter?.frequencyRank,
        startIndex: coreStart,
        endIndex: coreStart + trAposIdx,
      });
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${coreStart + trAposIdx}`,
        surface: trSuffix,
        baseForm: normalizeLookupKey(trSuffix, 'tr'),
        partOfSpeech: 'Case ending',
        isWord: true,
        isPunctuation: false,
        startIndex: coreStart + trAposIdx,
        endIndex: coreEnd,
      });
      if (baseIsWord) {
        atSentenceStart = false;
      }
    } else {
      const starterEntry = findStarterEntry(langId, core);
      const coreIsWord = /[\p{L}\p{N}]/u.test(core);
      const isTrMidSentenceCapital =
        langId === 'tr' && coreIsWord && !atSentenceStart && /^\p{Lu}/u.test(core);

      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${coreStart}`,
        surface: core,
        baseForm: starterEntry?.word || (langId === 'tr' ? core.toLocaleLowerCase('tr').replace(/i\u0307/g, 'i') : core),
        reading: starterEntry?.readings?.[0],
        isWord: coreIsWord,
        isPunctuation: !coreIsWord,
        ...(isTrMidSentenceCapital ? { isProperNoun: true } : {}),
        level: starterEntry?.level,
        frequencyRank: starterEntry?.frequencyRank,
        startIndex: coreStart,
        endIndex: coreEnd,
      });
      if (coreIsWord) {
        atSentenceStart = false;
      }
    }

    if (trailing) {
      if (/[.!?…]/.test(trailing)) {
        atSentenceStart = true;
      }
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${coreEnd}`,
        surface: trailing,
        baseForm: trailing,
        isWord: false,
        isPunctuation: true,
        startIndex: coreEnd,
        endIndex: coreEnd + trailing.length,
      });
    }
  }

  return tokens;
}

/**
 * Mandarin tokenizer combining forward longest-dictionary-match over CC-CEDICT/starter
 * multi-character headwords with `Intl.Segmenter('zh', { granularity: 'word' })`.
 */
function tokenizeMandarinText(
  text: string,
  knownWords: Set<string>,
  maxWordLen: number,
  readingsByWord?: Map<string, string>
): Token[] {
  const tokens: Token[] = [];
  let tokenSeq = 0;

  const hasIntlSegmenter =
    typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function';
  const zhSegmenter = hasIntlSegmenter
    ? new (Intl as any).Segmenter('zh', { granularity: 'word' })
    : null;

  let cursor = 0;
  HANZI_SPAN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  const emitNonHanziSpan = (slice: string, offset: number) => {
    if (!slice) return;
    const segs = zhSegmenter
      ? Array.from(zhSegmenter.segment(slice) as Iterable<{ segment: string; index: number; isWordLike: boolean }>)
      : segmentTextFallback(slice);
    for (const seg of segs) {
      if (!seg.segment) continue;
      const start = offset + seg.index;
      const isPunct = !seg.isWordLike && /[^\s]/.test(seg.segment);
      tokens.push({
        id: `zh-tok-${tokenSeq++}-${start}`,
        surface: seg.segment,
        baseForm: seg.segment,
        isWord: Boolean(seg.isWordLike),
        isPunctuation: isPunct,
        startIndex: start,
        endIndex: start + seg.segment.length,
      });
    }
  };

  while ((match = HANZI_SPAN_REGEX.exec(text)) !== null) {
    if (match.index > cursor) {
      emitNonHanziSpan(text.slice(cursor, match.index), cursor);
    }

    const span = match[0];
    const spanOffset = match.index;

    // Precompute Intl.Segmenter word boundaries within this Hanzi span
    const intlByStart = new Map<number, string>();
    if (zhSegmenter) {
      for (const s of zhSegmenter.segment(span)) {
        if (s.segment && s.isWordLike) {
          intlByStart.set(s.index, s.segment);
        }
      }
    }

    let pos = 0;
    while (pos < span.length) {
      // 1. Forward longest-dictionary-match (>= 2 chars)
      let dictMatched = '';
      const upper = Math.min(maxWordLen, span.length - pos);
      for (let len = upper; len >= 2; len--) {
        const sub = span.slice(pos, pos + len);
        if (knownWords.has(sub)) {
          dictMatched = sub;
          break;
        }
      }

      let chosen = dictMatched;
      if (!chosen) {
        const seg = intlByStart.get(pos);
        if (seg && seg.length > 0) {
          // Ensure Intl.Segmenter segment doesn't cross into the start of a longer dictionary match
          let cutPos = seg.length;
          for (let inner = 1; inner < seg.length; inner++) {
            const innerUpper = Math.min(maxWordLen, span.length - (pos + inner));
            let innerHasMatch = false;
            for (let len = innerUpper; len >= 2; len--) {
              if (knownWords.has(span.slice(pos + inner, pos + inner + len))) {
                innerHasMatch = true;
                break;
              }
            }
            if (innerHasMatch) {
              cutPos = inner;
              break;
            }
          }
          chosen = span.slice(pos, pos + cutPos);
        } else {
          chosen = span.slice(pos, pos + 1);
        }
      }

      const startIndex = spanOffset + pos;
      const endIndex = startIndex + chosen.length;
      const starterEntry = findStarterEntry('zh', chosen);
      const dictReading =
        readingsByWord?.get(chosen) ||
        (starterEntry?.word === chosen ? starterEntry.readings?.[0] : undefined);
      const pyInfo = buildMandarinPinyinSegments(chosen, dictReading);

      tokens.push({
        id: `zh-tok-${tokenSeq++}-${startIndex}`,
        surface: chosen,
        baseForm: chosen,
        reading:
          chosen === '的'
            ? 'de'
            : pyInfo.reading || (dictReading ? formatPinyinReading(dictReading, 'marks') : ''),
        furiganaSegments: pyInfo.furiganaSegments,
        partOfSpeech: chosen === '的' ? 'Grammar Particle' : starterEntry?.partsOfSpeech?.[0],
        isWord: true,
        isPunctuation: false,
        level: chosen === '的' ? 'HSK 1' : starterEntry?.level,
        frequencyRank: chosen === '的' ? 1 : starterEntry?.frequencyRank,
        startIndex,
        endIndex,
      });

      pos += chosen.length;
    }

    cursor = match.index + span.length;
  }

  if (cursor < text.length) {
    emitNonHanziSpan(text.slice(cursor), cursor);
  }

  return tokens;
}

/**
 * Segments text with exact UTF-16 character offsets (`startIndex` / `endIndex`),
 * language-specific word grouping (Korean eojeol, Turkish agglutinative words, Mandarin
 * longest-dictionary-match + Intl.Segmenter, French/Italian non-lookupable elision prefixes),
 * and `pinyin-pro` ruby generation for Mandarin Chinese.
 */
export function tokenizeMultilingualText(
  langId: string,
  text: string,
  zhDictionaryWords?: { words: Set<string>; maxLen: number; readingsByWord?: Map<string, string> }
): Token[] {
  if (!text) return [];

  if (langId === 'ko' || langId === 'tr') {
    return tokenizeWhitespaceLanguage(langId, text);
  }

  if (langId === 'zh') {
    const dict = zhDictionaryWords || zhLexiconCache || getStarterZhHeadwords();
    return tokenizeMandarinText(text, dict.words, dict.maxLen, dict.readingsByWord);
  }

  let rawSegments: Array<{ segment: string; index: number; isWordLike: boolean }> = [];
  if (typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function') {
    try {
      const segmenter = new (Intl as any).Segmenter(langId, { granularity: 'word' });
      for (const seg of segmenter.segment(text)) {
        rawSegments.push({
          segment: seg.segment,
          index: seg.index,
          isWordLike: Boolean(seg.isWordLike),
        });
      }
    } catch {
      rawSegments = segmentTextFallback(text);
    }
  } else {
    rawSegments = segmentTextFallback(text);
  }

  const tokens: Token[] = [];
  let tokenSeq = 0;

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    if (!seg.segment) continue;

    if (!seg.isWordLike) {
      // Merge French/Italian elision like `l` + `'` + `arbre` when Intl.Segmenter splits on `'`
      const next = rawSegments[i + 1];
      const prevTok = tokens[tokens.length - 1];
      if (
        (langId === 'fr' || langId === 'it') &&
        (seg.segment === "'" || seg.segment === '’') &&
        prevTok &&
        next &&
        next.isWordLike &&
        /^(jusqu|lorsqu|puisqu|quoiqu|quell|dell|nell|sull|dall|coll|all|dov|un|gl|qu|l|d|j|c|s|n|m|t)$/i.test(
          prevTok.surface
        )
      ) {
        prevTok.surface += seg.segment;
        prevTok.endIndex += seg.segment.length;
        prevTok.baseForm = prevTok.surface.toLowerCase();
        // Keep elision prefix tappable (isWord: true) so tapping it shows e.g. j' -> je, l' -> le/la
        prevTok.isWord = true;
        prevTok.isPunctuation = false;
        prevTok.partOfSpeech = 'Elision';
        continue;
      }

      const isPunct = /[^\s]/.test(seg.segment);
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${seg.index}`,
        surface: seg.segment,
        baseForm: seg.segment,
        isWord: false,
        isPunctuation: isPunct,
        startIndex: seg.index,
        endIndex: seg.index + seg.segment.length,
      });
      continue;
    }

    const parts = splitWordSegmentForLanguage(langId, seg.segment, seg.index);
    for (const part of parts) {
      if (!part.surface) continue;

      if (part.isHyphen) {
        tokens.push({
          id: `${langId}-tok-${tokenSeq++}-${part.startIndex}`,
          surface: part.surface,
          baseForm: part.surface,
          isWord: false,
          isPunctuation: true,
          startIndex: part.startIndex,
          endIndex: part.endIndex,
        });
        continue;
      }

      if (part.isElisionPrefix) {
        tokens.push({
          id: `${langId}-tok-${tokenSeq++}-${part.startIndex}`,
          surface: part.surface,
          baseForm: part.surface.toLowerCase(),
          partOfSpeech: 'Elision',
          isWord: true,
          isPunctuation: false,
          startIndex: part.startIndex,
          endIndex: part.endIndex,
        });
        continue;
      }

      const starterEntry = findStarterEntry(langId, part.surface);
      tokens.push({
        id: `${langId}-tok-${tokenSeq++}-${part.startIndex}`,
        surface: part.surface,
        baseForm: starterEntry?.word || part.surface.toLowerCase(),
        reading: starterEntry?.readings?.[0],
        isWord: true,
        isPunctuation: false,
        level: starterEntry?.level,
        frequencyRank: starterEntry?.frequencyRank,
        startIndex: part.startIndex,
        endIndex: part.endIndex,
      });
    }
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Language-Specific Normalization & Stemming Candidates
// ---------------------------------------------------------------------------

function stripAccentsGerman(s: string): string {
  return s.replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u');
}

function generateGermanCandidates(word: string): string[] {
  const out = new Set<string>();
  const lower = word.toLowerCase();

  // Prefix ge- for past participles (gelernt -> lernen, gemacht -> machen)
  if (lower.startsWith('ge') && lower.length > 5) {
    const inner = lower.slice(2);
    if (inner.endsWith('t') && inner.length - 1 >= 3) {
      const stem = inner.slice(0, -1);
      out.add(`${stem}en`);
      out.add(`${stem}n`);
    } else if (inner.endsWith('en') && inner.length >= 4) {
      out.add(inner);
    }
  }

  const suffixes = [
    'test', 'ten', 'tet', 'sten', 'ste', 'ster', 'stes', 'stem',
    'en', 'er', 'es', 'em', 'st', 'te', 'e', 'n', 's', 't',
  ];
  for (const suf of suffixes) {
    if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
      const stem = lower.slice(0, -suf.length);
      out.add(stem);
      out.add(stem.charAt(0).toUpperCase() + stem.slice(1));
      out.add(`${stem}en`);
      const unumlaut = stripAccentsGerman(stem);
      if (unumlaut !== stem) {
        out.add(unumlaut);
        out.add(unumlaut.charAt(0).toUpperCase() + unumlaut.slice(1));
      }
    }
  }
  return Array.from(out);
}

function generateRomanceOrDutchCandidates(langId: string, word: string): string[] {
  const clean = word.replace(
    /^(jusqu|lorsqu|puisqu|quoiqu|quell|dell|nell|sull|dall|coll|all|dov|un|gl|qu|l|d|j|c|s|n|m|t)['’]/i,
    ''
  );
  const lower = clean.toLowerCase();
  const out = new Set<string>();
  if (clean !== word) out.add(clean);
  if (lower !== word.toLowerCase()) out.add(lower);

  if (langId === 'fr') {
    const frIrregAdj: Array<[string, string]> = [
      ['belles', 'beau'], ['belle', 'beau'],
      ['nouvelles', 'nouveau'], ['nouvelle', 'nouveau'],
      ['vieilles', 'vieux'], ['vieille', 'vieux'],
      ['folles', 'fou'], ['folle', 'fou'],
      ['molles', 'mou'], ['molle', 'mou'],
    ];
    for (const [f, b] of frIrregAdj) {
      if (lower === f) out.add(b);
    }
    const frAdjFem: Array<[string, string]> = [
      ['euses', 'eux'], ['euse', 'eux'],
      ['ives', 'if'], ['ive', 'if'],
      ['nnes', 'n'], ['nne', 'n'],
      ['lles', 'l'], ['lle', 'l'],
      ['ttes', 't'], ['tte', 't'],
      ['ches', 'c'], ['che', 'c'],
    ];
    for (const [fSuf, mSuf] of frAdjFem) {
      if (lower.endsWith(fSuf) && lower.length - fSuf.length >= 2) {
        out.add(`${lower.slice(0, -fSuf.length)}${mSuf}`);
      }
    }
    const sufs = ['aient', 'ions', 'iez', 'ons', 'ez', 'ent', 'ais', 'ait', 'ées', 'és', 'ée', 'es', 'e', 's', 'x', 'é'];
    for (const suf of sufs) {
      if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
        const stem = lower.slice(0, -suf.length);
        out.add(stem);
        out.add(`${stem}er`);
        out.add(`${stem}ir`);
        out.add(`${stem}re`);
      }
    }
  } else if (langId === 'it') {
    const sufs = ['iamo', 'ate', 'ete', 'ite', 'ano', 'ono', 'ato', 'uto', 'ito', 'o', 'a', 'i', 'e'];
    for (const suf of sufs) {
      if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
        const stem = lower.slice(0, -suf.length);
        out.add(stem);
        out.add(`${stem}o`);
        out.add(`${stem}e`);
        out.add(`${stem}are`);
        out.add(`${stem}ere`);
        out.add(`${stem}ire`);
      }
    }
  } else if (langId === 'es') {
    const sufs = [
      'ábamos', 'iendo', 'amos', 'emos', 'imos', 'ando', 'ían', 'aba', 'ado', 'ido',
      'es', 'os', 'as', 'an', 'en', 'o', 'a', 'e', 's',
    ];
    for (const suf of sufs) {
      if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
        const stem = lower.slice(0, -suf.length);
        out.add(stem);
        out.add(`${stem}o`);
        out.add(`${stem}e`);
        out.add(`${stem}ar`);
        out.add(`${stem}er`);
        out.add(`${stem}ir`);
      }
    }
  } else if (langId === 'pt') {
    if (lower.endsWith('ões') && lower.length - 3 >= 3) {
      out.add(`${lower.slice(0, -3)}ão`);
    }
    const sufs = ['ávamos', 'íamos', 'amos', 'emos', 'imos', 'ando', 'endo', 'indo', 'ado', 'ido', 'es', 'os', 'as', 'am', 'em', 'o', 'a', 's'];
    for (const suf of sufs) {
      if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
        const stem = lower.slice(0, -suf.length);
        out.add(stem);
        out.add(`${stem}o`);
        out.add(`${stem}e`);
        out.add(`${stem}ar`);
        out.add(`${stem}er`);
        out.add(`${stem}ir`);
      }
    }
  } else if (langId === 'nl') {
    if (lower.startsWith('ge') && lower.length > 5) {
      const inner = lower.slice(2);
      if ((inner.endsWith('d') || inner.endsWith('t')) && inner.length - 1 >= 3) {
        out.add(`${inner.slice(0, -1)}en`);
      } else if (inner.length >= 3) {
        out.add(inner);
      }
    }
    if (lower.endsWith('e') && lower.length >= 4) {
      const stem = lower.slice(0, -1);
      // Dutch open-syllable vowel doubling in inflected adjectives (grote -> groot, hoge -> hoog, rode -> rood, boze -> boos)
      const openSyll = /^(.*[bcdfghjklmnpqrstvwxz])([aeiou])([bcdfghjklmnpqrstvwxz])$/.exec(stem);
      if (openSyll) {
        const [, head, v, c] = openSyll;
        const closedC = c === 'z' ? 's' : c === 'v' ? 'f' : c;
        out.add(`${head}${v}${v}${closedC}`);
      }
      if (stem.endsWith('v')) out.add(`${stem.slice(0, -1)}f`);
      if (stem.endsWith('z')) out.add(`${stem.slice(0, -1)}s`);
    }
    const sufs = ['den', 'ten', 'de', 'te', 'en', 'e', 's', 't'];
    for (const suf of sufs) {
      if (lower.endsWith(suf) && lower.length - suf.length >= 3) {
        const stem = lower.slice(0, -suf.length);
        out.add(stem);
        out.add(`${stem}en`);
      }
    }
  }
  return Array.from(out);
}

// ---------------------------------------------------------------------------
// Turkish Backward-Chaining Vowel-Harmony Suffix Analyzer
// ---------------------------------------------------------------------------

const TR_FRONT_VOWELS = new Set(['e', 'i', 'ö', 'ü']);
const TR_BACK_VOWELS = new Set(['a', 'ı', 'o', 'u']);
const TR_ROUNDED_VOWELS = new Set(['o', 'ö', 'u', 'ü']);

function lastTurkishVowel(str: string): string | null {
  for (let i = str.length - 1; i >= 0; i--) {
    const ch = str[i];
    if (TR_FRONT_VOWELS.has(ch) || TR_BACK_VOWELS.has(ch)) return ch;
  }
  return null;
}

interface TurkishSuffixRule {
  suf: string;
  harmony?: 'front' | 'back' | 'rounded-front' | 'rounded-back' | 'unrounded-front' | 'unrounded-back';
  kind: 'nominal' | 'verb' | 'verb-prog';
  meaning: string;
}

const TURKISH_SUFFIX_RULES: TurkishSuffixRule[] = ([
  // Verb tense/person
  { suf: 'iyorum', harmony: 'unrounded-front', kind: 'verb-prog', meaning: 'present continuous (I am -ing)' },
  { suf: 'ıyorum', harmony: 'unrounded-back', kind: 'verb-prog', meaning: 'present continuous (I am -ing)' },
  { suf: 'uyorum', harmony: 'rounded-back', kind: 'verb-prog', meaning: 'present continuous (I am -ing)' },
  { suf: 'üyorum', harmony: 'rounded-front', kind: 'verb-prog', meaning: 'present continuous (I am -ing)' },
  { suf: 'iyorsun', harmony: 'unrounded-front', kind: 'verb-prog', meaning: 'present continuous (you are -ing)' },
  { suf: 'ıyorsun', harmony: 'unrounded-back', kind: 'verb-prog', meaning: 'present continuous (you are -ing)' },
  { suf: 'uyorsun', harmony: 'rounded-back', kind: 'verb-prog', meaning: 'present continuous (you are -ing)' },
  { suf: 'üyorsun', harmony: 'rounded-front', kind: 'verb-prog', meaning: 'present continuous (you are -ing)' },
  { suf: 'iyoruz', harmony: 'unrounded-front', kind: 'verb-prog', meaning: 'present continuous (we are -ing)' },
  { suf: 'ıyoruz', harmony: 'unrounded-back', kind: 'verb-prog', meaning: 'present continuous (we are -ing)' },
  { suf: 'uyoruz', harmony: 'rounded-back', kind: 'verb-prog', meaning: 'present continuous (we are -ing)' },
  { suf: 'üyoruz', harmony: 'rounded-front', kind: 'verb-prog', meaning: 'present continuous (we are -ing)' },
  { suf: 'iyorlar', harmony: 'unrounded-front', kind: 'verb-prog', meaning: 'present continuous (they are -ing)' },
  { suf: 'ıyorlar', harmony: 'unrounded-back', kind: 'verb-prog', meaning: 'present continuous (they are -ing)' },
  { suf: 'uyorlar', harmony: 'rounded-back', kind: 'verb-prog', meaning: 'present continuous (they are -ing)' },
  { suf: 'üyorlar', harmony: 'rounded-front', kind: 'verb-prog', meaning: 'present continuous (they are -ing)' },
  { suf: 'iyor', harmony: 'unrounded-front', kind: 'verb-prog', meaning: 'present continuous (-ing)' },
  { suf: 'ıyor', harmony: 'unrounded-back', kind: 'verb-prog', meaning: 'present continuous (-ing)' },
  { suf: 'uyor', harmony: 'rounded-back', kind: 'verb-prog', meaning: 'present continuous (-ing)' },
  { suf: 'üyor', harmony: 'rounded-front', kind: 'verb-prog', meaning: 'present continuous (-ing)' },
  { suf: 'eceğim', harmony: 'front', kind: 'verb', meaning: 'future tense (I will)' },
  { suf: 'acağım', harmony: 'back', kind: 'verb', meaning: 'future tense (I will)' },
  { suf: 'eceksin', harmony: 'front', kind: 'verb', meaning: 'future tense (you will)' },
  { suf: 'acaksın', harmony: 'back', kind: 'verb', meaning: 'future tense (you will)' },
  { suf: 'ecek', harmony: 'front', kind: 'verb', meaning: 'future tense' },
  { suf: 'acak', harmony: 'back', kind: 'verb', meaning: 'future tense' },
  { suf: 'miş', harmony: 'unrounded-front', kind: 'verb', meaning: 'reported / inferential past' },
  { suf: 'mış', harmony: 'unrounded-back', kind: 'verb', meaning: 'reported / inferential past' },
  { suf: 'muş', harmony: 'rounded-back', kind: 'verb', meaning: 'reported / inferential past' },
  { suf: 'müş', harmony: 'rounded-front', kind: 'verb', meaning: 'reported / inferential past' },
  { suf: 'di', harmony: 'unrounded-front', kind: 'verb', meaning: 'past tense' },
  { suf: 'dı', harmony: 'unrounded-back', kind: 'verb', meaning: 'past tense' },
  { suf: 'du', harmony: 'rounded-back', kind: 'verb', meaning: 'past tense' },
  { suf: 'dü', harmony: 'rounded-front', kind: 'verb', meaning: 'past tense' },
  { suf: 'ti', harmony: 'unrounded-front', kind: 'verb', meaning: 'past tense' },
  { suf: 'tı', harmony: 'unrounded-back', kind: 'verb', meaning: 'past tense' },
  { suf: 'tu', harmony: 'rounded-back', kind: 'verb', meaning: 'past tense' },
  { suf: 'tü', harmony: 'rounded-front', kind: 'verb', meaning: 'past tense' },

  // Possessive + Case + Plural
  { suf: 'lerimiz', harmony: 'front', kind: 'nominal', meaning: 'plural + our' },
  { suf: 'larımız', harmony: 'back', kind: 'nominal', meaning: 'plural + our' },
  { suf: 'lerin', harmony: 'front', kind: 'nominal', meaning: 'plural + your / of' },
  { suf: 'ların', harmony: 'back', kind: 'nominal', meaning: 'plural + your / of' },
  { suf: 'leri', harmony: 'front', kind: 'nominal', meaning: 'plural + their / accusative' },
  { suf: 'ları', harmony: 'back', kind: 'nominal', meaning: 'plural + their / accusative' },
  { suf: 'imiz', harmony: 'unrounded-front', kind: 'nominal', meaning: 'our' },
  { suf: 'ımız', harmony: 'unrounded-back', kind: 'nominal', meaning: 'our' },
  { suf: 'umuz', harmony: 'rounded-back', kind: 'nominal', meaning: 'our' },
  { suf: 'ümüz', harmony: 'rounded-front', kind: 'nominal', meaning: 'our' },
  { suf: 'iniz', harmony: 'unrounded-front', kind: 'nominal', meaning: 'your (plural / formal)' },
  { suf: 'ınız', harmony: 'unrounded-back', kind: 'nominal', meaning: 'your (plural / formal)' },
  { suf: 'unuz', harmony: 'rounded-back', kind: 'nominal', meaning: 'your (plural / formal)' },
  { suf: 'ünüz', harmony: 'rounded-front', kind: 'nominal', meaning: 'your (plural / formal)' },
  { suf: 'den', harmony: 'front', kind: 'nominal', meaning: 'from' },
  { suf: 'dan', harmony: 'back', kind: 'nominal', meaning: 'from' },
  { suf: 'ten', harmony: 'front', kind: 'nominal', meaning: 'from' },
  { suf: 'tan', harmony: 'back', kind: 'nominal', meaning: 'from' },
  { suf: 'nde', harmony: 'front', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'nda', harmony: 'back', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'de', harmony: 'front', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'da', harmony: 'back', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'te', harmony: 'front', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'ta', harmony: 'back', kind: 'nominal', meaning: 'in / at / on' },
  { suf: 'nin', harmony: 'unrounded-front', kind: 'nominal', meaning: "your / of ('s)" },
  { suf: 'nın', harmony: 'unrounded-back', kind: 'nominal', meaning: "your / of ('s)" },
  { suf: 'nun', harmony: 'rounded-back', kind: 'nominal', meaning: "your / of ('s)" },
  { suf: 'nün', harmony: 'rounded-front', kind: 'nominal', meaning: "your / of ('s)" },
  { suf: 'yle', harmony: 'front', kind: 'nominal', meaning: 'with / by means of' },
  { suf: 'yla', harmony: 'back', kind: 'nominal', meaning: 'with / by means of' },
  { suf: 'ler', harmony: 'front', kind: 'nominal', meaning: 'plural' },
  { suf: 'lar', harmony: 'back', kind: 'nominal', meaning: 'plural' },
  { suf: 'ye', harmony: 'front', kind: 'nominal', meaning: 'to / toward' },
  { suf: 'ya', harmony: 'back', kind: 'nominal', meaning: 'to / toward' },
  { suf: 'yi', harmony: 'unrounded-front', kind: 'nominal', meaning: 'specific object (accusative)' },
  { suf: 'yı', harmony: 'unrounded-back', kind: 'nominal', meaning: 'specific object (accusative)' },
  { suf: 'yu', harmony: 'rounded-back', kind: 'nominal', meaning: 'specific object (accusative)' },
  { suf: 'yü', harmony: 'rounded-front', kind: 'nominal', meaning: 'specific object (accusative)' },
  { suf: 'in', harmony: 'unrounded-front', kind: 'nominal', meaning: 'your / of' },
  { suf: 'ın', harmony: 'unrounded-back', kind: 'nominal', meaning: 'your / of' },
  { suf: 'un', harmony: 'rounded-back', kind: 'nominal', meaning: 'your / of' },
  { suf: 'ün', harmony: 'rounded-front', kind: 'nominal', meaning: 'your / of' },
  { suf: 'im', harmony: 'unrounded-front', kind: 'nominal', meaning: 'my' },
  { suf: 'ım', harmony: 'unrounded-back', kind: 'nominal', meaning: 'my' },
  { suf: 'um', harmony: 'rounded-back', kind: 'nominal', meaning: 'my' },
  { suf: 'üm', harmony: 'rounded-front', kind: 'nominal', meaning: 'my' },
  { suf: 'i', harmony: 'unrounded-front', kind: 'nominal', meaning: 'his/her/its / specific object' },
  { suf: 'ı', harmony: 'unrounded-back', kind: 'nominal', meaning: 'his/her/its / specific object' },
  { suf: 'u', harmony: 'rounded-back', kind: 'nominal', meaning: 'his/her/its / specific object' },
  { suf: 'ü', harmony: 'rounded-front', kind: 'nominal', meaning: 'his/her/its / specific object' },
  // Derivational adjective suffixes (-li/-lı/-lu/-lü: with/having, -siz/-sız/-suz/-süz: without)
  { suf: 'li', harmony: 'unrounded-front', kind: 'nominal', meaning: 'adjective suffix: with / having' },
  { suf: 'lı', harmony: 'unrounded-back', kind: 'nominal', meaning: 'adjective suffix: with / having' },
  { suf: 'lu', harmony: 'rounded-back', kind: 'nominal', meaning: 'adjective suffix: with / having' },
  { suf: 'lü', harmony: 'rounded-front', kind: 'nominal', meaning: 'adjective suffix: with / having' },
  { suf: 'siz', harmony: 'unrounded-front', kind: 'nominal', meaning: 'adjective suffix: without' },
  { suf: 'sız', harmony: 'unrounded-back', kind: 'nominal', meaning: 'adjective suffix: without' },
  { suf: 'suz', harmony: 'rounded-back', kind: 'nominal', meaning: 'adjective suffix: without' },
  { suf: 'süz', harmony: 'rounded-front', kind: 'nominal', meaning: 'adjective suffix: without' },

  { suf: 'e', harmony: 'front', kind: 'nominal', meaning: 'to / toward' },
  { suf: 'a', harmony: 'back', kind: 'nominal', meaning: 'to / toward' },
] as TurkishSuffixRule[]).sort((a, b) => b.suf.length - a.suf.length);

function checkTurkishHarmony(stem: string, harmony?: TurkishSuffixRule['harmony']): boolean {
  if (!harmony) return true;
  const v = lastTurkishVowel(stem);
  if (!v) return true;
  const isFront = TR_FRONT_VOWELS.has(v);
  const isRounded = TR_ROUNDED_VOWELS.has(v);

  switch (harmony) {
    case 'front':
      return isFront;
    case 'back':
      return !isFront;
    case 'rounded-front':
      return isFront && isRounded;
    case 'unrounded-front':
      return isFront && !isRounded;
    case 'rounded-back':
      return !isFront && isRounded;
    case 'unrounded-back':
      return !isFront && !isRounded;
  }
}

function reverseTurkishMutation(stem: string): string[] {
  const res = [stem];
  if (stem.endsWith('b')) res.push(stem.slice(0, -1) + 'p');
  if (stem.endsWith('c')) res.push(stem.slice(0, -1) + 'ç');
  if (stem.endsWith('d')) res.push(stem.slice(0, -1) + 't');
  if (stem.endsWith('ğ')) res.push(stem.slice(0, -1) + 'k');
  return res;
}

interface TurkishAnalysis {
  lemma: string;
  steps: GrammarStep[]; // ordered left-to-right (innermost -> outermost)
}

function generateTurkishAnalyses(word: string): TurkishAnalysis[] {
  const lower = word.toLocaleLowerCase('tr-TR');
  const bestByLemma = new Map<string, GrammarStep[]>();
  if (lower.length < 2) return [];

  const record = (lemma: string, reverseSteps: GrammarStep[]) => {
    const ordered = [...reverseSteps].reverse();
    const existing = bestByLemma.get(lemma);
    // Prefer fewest chained steps or longest root match
    if (!existing || ordered.length < existing.length) {
      bestByLemma.set(lemma, ordered);
    }
  };

  let frontier: Array<{ cur: string; reverseSteps: GrammarStep[] }> = [{ cur: lower, reverseSteps: [] }];
  for (let depth = 0; depth < 4; depth++) {
    const nextFrontier: Array<{ cur: string; reverseSteps: GrammarStep[] }> = [];
    for (const { cur, reverseSteps } of frontier) {
      for (const rule of TURKISH_SUFFIX_RULES) {
        if (!cur.endsWith(rule.suf)) continue;
        // Minimum stem length: 2 chars
        if (cur.length - rule.suf.length < 2) continue;

        const rawStem = cur.slice(0, -rule.suf.length);
        if (rule.kind !== 'verb-prog' && !checkTurkishHarmony(rawStem, rule.harmony)) {
          continue;
        }

        const nextStep: GrammarStep = { suffix: rule.suf, meaning: rule.meaning, kind: rule.kind };
        const nextReverseSteps = [...reverseSteps, nextStep];

        for (const candidate of reverseTurkishMutation(rawStem)) {
          if (candidate.length < 2) continue;
          if (!bestByLemma.has(candidate)) {
            record(candidate, nextReverseSteps);
            nextFrontier.push({ cur: candidate, reverseSteps: nextReverseSteps });
          }

          if (rule.kind === 'verb' || rule.kind === 'verb-prog') {
            const v = lastTurkishVowel(candidate);
            const inf = v && TR_FRONT_VOWELS.has(v) ? `${candidate}mek` : `${candidate}mak`;
            record(inf, nextReverseSteps);
            if (rule.kind === 'verb-prog') {
              if (rule.suf.startsWith('i')) record(`${candidate}emek`, nextReverseSteps);
              if (rule.suf.startsWith('ı')) record(`${candidate}amak`, nextReverseSteps);
              if (rule.suf.startsWith('u')) {
                record(`${candidate}umak`, nextReverseSteps);
                record(`${candidate}omak`, nextReverseSteps);
              }
              if (rule.suf.startsWith('ü')) {
                record(`${candidate}ümek`, nextReverseSteps);
                record(`${candidate}ömek`, nextReverseSteps);
              }
            }
          } else {
            const v = lastTurkishVowel(candidate);
            if (v) {
              record(TR_FRONT_VOWELS.has(v) ? `${candidate}mek` : `${candidate}mak`, nextReverseSteps);
            }
          }
        }
      }
    }
    if (nextFrontier.length === 0) break;
    frontier = nextFrontier.slice(0, 16);
  }

  // Sort longest lemma first so lookup prefers longest valid dictionary root
  return Array.from(bestByLemma.entries())
    .map(([lemma, steps]) => ({ lemma, steps }))
    .sort((a, b) => b.lemma.length - a.lemma.length);
}

export function generateTurkishCandidates(word: string): string[] {
  return generateTurkishAnalyses(word).map((a) => a.lemma);
}

const TURKISH_APOSTROPHE_CASE_ENDINGS: Record<string, string> = {
  da: 'locative (in, at)',
  de: 'locative (in, at)',
  ta: 'locative (in, at)',
  te: 'locative (in, at)',
  dan: 'ablative (from)',
  den: 'ablative (from)',
  tan: 'ablative (from)',
  ten: 'ablative (from)',
  a: 'dative (to)',
  e: 'dative (to)',
  ya: 'dative (to)',
  ye: 'dative (to)',
  ın: 'genitive (of)',
  in: 'genitive (of)',
  un: 'genitive (of)',
  ün: 'genitive (of)',
  nın: 'genitive (of)',
  nin: 'genitive (of)',
  nun: 'genitive (of)',
  nün: 'genitive (of)',
  ı: 'accusative (object marker)',
  i: 'accusative (object marker)',
  u: 'accusative (object marker)',
  ü: 'accusative (object marker)',
  yı: 'accusative (object marker)',
  yi: 'accusative (object marker)',
  yu: 'accusative (object marker)',
  yü: 'accusative (object marker)',
  la: 'instrumental (with)',
  le: 'instrumental (with)',
  yla: 'instrumental (with)',
  yle: 'instrumental (with)',
};

const TURKISH_STEMMER_CACHE = new Map<string, TurkishCandidate[]>();
const MAX_TURKISH_STEMMER_CACHE_SIZE = 5000;

export function getCachedTurkishCandidates(word: string, options?: TurkishOptions): TurkishCandidate[] {
  const normKey = normalizeLookupKey(word, 'tr');
  if (!normKey) return [];
  const cacheKey = `${normKey}|${options?.properNoun ? 'P' : 'N'}`;
  const cached = TURKISH_STEMMER_CACHE.get(cacheKey);
  if (cached) return cached;
  const computed = turkishCandidates(word, options);
  if (TURKISH_STEMMER_CACHE.size >= MAX_TURKISH_STEMMER_CACHE_SIZE) {
    const oldestKey = TURKISH_STEMMER_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      TURKISH_STEMMER_CACHE.delete(oldestKey);
    }
  }
  TURKISH_STEMMER_CACHE.set(cacheKey, computed);
  return computed;
}

// ---------------------------------------------------------------------------
// Korean Longest-First Particle & Verb-Ending Stripper (with Jamo Coda Handling)
// ---------------------------------------------------------------------------

interface KoreanRule {
  suf: string;
  meaning: string;
  kind: 'particle' | 'ending';
  steps?: GrammarStep[];
}

const KOREAN_PARTICLE_RULES: KoreanRule[] = ([
  { suf: '에서는', meaning: 'at / in (action location) + topic marker', kind: 'particle', steps: [{ suffix: '에서', meaning: 'at / in (action location) / from' }, { suffix: '는', meaning: 'topic marker' }] },
  { suf: '으로는', meaning: 'toward / by means of + topic marker', kind: 'particle', steps: [{ suffix: '으로', meaning: 'toward / by means of' }, { suffix: '는', meaning: 'topic marker' }] },
  { suf: '에게서', meaning: 'from (someone)', kind: 'particle' },
  { suf: '한테서', meaning: 'from (someone)', kind: 'particle' },
  { suf: '에서도', meaning: 'also at / in', kind: 'particle', steps: [{ suffix: '에서', meaning: 'at / in (action location) / from' }, { suffix: '도', meaning: 'also / too' }] },
  { suf: '으로도', meaning: 'also toward / by means of', kind: 'particle', steps: [{ suffix: '으로', meaning: 'toward / by means of' }, { suffix: '도', meaning: 'also / too' }] },
  { suf: '에게도', meaning: 'also to (someone)', kind: 'particle', steps: [{ suffix: '에게', meaning: 'to (someone)' }, { suffix: '도', meaning: 'also / too' }] },
  { suf: '부터', meaning: 'from / since', kind: 'particle' },
  { suf: '까지', meaning: 'until / up to', kind: 'particle' },
  { suf: '처럼', meaning: 'like / as', kind: 'particle' },
  { suf: '만큼', meaning: 'as much as', kind: 'particle' },
  { suf: '보다', meaning: 'than (comparison)', kind: 'particle' },
  { suf: '하고', meaning: 'and / with', kind: 'particle' },
  { suf: '에서', meaning: 'at / in (action location) / from', kind: 'particle' },
  { suf: '에게', meaning: 'to (someone)', kind: 'particle' },
  { suf: '한테', meaning: 'to (someone)', kind: 'particle' },
  { suf: '으로', meaning: 'toward / by means of', kind: 'particle' },
  { suf: '와', meaning: 'and / with', kind: 'particle' },
  { suf: '과', meaning: 'and / with', kind: 'particle' },
  { suf: '은', meaning: 'topic marker', kind: 'particle' },
  { suf: '는', meaning: 'topic marker', kind: 'particle' },
  { suf: '이', meaning: 'subject marker', kind: 'particle' },
  { suf: '가', meaning: 'subject marker', kind: 'particle' },
  { suf: '을', meaning: 'object marker', kind: 'particle' },
  { suf: '를', meaning: 'object marker', kind: 'particle' },
  { suf: '에', meaning: 'to / at / in', kind: 'particle' },
  { suf: '로', meaning: 'toward / by means of', kind: 'particle' },
  { suf: '도', meaning: 'also / too', kind: 'particle' },
  { suf: '만', meaning: 'only', kind: 'particle' },
  { suf: '의', meaning: "possessive ('s / of)", kind: 'particle' },
] as KoreanRule[]).sort((a, b) => b.suf.length - a.suf.length);

const KOREAN_VERB_ENDING_RULES: KoreanRule[] = ([
  { suf: '았습니다', meaning: 'past tense + formal polite', kind: 'ending', steps: [{ suffix: '았', meaning: 'past tense' }, { suffix: '습니다', meaning: 'formal polite' }] },
  { suf: '었습니다', meaning: 'past tense + formal polite', kind: 'ending', steps: [{ suffix: '었', meaning: 'past tense' }, { suffix: '습니다', meaning: 'formal polite' }] },
  { suf: '였습니다', meaning: 'past tense + formal polite', kind: 'ending', steps: [{ suffix: '였', meaning: 'past tense' }, { suffix: '습니다', meaning: 'formal polite' }] },
  { suf: '습니다', meaning: 'formal polite', kind: 'ending' },
  { suf: '습니까', meaning: 'formal polite question', kind: 'ending' },
  { suf: '았어요', meaning: 'past tense + polite', kind: 'ending', steps: [{ suffix: '았', meaning: 'past tense' }, { suffix: '어요', meaning: 'polite present' }] },
  { suf: '었어요', meaning: 'past tense + polite', kind: 'ending', steps: [{ suffix: '었', meaning: 'past tense' }, { suffix: '어요', meaning: 'polite present' }] },
  { suf: '였어요', meaning: 'past tense + polite', kind: 'ending', steps: [{ suffix: '였', meaning: 'past tense' }, { suffix: '어요', meaning: 'polite present' }] },
  { suf: '으세요', meaning: 'honorific polite / request', kind: 'ending' },
  { suf: '하세요', meaning: 'honorific polite / request', kind: 'ending' },
  { suf: '았어', meaning: 'past tense (casual)', kind: 'ending' },
  { suf: '었어', meaning: 'past tense (casual)', kind: 'ending' },
  { suf: '였어', meaning: 'past tense (casual)', kind: 'ending' },
  { suf: '았다', meaning: 'past tense', kind: 'ending' },
  { suf: '었다', meaning: 'past tense', kind: 'ending' },
  { suf: '였다', meaning: 'past tense', kind: 'ending' },
  { suf: '해요', meaning: 'polite present', kind: 'ending' },
  { suf: '아요', meaning: 'polite present', kind: 'ending' },
  { suf: '어요', meaning: 'polite present', kind: 'ending' },
  { suf: '여요', meaning: 'polite present', kind: 'ending' },
  { suf: '세요', meaning: 'honorific polite / request', kind: 'ending' },
  { suf: '지만', meaning: 'but / although', kind: 'ending' },
  { suf: '으면', meaning: 'if / when', kind: 'ending' },
  { suf: '니까', meaning: 'because / since', kind: 'ending' },
  { suf: '으니', meaning: 'because / since', kind: 'ending' },
  { suf: '고', meaning: 'and / ~ing', kind: 'ending' },
  { suf: '지', meaning: 'negative / confirmation', kind: 'ending' },
  { suf: '기', meaning: 'nominalizer (~ing)', kind: 'ending' },
  { suf: '는', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' },
  { suf: '은', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' },
  { suf: '을', meaning: 'future modifier', kind: 'ending' },
  { suf: '요', meaning: 'polite ending', kind: 'ending' },
  { suf: '아', meaning: 'casual present / connective', kind: 'ending' },
  { suf: '어', meaning: 'casual present / connective', kind: 'ending' },
  { suf: '여', meaning: 'casual present / connective', kind: 'ending' },
] as KoreanRule[]).sort((a, b) => b.suf.length - a.suf.length);

interface KoreanLightVerbTail {
  suf: string;
  verb: '하다' | '되다';
  isAttributiveModifier?: boolean;
  extraSteps?: GrammarStep[];
}

const KO_LIGHT_VERB_TAILS: KoreanLightVerbTail[] = ([
  { suf: '했습니다', verb: '하다', extraSteps: [{ suffix: 'ㅆ', meaning: 'past tense', kind: 'ending' }, { suffix: '습니다', meaning: 'formal polite', kind: 'ending' }] },
  { suf: '했어요', verb: '하다', extraSteps: [{ suffix: 'ㅆ', meaning: 'past tense', kind: 'ending' }, { suffix: '어요', meaning: 'polite present', kind: 'ending' }] },
  { suf: '했어', verb: '하다', extraSteps: [{ suffix: 'ㅆ어', meaning: 'past tense (casual)', kind: 'ending' }] },
  { suf: '했다', verb: '하다', extraSteps: [{ suffix: 'ㅆ다', meaning: 'past tense', kind: 'ending' }] },
  { suf: '합니다', verb: '하다', extraSteps: [{ suffix: 'ㅂ니다', meaning: 'formal polite', kind: 'ending' }] },
  { suf: '합니까', verb: '하다', extraSteps: [{ suffix: 'ㅂ니까', meaning: 'formal polite question', kind: 'ending' }] },
  { suf: '하세요', verb: '하다', extraSteps: [{ suffix: '세요', meaning: 'honorific polite / request', kind: 'ending' }] },
  { suf: '해요', verb: '하다', extraSteps: [{ suffix: '여요', meaning: 'polite present', kind: 'ending' }] },
  { suf: '해', verb: '하다', extraSteps: [{ suffix: '여', meaning: 'casual present', kind: 'ending' }] },
  { suf: '하고', verb: '하다', extraSteps: [{ suffix: '고', meaning: 'and / ~ing', kind: 'ending' }] },
  { suf: '하면', verb: '하다', extraSteps: [{ suffix: '면', meaning: 'if / when', kind: 'ending' }] },
  { suf: '하지', verb: '하다', extraSteps: [{ suffix: '지', meaning: 'negative / confirmation', kind: 'ending' }] },
  { suf: '하는', verb: '하다', isAttributiveModifier: true, extraSteps: [{ suffix: '는', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }] },
  { suf: '한', verb: '하다', isAttributiveModifier: true, extraSteps: [{ suffix: 'ㄴ', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }] },
  { suf: '할', verb: '하다', extraSteps: [{ suffix: 'ㄹ', meaning: 'future modifier', kind: 'ending' }] },
  { suf: '하다', verb: '하다' },
  { suf: '됐습니다', verb: '되다', extraSteps: [{ suffix: 'ㅆ', meaning: 'past tense', kind: 'ending' }, { suffix: '습니다', meaning: 'formal polite', kind: 'ending' }] },
  { suf: '됐어요', verb: '되다', extraSteps: [{ suffix: 'ㅆ', meaning: 'past tense', kind: 'ending' }, { suffix: '어요', meaning: 'polite present', kind: 'ending' }] },
  { suf: '됐어', verb: '되다', extraSteps: [{ suffix: 'ㅆ어', meaning: 'past tense (casual)', kind: 'ending' }] },
  { suf: '됐다', verb: '되다', extraSteps: [{ suffix: 'ㅆ다', meaning: 'past tense', kind: 'ending' }] },
  { suf: '됩니다', verb: '되다', extraSteps: [{ suffix: 'ㅂ니다', meaning: 'formal polite', kind: 'ending' }] },
  { suf: '됩니까', verb: '되다', extraSteps: [{ suffix: 'ㅂ니까', meaning: 'formal polite question', kind: 'ending' }] },
  { suf: '돼요', verb: '되다', extraSteps: [{ suffix: '어요', meaning: 'polite present', kind: 'ending' }] },
  { suf: '되고', verb: '되다', extraSteps: [{ suffix: '고', meaning: 'and / ~ing', kind: 'ending' }] },
  { suf: '되는', verb: '되다', isAttributiveModifier: true, extraSteps: [{ suffix: '는', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }] },
  { suf: '된', verb: '되다', isAttributiveModifier: true, extraSteps: [{ suffix: 'ㄴ', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }] },
  { suf: '될', verb: '되다', extraSteps: [{ suffix: 'ㄹ', meaning: 'future modifier', kind: 'ending' }] },
  { suf: '되다', verb: '되다' },
] as KoreanLightVerbTail[]).sort((a, b) => b.suf.length - a.suf.length);

function parseKoreanLightVerb(word: string): { nounStem: string; tail: KoreanLightVerbTail } | null {
  const clean = word.trim();
  if (clean.length < 3) return null;
  for (const tail of KO_LIGHT_VERB_TAILS) {
    if (clean.endsWith(tail.suf) && clean.length > tail.suf.length) {
      const nounStem = clean.slice(0, -tail.suf.length);
      if (nounStem.length >= 1) {
        return { nounStem, tail };
      }
    }
  }
  return null;
}

function stripHangulCoda(syllable: string, expectedCodaIndex: number): string | null {
  const code = syllable.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return null;
  const offset = code - 0xac00;
  const jong = offset % 28;
  if (jong !== expectedCodaIndex) return null;
  return String.fromCharCode(code - jong);
}

function getHangulParts(syllable: string): { cho: number; jung: number; jong: number } | null {
  const code = syllable.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return null;
  const offset = code - 0xac00;
  const jong = offset % 28;
  const jung = ((offset - jong) / 28) % 21;
  const cho = Math.floor((offset - jong) / 28 / 21);
  return { cho, jung, jong };
}

function composeHangul(cho: number, jung: number, jong = 0): string {
  return String.fromCharCode(0xac00 + (cho * 21 + jung) * 28 + jong);
}

function addKoreanVerbStemVariants(
  stem: string,
  steps: GrammarStep[],
  suffix: string,
  record: (lemma: string, suffix: string, steps: GrammarStep[]) => void
): void {
  if (!stem) return;
  record(`${stem}다`, suffix, steps);
  record(`${stem}하다`, suffix, steps);

  const last = stem.slice(-1);
  const prefix = stem.slice(0, -1);
  const parts = getHangulParts(last);
  if (!parts) return;

  // Past tense ㅆ (jong === 20) contractions: 갔 -> 가, 왔 -> 오, 했 -> 하, 셨 -> 시, 웠 -> 우
  if (parts.jong === 20) {
    const pastSteps: GrammarStep[] = [{ suffix: 'ㅆ', meaning: 'past tense' }, ...steps];
    const noCoda = composeHangul(parts.cho, parts.jung, 0);
    record(`${prefix}${noCoda}다`, suffix, pastSteps);
    if (parts.jung === 9) {
      record(`${prefix}${composeHangul(parts.cho, 8, 0)}다`, suffix, pastSteps);
    } else if (parts.jung === 1) {
      record(`${prefix}${composeHangul(parts.cho, 0, 0)}다`, suffix, pastSteps);
    } else if (parts.jung === 14) {
      record(`${prefix}${composeHangul(parts.cho, 13, 0)}다`, suffix, pastSteps);
    } else if (parts.jung === 6) {
      record(`${prefix}${composeHangul(parts.cho, 20, 0)}다`, suffix, pastSteps);
    }
  }

  // Vowel contractions without coda (jong === 0): 커 -> 크, 써 -> 쓰, 봐 -> 보, 와 -> 오, 해 -> 하, 배워 -> 배우
  if (parts.jong === 0) {
    if (parts.jung === 4) {
      record(`${prefix}${composeHangul(parts.cho, 18, 0)}다`, suffix, steps);
    } else if (parts.jung === 9) {
      record(`${prefix}${composeHangul(parts.cho, 8, 0)}다`, suffix, steps);
    } else if (parts.jung === 14) {
      record(`${prefix}${composeHangul(parts.cho, 13, 0)}다`, suffix, steps);
    } else if (parts.jung === 1) {
      record(`${prefix}${composeHangul(parts.cho, 0, 0)}다`, suffix, steps);
    } else if (parts.jung === 6) {
      record(`${prefix}${composeHangul(parts.cho, 20, 0)}다`, suffix, steps);
    }
  }
}

interface KoreanAnalysis {
  lemma: string;
  suffix: string;
  steps: GrammarStep[];
}

function generateKoreanAnalyses(word: string): KoreanAnalysis[] {
  const trimmed = word.trim();
  const map = new Map<string, KoreanAnalysis>();
  if (!trimmed) return [];

  const record = (lemma: string, suffix: string, steps: GrammarStep[]) => {
    if (!lemma || lemma === trimmed) return;
    if (!map.has(lemma)) {
      map.set(lemma, { lemma, suffix, steps });
    }
  };

  // 1. Longest-first particle stripping (noun stems)
  for (const rule of KOREAN_PARTICLE_RULES) {
    if (trimmed.endsWith(rule.suf) && trimmed.length > rule.suf.length) {
      const stem = trimmed.slice(0, -rule.suf.length);
      const steps = rule.steps
        ? rule.steps.map((s) => ({ ...s, kind: s.kind || rule.kind }))
        : [{ suffix: rule.suf, meaning: rule.meaning, kind: rule.kind }];
      record(stem, rule.suf, steps);
    }
  }

  // 2. Formal polite -ㅂ니다 / -ㅂ니까 (coda ㅂ = 17 on char before 니다/니까)
  if ((trimmed.endsWith('니다') || trimmed.endsWith('니까')) && trimmed.length >= 3) {
    const before = trimmed.slice(0, -2);
    const strippedB = stripHangulCoda(before.slice(-1), 17);
    if (strippedB) {
      const stem = before.slice(0, -1) + strippedB;
      const isQ = trimmed.endsWith('니까');
      const meaning = isQ ? 'formal polite question' : 'formal polite';
      const suf = isQ ? 'ㅂ니까' : 'ㅂ니다';
      record(`${stem}다`, suf, [{ suffix: suf, meaning, kind: 'ending' }]);
      record(`${stem}하다`, suf, [{ suffix: suf, meaning, kind: 'ending' }]);
    }
  }

  // 3. Adjective/verb -ㄴ/-ㄹ modifier endings (e.g. 중요한 -> 중요하다, 예쁜 -> 예쁘다, 갈 -> 가다)
  if (trimmed.length >= 1) {
    const last = trimmed.slice(-1);
    const prefix = trimmed.slice(0, -1);
    const strippedN = stripHangulCoda(last, 4); // ㄴ
    if (strippedN) {
      record(
        `${prefix}${strippedN}다`,
        'ㄴ',
        [{ suffix: 'ㄴ', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }]
      );
      // ㅂ irregular adjectives (아름다운 -> 아름답다, 어려운 -> 어렵다)
      if (strippedN === '우' && prefix.length >= 1) {
        const pParts = getHangulParts(prefix.slice(-1));
        if (pParts && pParts.jong === 0) {
          record(
            `${prefix.slice(0, -1)}${composeHangul(pParts.cho, pParts.jung, 17)}다`,
            'ㄴ',
            [{ suffix: 'ㄴ', meaning: 'attributive modifier form (modifies following noun)', kind: 'ending' }]
          );
        }
      }
    }
    const strippedL = stripHangulCoda(last, 8); // ㄹ
    if (strippedL) {
      record(`${prefix}${strippedL}다`, 'ㄹ', [{ suffix: 'ㄹ', meaning: 'future modifier', kind: 'ending' }]);
    }
  }

  // 3b. Noun + 하다 / 되다 light verbs (공부하다, 공부했어요 -> 공부하다 & 공부)
  const lv = parseKoreanLightVerb(trimmed);
  if (lv && !lv.tail.isAttributiveModifier) {
    const lvLabel =
      lv.tail.verb === '하다'
        ? '+ 하다 (to do — verb form)'
        : '+ 되다 (to become — verb form)';
    const lvSteps: GrammarStep[] = [
      { suffix: lv.tail.verb, meaning: lvLabel, kind: 'ending' },
      ...(lv.tail.extraSteps || []),
    ];
    record(`${lv.nounStem}${lv.tail.verb}`, lv.tail.suf, lvSteps);
    record(lv.nounStem, lv.tail.suf, lvSteps);
  }

  // 4. Longest-first verb/adjective ending stripping
  for (const rule of KOREAN_VERB_ENDING_RULES) {
    if (trimmed.endsWith(rule.suf) && trimmed.length > rule.suf.length) {
      const stem = trimmed.slice(0, -rule.suf.length);
      const steps = rule.steps
        ? rule.steps.map((s) => ({ ...s, kind: s.kind || rule.kind }))
        : [{ suffix: rule.suf, meaning: rule.meaning, kind: rule.kind }];
      record(stem, rule.suf, steps);
      addKoreanVerbStemVariants(stem, steps, rule.suf, record);
    }
  }

  return Array.from(map.values());
}

export function generateKoreanCandidates(word: string): string[] {
  return generateKoreanAnalyses(word).map((a) => a.lemma);
}

// ---------------------------------------------------------------------------
// Grammar Explanation Classifiers Across Languages (KO, TR, ES, DE, FR, IT, PT, NL)
// ---------------------------------------------------------------------------

export function classifyEuropeanInflection(
  langId: string,
  surface: string,
  lemma: string,
  lemmaPos: string[] = []
): { grammarSuffix?: string; grammarMeaning?: string; grammarSteps?: GrammarStep[] } {
  const cleanSurface = surface
    .trim()
    .replace(/^(jusqu|lorsqu|puisqu|quoiqu|quell|dell|nell|sull|dall|coll|all|dov|un|gl|qu|l|d|j|c|s|n|m|t)['’]/i, '');
  const lowerSurface = cleanSurface.toLowerCase();
  const lowerLemma = lemma.trim().toLowerCase();
  if (!lowerSurface || !lowerLemma || lowerSurface === lowerLemma) {
    return {};
  }

  // Common-prefix suffix extraction
  let prefixLen = 0;
  const maxPrefix = Math.min(lowerSurface.length, lowerLemma.length);
  while (prefixLen < maxPrefix && lowerSurface[prefixLen] === lowerLemma[prefixLen]) {
    prefixLen++;
  }
  const rawSuffix = lowerSurface.slice(prefixLen) || lowerSurface;
  let grammarSuffix = `-${rawSuffix}`;
  let grammarMeaning: string | undefined;
  const posText = lemmaPos.join(' ').toLowerCase();
  const isAdj = /\badj/i.test(posText);
  const isVerb = /verb/.test(posText) || (!isAdj && (
    (langId === 'es' && /(ar|er|ir)$/.test(lowerLemma)) ||
    (langId === 'pt' && /(ar|er|ir|or)$/.test(lowerLemma)) ||
    (langId === 'fr' && /(er|ir|re)$/.test(lowerLemma)) ||
    (langId === 'it' && /(are|ere|ire)$/.test(lowerLemma)) ||
    ((langId === 'de' || langId === 'nl') && /en$/.test(lowerLemma))
  ));

  if (isAdj && !isVerb) {
    grammarMeaning = 'inflected adjective form (gender / number / case)';
  } else if (langId === 'es') {
    if (/(ando|iendo|yendo)$/.test(lowerSurface)) grammarMeaning = 'gerund (-ing)';
    else if (/(ábamos|íamos|ábais|íais)$/.test(lowerSurface)) grammarMeaning = '1st-person plural imperfect';
    else if (/(ábamos|íamos|amos|emos|imos)$/.test(lowerSurface)) grammarMeaning = '1st-person plural (we)';
    else if (/(ado|ido|ada|ida|ados|idos|adas|idas)$/.test(lowerSurface)) grammarMeaning = 'past participle';
    else if (/(aba|abas|aban|ía|ías|ían)$/.test(lowerSurface)) grammarMeaning = 'imperfect past';
    else if (/(aron|ieron|aste|iste|ó|é|í)$/.test(lowerSurface)) grammarMeaning = 'preterite past';
    else if (/(aré|eré|iré|ará|erá|irá|arán|erán|irán)$/.test(lowerSurface)) grammarMeaning = 'future tense';
    else if (/(aría|ería|iría|arían|erían|irían)$/.test(lowerSurface)) grammarMeaning = 'conditional';
    else if (isVerb && /o$/.test(lowerSurface)) grammarMeaning = '1st-person singular (I)';
    else if (isVerb && /(an|en)$/.test(lowerSurface)) grammarMeaning = '3rd-person plural (they)';
    else if (isVerb && /(as|es)$/.test(lowerSurface)) grammarMeaning = '2nd-person singular (you)';
    else if (/(es|s)$/.test(lowerSurface)) grammarMeaning = 'plural / inflected form';
  } else if (langId === 'pt') {
    if (/(ando|endo|indo|ondo)$/.test(lowerSurface)) grammarMeaning = 'gerund (-ing)';
    else if (/(ávamos|íamos)$/.test(lowerSurface)) grammarMeaning = '1st-person plural imperfect';
    else if (/(amos|emos|imos)$/.test(lowerSurface)) grammarMeaning = '1st-person plural (we)';
    else if (/(ado|ido|ada|ida|ados|idos|adas|idas)$/.test(lowerSurface)) grammarMeaning = 'past participle';
    else if (/(ava|avas|avam|ia|ias|iam)$/.test(lowerSurface)) grammarMeaning = 'imperfect past';
    else if (/(aram|eram|iram|ou|eu|iu)$/.test(lowerSurface)) grammarMeaning = 'preterite past';
    else if (isVerb && /o$/.test(lowerSurface)) grammarMeaning = '1st-person singular (I)';
    else if (isVerb && /(am|em)$/.test(lowerSurface)) grammarMeaning = '3rd-person plural (they)';
    else if (/(ões|ães|ais|es|s)$/.test(lowerSurface)) grammarMeaning = 'plural / inflected form';
  } else if (langId === 'fr') {
    if (/ant$/.test(lowerSurface)) grammarMeaning = 'present participle (-ing)';
    else if (/(ais|ait|aient)$/.test(lowerSurface)) grammarMeaning = 'imperfect past';
    else if (/(ions|iez)$/.test(lowerSurface)) grammarMeaning = 'imperfect plural';
    else if (/ez$/.test(lowerSurface)) grammarMeaning = 'plural verb form (vous)';
    else if (/ons$/.test(lowerSurface)) grammarMeaning = 'plural verb form (nous)';
    else if (/(é|ée|és|ées)$/.test(lowerSurface)) grammarMeaning = 'past participle';
    else if (isVerb && /ent$/.test(lowerSurface)) grammarMeaning = '3rd-person plural (they)';
    else if (/(s|x|es)$/.test(lowerSurface)) grammarMeaning = 'plural / inflected form';
  } else if (langId === 'it') {
    if (/(ando|endo)$/.test(lowerSurface)) grammarMeaning = 'gerund (-ing)';
    else if (/(ato|ito|uto|ata|ita|uta|ati|iti|uti)$/.test(lowerSurface)) grammarMeaning = 'past participle';
    else if (/iamo$/.test(lowerSurface)) grammarMeaning = '1st-person plural (we)';
    else if (/(ava|avo|avi|avano|eva|evo|evi|evano|iva|ivo|ivi|ivano)$/.test(lowerSurface)) grammarMeaning = 'imperfect past';
    else if (isVerb && /(ano|ono)$/.test(lowerSurface)) grammarMeaning = '3rd-person plural (they)';
    else if (isVerb && /(ate|ete|ite)$/.test(lowerSurface)) grammarMeaning = '2nd-person plural / past participle';
    else if (/(i|e)$/.test(lowerSurface)) grammarMeaning = 'plural / inflected form';
  } else if (langId === 'de') {
    if (/^ge.+(t|en)$/.test(lowerSurface) && !lowerLemma.startsWith('ge')) {
      grammarSuffix = lowerSurface.endsWith('en') ? 'ge-...-en' : 'ge-...-t';
      grammarMeaning = 'past participle';
    } else if (/(te|ten|test|tet)$/.test(lowerSurface)) {
      grammarMeaning = 'past tense';
    } else if (isVerb && /st$/.test(lowerSurface)) {
      grammarMeaning = '2nd-person singular (du)';
    } else if (isVerb && /t$/.test(lowerSurface)) {
      grammarMeaning = '3rd-person singular / plural';
    } else if (/(en|er|es|em|e|n|s)$/.test(lowerSurface)) {
      grammarMeaning = 'inflected / plural / case form';
    }
  } else if (langId === 'nl') {
    if (/^ge.+(d|t|en)$/.test(lowerSurface) && !lowerLemma.startsWith('ge')) {
      grammarSuffix = lowerSurface.endsWith('en') ? 'ge-...-en' : lowerSurface.endsWith('d') ? 'ge-...-d' : 'ge-...-t';
      grammarMeaning = 'past participle';
    } else if (/(de|te|den|ten)$/.test(lowerSurface)) {
      grammarMeaning = 'past tense';
    } else if (/end(e)?$/.test(lowerSurface)) {
      grammarMeaning = 'present participle (-ing)';
    } else if (/(en|s|e|t)$/.test(lowerSurface)) {
      grammarMeaning = 'inflected / plural verb or noun form';
    }
  }

  const finalMeaning = grammarMeaning || 'inflected form';
  return {
    grammarSuffix,
    grammarMeaning: finalMeaning,
    grammarSteps: [{ suffix: grammarSuffix.replace(/^-/, ''), meaning: finalMeaning }],
  };
}

export function explainMultilingualInflection(
  langId: string,
  surface: string,
  entry: Pick<DictionaryEntry, 'word' | 'meanings' | 'partsOfSpeech'>
): {
  grammarSuffix?: string;
  grammarMeaning?: string;
  grammarSteps?: GrammarStep[];
  grammarComponents?: GrammarComponent[];
} {
  const clean = surface.trim();
  const lemma = entry.word.trim();
  if (!clean || !lemma) {
    return {};
  }

  // Korean light-verb (하다 / 되다) recognition applies even when `clean === lemma` (e.g. 공부하다)
  if (langId === 'ko') {
    const lv = parseKoreanLightVerb(clean);
    if (lv && !lv.tail.isAttributiveModifier && (lemma === `${lv.nounStem}${lv.tail.verb}` || lemma === lv.nounStem)) {
      const lvLabel =
        lv.tail.verb === '하다'
          ? '+ 하다 (to do — verb form)'
          : '+ 되다 (to become — verb form)';
      const extraText = lv.tail.extraSteps?.map((s) => s.meaning).join(' + ');
      const grammarMeaning = extraText ? `${lvLabel} · ${extraText}` : lvLabel;
      const steps: GrammarStep[] = [
        { suffix: lv.tail.verb, meaning: lvLabel, kind: 'ending' },
        ...(lv.tail.extraSteps || []),
      ];
      const grammarComponents: GrammarComponent[] = [
        {
          surface: lv.nounStem,
          basic: lv.nounStem,
          pos: 'Noun',
          meaning: lemma === lv.nounStem ? entry.meanings[0] || lv.nounStem : entry.meanings[0] || lv.nounStem,
        },
        {
          surface: lv.tail.suf,
          basic: lv.tail.verb,
          pos: lv.tail.verb === '하다' ? 'Light Verb (하다)' : 'Light Verb (되다)',
          meaning:
            lv.tail.verb === '하다'
              ? extraText
                ? `to do — turns noun into a verb (${extraText})`
                : 'to do — turns noun into a verb'
              : extraText
              ? `to become — turns noun into a verb (${extraText})`
              : 'to become — turns noun into a verb',
        },
      ];
      return {
        grammarSuffix: `-${lv.tail.suf}`,
        grammarMeaning,
        grammarSteps: steps,
        grammarComponents,
      };
    }

    if (clean.toLowerCase() === lemma.toLowerCase()) {
      return {};
    }

    const analyses = generateKoreanAnalyses(clean);
    const matched = analyses.find((a) => a.lemma === lemma) || analyses[0];
    if (matched) {
      const grammarSuffix = matched.suffix ? `-${matched.suffix}` : undefined;
      const grammarMeaning = matched.steps.map((s) => s.meaning).join(' + ');
      const stemSurface =
        matched.suffix && clean.endsWith(matched.suffix)
          ? clean.slice(0, -matched.suffix.length)
          : clean;
      const grammarComponents: GrammarComponent[] = [
        {
          surface: stemSurface || lemma,
          basic: lemma,
          pos: entry.partsOfSpeech[0] || 'Root',
          meaning: entry.meanings[0] || lemma,
        },
        ...matched.steps.map((st) => ({
          surface: st.suffix,
          basic: st.suffix,
          pos: st.kind === 'particle' ? 'Particle' : 'Ending',
          meaning: st.meaning,
        })),
      ];
      return {
        grammarSuffix,
        grammarMeaning: grammarMeaning || 'inflected form',
        grammarSteps: matched.steps,
        grammarComponents: grammarComponents.length > 1 ? grammarComponents : undefined,
      };
    }
  }

  if (normalizeLookupKey(clean, langId) === normalizeLookupKey(lemma, langId)) {
    return {};
  }

  if (langId === 'tr') {
    const analyses = generateTurkishAnalyses(clean);
    const matched =
      analyses.find((a) => normalizeLookupKey(a.lemma, 'tr') === normalizeLookupKey(lemma, 'tr')) ||
      analyses[0];
    if (matched && matched.steps.length > 0) {
      const combinedSuffix = matched.steps.map((s) => s.suffix).join('');
      const grammarSuffix = combinedSuffix ? `-${combinedSuffix}` : undefined;
      const grammarMeaning = matched.steps.map((s) => s.meaning).join(' + ');
      const stemSurface =
        combinedSuffix && clean.toLocaleLowerCase('tr').replace(/i\u0307/g, 'i').endsWith(combinedSuffix)
          ? clean.slice(0, clean.length - combinedSuffix.length)
          : lemma;
      const grammarComponents: GrammarComponent[] = [
        {
          surface: stemSurface || lemma,
          basic: lemma,
          pos: entry.partsOfSpeech[0] || 'Root',
          meaning: entry.meanings[0] || lemma,
        },
        ...matched.steps.map((st) => ({
          surface: `-${st.suffix}`,
          basic: st.suffix,
          pos: 'Suffix',
          meaning: st.meaning,
        })),
      ];
      return {
        grammarSuffix,
        grammarMeaning,
        grammarSteps: matched.steps,
        grammarComponents: grammarComponents.length > 1 ? grammarComponents : undefined,
      };
    }
  }

  if (['es', 'de', 'fr', 'it', 'pt', 'nl'].includes(langId)) {
    return classifyEuropeanInflection(langId, clean, lemma, entry.partsOfSpeech);
  }

  return {};
}

export function generateLookupCandidates(langId: string, word: string, lemma?: string): string[] {
  const candidates = new Set<string>();
  const inputs = [word, lemma].filter((v): v is string => Boolean(v && v.trim()));

  for (const input of inputs) {
    const clean = normalizeExactSpelling(input);
    if (isBareElisionPrefix(langId, clean)) continue;
    for (const f of collectNormalizedForms([clean], langId)) {
      candidates.add(f);
    }

    if (langId === 'de') {
      for (const c of generateGermanCandidates(clean)) {
        for (const f of collectNormalizedForms([c], langId)) candidates.add(f);
      }
    } else if (langId === 'es' || langId === 'fr' || langId === 'it' || langId === 'pt' || langId === 'nl') {
      for (const c of generateRomanceOrDutchCandidates(langId, clean)) {
        for (const f of collectNormalizedForms([c], langId)) candidates.add(f);
      }
    } else if (langId === 'tr') {
      for (const c of generateTurkishCandidates(clean)) {
        for (const f of collectNormalizedForms([c], langId)) candidates.add(f);
      }
    } else if (langId === 'ko') {
      for (const c of generateKoreanCandidates(clean)) {
        for (const f of collectNormalizedForms([c], langId)) candidates.add(f);
      }
    }
  }

  return Array.from(candidates);
}

// ---------------------------------------------------------------------------
// Starter & IndexedDB Lookup Helpers
// ---------------------------------------------------------------------------

interface StarterIndex {
  exactMap: Map<string, StarterLexiconEntry>;
  aliasMap: Map<string, StarterLexiconEntry[]>;
}

const STARTER_INDEX_CACHE = new Map<string, StarterIndex>();

function getStarterIndex(langId: string): StarterIndex {
  let idx = STARTER_INDEX_CACHE.get(langId);
  if (!idx) {
    const exactMap = new Map<string, StarterLexiconEntry>();
    const aliasMap = new Map<string, StarterLexiconEntry[]>();
    const list = STARTER_LEXICONS[langId] || [];
    for (const entry of list) {
      const w = normalizeExactSpelling(entry.word);
      if (w) {
        for (const k of collectNormalizedForms([w], langId)) {
          if (!exactMap.has(k)) exactMap.set(k, entry);
        }
      }
      for (const a of entry.aliases || []) {
        const cleanAlias = normalizeExactSpelling(a);
        if (!cleanAlias) continue;
        for (const k of collectNormalizedForms([cleanAlias], langId)) {
          const arr = aliasMap.get(k) || [];
          if (!arr.includes(entry)) arr.push(entry);
          aliasMap.set(k, arr);
        }
      }
    }
    idx = { exactMap, aliasMap };
    STARTER_INDEX_CACHE.set(langId, idx);
  }
  return idx;
}

export function findStarterEntry(langId: string, word: string, lemma?: string): StarterLexiconEntry | null {
  const cleanWord = normalizeExactSpelling(word);
  if (!cleanWord || isBareElisionPrefix(langId, cleanWord)) return null;

  const { exactMap, aliasMap } = getStarterIndex(langId);
  const norm = normalizeLookupKey(cleanWord, langId);

  // Tier 1: exact match
  const exact = exactMap.get(cleanWord) || exactMap.get(norm);
  if (exact) return exact;

  // Tier 2: starter alias/form match
  const aliasHits = aliasMap.get(cleanWord) || aliasMap.get(norm);
  if (aliasHits && aliasHits.length > 0) return aliasHits[0];

  // Tier 3: language-specific morphological candidates
  const candidates = generateLookupCandidates(langId, cleanWord, lemma);
  for (const c of candidates) {
    const cNorm = normalizeLookupKey(c, langId);
    const hit = exactMap.get(c) || exactMap.get(cNorm) || aliasMap.get(c)?.[0] || aliasMap.get(cNorm)?.[0];
    if (hit) return hit;
  }
  return null;
}

const GRAMMATICAL_PAREN_WORDS = new Set([
  'masculine', 'feminine', 'neuter', 'singular', 'plural', 'common', 'formal', 'informal',
  'before', 'vowel', 'vowels', 'silent', 'mute', 'aspirated', 'person', 'first', 'second', 'third',
  '1st', '2nd', '3rd', 'present', 'past', 'future', 'imperfect', 'preterite', 'conditional',
  'subjunctive', 'indicative', 'imperative', 'participle', 'gerund', 'infinitive', 'elided',
  'elision', 'contraction', 'pronoun', 'article', 'definite', 'indefinite', 'subject', 'object',
  'direct', 'indirect', 'reflexive', 'literary', 'colloquial', 'archaic', 'dated', 'rare',
  'regional', 'sg', 'pl', 'm', 'f', 'n', 'masc', 'fem', 'or', 'and', 'a', 'an', 'the', 'of',
  'in', 'with', 'used', 'form', 'only',
]);

function normalizeMeaningForCompare(text: string, langId: string): string {
  return normalizeLookupKey(text, langId)
    .replace(/[.,;:!?'"“”‘’()[\]/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripParentheticalNotes(text: string): string {
  return text
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractParentheticalContent(text: string): string[] {
  const out: string[] = [];
  const re = /\(([^)]+)\)|\[([^\]]+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const inside = (m[1] || m[2] || '').trim();
    if (inside) out.push(inside);
  }
  return out;
}

function areParentheticalsGrammatical(a: string, b: string, langId: string): boolean {
  const parens = [...extractParentheticalContent(a), ...extractParentheticalContent(b)];
  if (parens.length === 0) return false;
  for (const p of parens) {
    const words = normalizeMeaningForCompare(p, langId).split(' ').filter(Boolean);
    if (words.length === 0) continue;
    const allGram = words.every((w) => GRAMMATICAL_PAREN_WORDS.has(w) || /^\d+$/.test(w));
    if (!allGram) return false;
  }
  return true;
}

function sharedPrefixRatio(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  if (minLen === 0) return 0;
  let i = 0;
  while (i < minLen && a[i] === b[i]) i++;
  return i / minLen;
}

function areMeaningsNearIdentical(a: string, b: string, langId: string): boolean {
  const normA = normalizeMeaningForCompare(a, langId);
  const normB = normalizeMeaningForCompare(b, langId);
  if (!normA || !normB) return normA === normB;
  if (normA === normB) return true;

  const coreA = normalizeMeaningForCompare(stripParentheticalNotes(a), langId);
  const coreB = normalizeMeaningForCompare(stripParentheticalNotes(b), langId);
  if (coreA && coreA === coreB && areParentheticalsGrammatical(a, b, langId)) {
    return true;
  }

  const wordsA = normA.split(' ').filter(Boolean);
  const wordsB = normB.split(' ').filter(Boolean);
  if (wordsA.length >= 3 && wordsB.length >= 3) {
    if (sharedPrefixRatio(normA, normB) >= 0.72) {
      return true;
    }
    const setA = new Set(wordsA);
    const setB = new Set(wordsB);
    let intersection = 0;
    for (const w of setA) {
      if (setB.has(w)) intersection++;
    }
    const union = setA.size + setB.size - intersection;
    if (union > 0 && intersection / union >= 0.75 && Math.abs(wordsA.length - wordsB.length) <= 2) {
      return true;
    }
  }

  return false;
}

export function deduplicateMeaningVariations(meanings: string[], langId: string = 'en'): string[] {
  const cleaned = meanings.map((m) => String(m || '').trim()).filter(Boolean);
  if (cleaned.length <= 1) return cleaned;

  const first = cleaned[0];
  if (cleaned.slice(1).every((m) => areMeaningsNearIdentical(first, m, langId))) {
    return [first];
  }

  const unique: string[] = [];
  for (const m of cleaned) {
    if (!unique.some((kept) => areMeaningsNearIdentical(kept, m, langId))) {
      unique.push(m);
    }
  }
  return unique.length > 0 ? unique : [first];
}

function entryDedupeSignature(langId: string, entry: DictionaryEntry): string {
  const head = normalizeLookupKey(entry.word, langId);
  const posList = Array.from(
    new Set(
      (entry.partsOfSpeech || [])
        .map((p) => normalizeMeaningForCompare(p, langId))
        .filter(Boolean)
    )
  ).sort();
  return `${head}||${posList.join(',')}`;
}

function getEntryImportTimestamp(
  entry: DictionaryEntry,
  importDateById?: Map<string, number>
): number {
  let maxTs = 0;
  for (const id of entry.importIds || []) {
    const mapped = importDateById?.get(id);
    if (typeof mapped === 'number' && mapped > maxTs) {
      maxTs = mapped;
      continue;
    }
    const m = id.match(/(\d{12,15})/);
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed) && parsed > maxTs) {
        maxTs = parsed;
      }
    }
  }
  return maxTs;
}

export function mergeDuplicateEntries(
  langId: string,
  entries: DictionaryEntry[],
  importDateById?: Map<string, number>
): DictionaryEntry[] {
  const groups = new Map<string, Array<{ entry: DictionaryEntry; origIdx: number }>>();
  const order: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const rawEntry = entries[i];
    const cleanMeanings = deduplicateMeaningVariations(rawEntry.meanings || [], langId);
    const entry: DictionaryEntry = {
      ...rawEntry,
      meanings: cleanMeanings,
    };
    const sig = entryDedupeSignature(langId, entry);
    let bucket = groups.get(sig);
    if (!bucket) {
      bucket = [];
      groups.set(sig, bucket);
      order.push(sig);
    }
    bucket.push({ entry, origIdx: i });
  }

  return order.map((sig) => {
    const bucket = groups.get(sig)!;
    if (bucket.length === 1) {
      return bucket[0].entry;
    }

    // Order entries in the group newest-first:
    // 1. Real imported entries before sample fallbacks
    // 2. Higher import timestamp (newest import) before older imports
    // 3. Direct dictionary matches before form matches
    // 4. Preserve original order on tie
    const sorted = bucket.slice().sort((a, b) => {
      if (Boolean(a.entry.isSampleFallback) !== Boolean(b.entry.isSampleFallback)) {
        return a.entry.isSampleFallback ? 1 : -1;
      }
      const tsA = getEntryImportTimestamp(a.entry, importDateById);
      const tsB = getEntryImportTimestamp(b.entry, importDateById);
      if (tsA !== tsB) {
        return tsB - tsA;
      }
      if (Boolean(a.entry.isFormMatch) !== Boolean(b.entry.isFormMatch)) {
        return a.entry.isFormMatch ? 1 : -1;
      }
      return a.origIdx - b.origIdx;
    });

    const newestFirst = sorted.map((s) => s.entry);
    const newest = newestFirst[0];

    // Prefer lowercase headword if entries differ only by capitalisation (e.g. "tu" vs "Tu")
    const nonSampleHead = newestFirst.filter((e) => !e.isSampleFallback);
    const lowercaseHead = (nonSampleHead.length > 0 ? nonSampleHead : newestFirst).find(
      (e) => e.word && e.word === e.word.toLowerCase()
    );
    const mergedWord = lowercaseHead ? lowercaseHead.word : newest.word;

    // Take level from any entry that has a value, preferring newest import when they differ
    const mergedLevel = newestFirst.find((e) => Boolean(e.level && e.level.trim()))?.level?.trim();

    // Take frequencyRank from any entry that has a value, preferring newest import when they differ
    const freqSource = newestFirst.find(
      (e) => typeof e.frequencyRank === 'number' && e.frequencyRank > 0
    );
    const mergedRank = freqSource?.frequencyRank;
    const mergedBand =
      mergedRank !== undefined
        ? deriveBandFromRank(mergedRank)
        : newestFirst.find((e) => Boolean(e.frequencyBand))?.frequencyBand;

    // Take reading from any entry that has a value, preferring newest import when they differ
    const readingSource = newestFirst.find((e) =>
      (e.readings || []).some((r) => Boolean(r && r.trim()))
    );
    const rawPickedReadings = (readingSource?.readings || [])
      .map((r) => r.trim())
      .filter(Boolean);
    const mergedReadings =
      langId === 'zh'
        ? deduplicateMandarinReadings(rawPickedReadings)
        : Array.from(new Set(rawPickedReadings));

    const mergedFurigana =
      langId === 'zh'
        ? buildMandarinPinyinSegments(mergedWord, mergedReadings[0]).furiganaSegments
        : newest.furiganaSegments ||
          newestFirst.find((e) => Boolean(e.furiganaSegments?.length))?.furiganaSegments;

    // Union meanings without duplicates, keeping the order of the newest import first
    const mergedMeanings: string[] = [];
    const seenMeanings = new Set<string>();
    for (const e of newestFirst) {
      for (const m of e.meanings || []) {
        const normM = normalizeMeaningForCompare(m, langId);
        if (!normM || seenMeanings.has(normM)) continue;
        seenMeanings.add(normM);
        mergedMeanings.push(m);
      }
    }

    const mergedImportIds = Array.from(
      new Set(newestFirst.flatMap((e) => e.importIds || []).filter(Boolean))
    );

    const mergedExamples: ExampleSentence[] = [];
    const seenExamples = new Set<string>();
    for (const e of newestFirst) {
      for (const ex of e.examples || []) {
        if (!seenExamples.has(ex.original)) {
          seenExamples.add(ex.original);
          mergedExamples.push(ex);
        }
      }
    }

    const allSample = newestFirst.every((e) => Boolean(e.isSampleFallback));
    const allFormMatch = newestFirst.every((e) => Boolean(e.isFormMatch));
    const firstDirect = newestFirst.find((e) => !e.isFormMatch);
    const firstForm = newestFirst.find((e) => Boolean(e.isFormMatch));

    return {
      ...(firstDirect || newest),
      word: mergedWord,
      readings: mergedReadings,
      meanings: mergedMeanings,
      partsOfSpeech:
        newest.partsOfSpeech?.length > 0
          ? newest.partsOfSpeech
          : newestFirst.find((e) => e.partsOfSpeech?.length > 0)?.partsOfSpeech || [],
      furiganaSegments: mergedFurigana,
      examples: mergedExamples.length > 0 ? mergedExamples : undefined,
      importIds: mergedImportIds.length > 0 ? mergedImportIds : undefined,
      isSampleFallback: allSample,
      isFormMatch: allFormMatch,
      frequencyRank: mergedRank,
      frequencyBand: mergedBand,
      level: mergedLevel,
      conjugatedForm: allFormMatch ? firstForm?.conjugatedForm : undefined,
      inflectedSurface: allFormMatch ? firstForm?.inflectedSurface : undefined,
    };
  });
}

function dbEntryToDictionaryEntry(langId: string, row: JmdictEntryItem): DictionaryEntry {
  const rawReadingsList = row.kana?.map((k) => k.text).filter(Boolean) || [];
  if (row.primaryReading && !rawReadingsList.includes(row.primaryReading)) {
    rawReadingsList.unshift(row.primaryReading);
  }

  let readings = rawReadingsList;
  let pySegs: FuriganaSegment[] | undefined;

  if (langId === 'zh') {
    readings = deduplicateMandarinReadings(rawReadingsList);
    const pyInfo = buildMandarinPinyinSegments(row.primaryWord, readings[0]);
    if (readings.length === 0 && pyInfo.reading) {
      readings = [pyInfo.reading];
    }
    pySegs = pyInfo.furiganaSegments;
  }

  const rawMeanings = row.senses?.flatMap((s) => s.glosses) || [];
  const meanings = deduplicateMeaningVariations(rawMeanings, langId);
  const partsOfSpeech = Array.from(
    new Set(row.senses?.flatMap((s) => s.partsOfSpeech || []) || [])
  );
  const hasFreq = Boolean(
    (row.frequencyRank && row.frequencyRank > 0) || (row.priorityTags && row.priorityTags.length > 0)
  );
  const freqInfo = hasFreq ? deriveFrequencyInfo(row.priorityTags || [], row.frequencyRank) : null;

  return {
    id: row.id,
    word: row.primaryWord,
    readings,
    meanings,
    partsOfSpeech: partsOfSpeech.length > 0 ? partsOfSpeech : [],
    // Keep only explicit level annotations from dictionary/level imports; never invent from frequency
    level: row.jlptLevel,
    frequencyRank: row.frequencyRank,
    frequencyBand: row.frequencyBand || freqInfo?.frequencyBand,
    furiganaSegments: pySegs,
    ...(row.examples && row.examples.length > 0 ? { examples: row.examples } : {}),
    isSampleFallback: row.importIds?.some((id) => id.startsWith('starter-')) ?? false,
    sourceKind: 'dictionary',
    importIds: row.importIds,
  };
}

function starterEntryToDictionaryEntry(langId: string, entry: StarterLexiconEntry): DictionaryEntry {
  const hasFreq = Boolean(entry.frequencyRank && entry.frequencyRank > 0);
  const freqInfo = hasFreq ? deriveFrequencyInfo([], entry.frequencyRank) : null;

  let readings = entry.readings ? entry.readings.slice() : [];
  let furiganaSegments: FuriganaSegment[] | undefined;

  if (langId === 'zh') {
    readings = deduplicateMandarinReadings(readings);
    const pyInfo = buildMandarinPinyinSegments(entry.word, readings[0]);
    if (readings.length === 0 && pyInfo.reading) {
      readings = [pyInfo.reading];
    }
    furiganaSegments = pyInfo.furiganaSegments;
  }

  return {
    id: `starter-${langId}-${entry.word}`,
    word: entry.word,
    readings,
    meanings: deduplicateMeaningVariations(entry.meanings, langId),
    partsOfSpeech: entry.partsOfSpeech,
    level: entry.level,
    frequencyRank: entry.frequencyRank,
    frequencyBand: freqInfo?.frequencyBand,
    furiganaSegments,
    examples: entry.examples,
    isSampleFallback: true,
    sourceKind: 'dictionary',
  };
}

function sortEntriesMostFrequentFirst(entries: DictionaryEntry[]): DictionaryEntry[] {
  return entries.slice().sort((a, b) => {
    // 1. Direct dictionary matches always rank before forms-table matches
    if (Boolean(a.isFormMatch) !== Boolean(b.isFormMatch)) {
      return a.isFormMatch ? 1 : -1;
    }
    // 2. Prefer real imported dictionary entries over built-in sample/starter fallbacks
    if (Boolean(a.isSampleFallback) !== Boolean(b.isSampleFallback)) {
      return a.isSampleFallback ? 1 : -1;
    }
    // 3. Most frequent first
    const aHasRank = typeof a.frequencyRank === 'number' && a.frequencyRank > 0;
    const bHasRank = typeof b.frequencyRank === 'number' && b.frequencyRank > 0;
    if (aHasRank && bHasRank) {
      return (a.frequencyRank as number) - (b.frequencyRank as number);
    }
    if (aHasRank !== bHasRank) {
      return aHasRank ? -1 : 1;
    }
    return 0;
  });
}

async function loadImportDatesById(langId: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const imps = await db.imports.where('languageCode').equals(langId).toArray();
    for (const imp of imps) {
      if (imp.importId && typeof imp.date === 'number') {
        map.set(imp.importId, imp.date);
      }
    }
  } catch {
    // Ignore DB errors in offline/non-browser environments
  }
  return map;
}

async function attachFrequencyToEntriesAndSort(
  langId: string,
  entries: DictionaryEntry[],
  extraTerms: string[] = []
): Promise<DictionaryEntry[]> {
  if (entries.length === 0) return [];

  const importDateById = await loadImportDatesById(langId);
  const dedupedEntries = mergeDuplicateEntries(langId, entries, importDateById);

  const termKeyToRank = new Map<string, number>();
  const allKeysSet = new Set<string>();
  const addKey = (t?: string) => {
    if (!t) return;
    const k = normalizeLookupKey(t, langId);
    if (k) allKeysSet.add(k);
  };

  for (const e of dedupedEntries) {
    addKey(e.word);
    for (const r of e.readings || []) addKey(r);
  }
  for (const t of extraTerms) addKey(t);

  try {
    const keys = Array.from(allKeysSet);
    if (keys.length > 0) {
      const ids = keys.map((k) => `${langId}:${k}`);
      const rows = await db.frequencyEntries.bulkGet(ids);
      for (let i = 0; i < keys.length; i++) {
        const row = rows[i];
        if (row && typeof row.rank === 'number' && row.rank > 0) {
          termKeyToRank.set(keys[i], row.rank);
        }
      }
    }
  } catch {
    // Ignore DB errors in offline/non-browser environments
  }

  const extraRanks = extraTerms
    .map((t) => termKeyToRank.get(normalizeLookupKey(t, langId)))
    .filter((r): r is number => typeof r === 'number' && r > 0);

  const enriched = dedupedEntries.map((e) => {
    const ownTerms = [e.word, ...(e.readings || [])];
    const ownRanks = ownTerms
      .map((t) => termKeyToRank.get(normalizeLookupKey(t, langId)))
      .filter((r): r is number => typeof r === 'number' && r > 0);
    // Only fall back to extraTerms (e.g. surface token) when enriching a single entry
    const candidateRanks =
      ownRanks.length > 0 ? ownRanks : dedupedEntries.length === 1 ? extraRanks : [];
    const minFreq = candidateRanks.length > 0 ? Math.min(...candidateRanks) : undefined;

    if (!minFreq) {
      return e;
    }
    const finalRank =
      e.frequencyRank && e.frequencyRank > 0 ? Math.min(e.frequencyRank, minFreq) : minFreq;
    return {
      ...e,
      frequencyRank: finalRank,
      frequencyBand: deriveBandFromRank(finalRank),
    };
  });

  return sortEntriesMostFrequentFirst(enriched);
}

async function findExactDbEntries(langId: string, terms: string[]): Promise<JmdictEntryItem[]> {
  if (terms.length === 0) return [];
  const uniq = collectNormalizedForms(terms, langId);
  if (uniq.length === 0) return [];
  try {
    const raw = await db.jmdictEntries
      .where('forms')
      .anyOf(uniq)
      .filter((r) => (r.languageCode || 'ja') === langId && !r.kinds?.includes('sentences'))
      .toArray();
    const targetNormSet = new Set(
      terms.map((u) => normalizeLookupKey(u, langId)).filter(Boolean)
    );
    return raw.filter((r) => {
      if (targetNormSet.has(normalizeLookupKey(r.primaryWord, langId))) return true;
      return (r.kanji || []).some((k) => targetNormSet.has(normalizeLookupKey(k.text, langId)));
    });
  } catch {
    return [];
  }
}

async function findDbExamplesForTerms(langId: string, terms: string[]): Promise<ExampleSentence[]> {
  const uniq = collectNormalizedForms(terms, langId);
  if (uniq.length === 0) return [];
  try {
    const rows = await db.jmdictEntries
      .where('forms')
      .anyOf(uniq)
      .filter((r) => (r.languageCode || 'ja') === langId && Boolean(r.kinds?.includes('sentences')))
      .limit(12)
      .toArray();
    const seen = new Set<string>();
    const out: ExampleSentence[] = [];
    for (const r of rows) {
      const original = r.primaryWord?.trim();
      const translation = r.senses?.[0]?.glosses?.[0]?.trim() || '';
      if (!original || !translation || seen.has(original)) continue;
      seen.add(original);
      out.push({
        original,
        translation,
        reading: r.primaryReading || undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function attachExamplesToEntry(entry: DictionaryEntry, dbExamples: ExampleSentence[]): DictionaryEntry {
  if (dbExamples.length === 0) return entry;
  const merged = [...(entry.examples || [])];
  const seen = new Set(merged.map((e) => e.original));
  for (const ex of dbExamples) {
    if (!seen.has(ex.original)) {
      seen.add(ex.original);
      merged.push(ex);
    }
  }
  return { ...entry, examples: merged };
}

async function resolveLemmaEntries(
  langId: string,
  lemmas: string[]
): Promise<DictionaryEntry[]> {
  if (lemmas.length === 0) return [];
  const out: DictionaryEntry[] = [];
  const seenWords = new Set<string>();

  const dbMatches = await findExactDbEntries(langId, lemmas);
  dbMatches.sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
  for (const m of dbMatches) {
    const key = normalizeLookupKey(m.primaryWord, langId);
    seenWords.add(key);
    out.push(dbEntryToDictionaryEntry(langId, m));
  }

  const { exactMap } = getStarterIndex(langId);
  for (const l of lemmas) {
    const key = normalizeLookupKey(l, langId);
    if (seenWords.has(key)) continue;
    const starter = exactMap.get(normalizeExactSpelling(l)) || exactMap.get(key);
    if (starter) {
      seenWords.add(normalizeLookupKey(starter.word, langId));
      out.push(starterEntryToDictionaryEntry(langId, starter));
    }
  }

  return out;
}

export interface MultilingualPackConfig {
  id: string;
  name: string;
  nativeName: string;
  flagEmoji: string;
  description: string;
  ocrCode: string;
  sttCode: string;
  ttsCode: string;
  levelSystem: DifficultyLevelSystem;
  supportsRubyAnnotations: boolean;
  sampleTestPhrase: string;
  packSizeBytes: number;
  packSizeFormatted: string;
  packVersion: string;
  packTokenizerLabel: string;
  packSourceLabel: string;
  assetsManifest: PackAssetManifestItem[];
  grammarPoints?: GrammarPoint[];
}

export function createMultilingualLanguagePack(config: MultilingualPackConfig): LanguagePack {
  const starterList = STARTER_LEXICONS[config.id] || [];

  return {
    id: config.id,
    name: config.name,
    nativeName: config.nativeName,
    flagEmoji: config.flagEmoji,
    description: config.description,
    ocrCode: config.ocrCode,
    sttCode: config.sttCode,
    ttsCode: config.ttsCode,
    levelSystem: config.levelSystem,
    supportsRubyAnnotations: config.supportsRubyAnnotations,
    sampleTestPhrase: config.sampleTestPhrase,
    packSizeBytes: config.packSizeBytes,
    packSizeFormatted: config.packSizeFormatted,
    packVersion: config.packVersion,
    packTokenizerLabel: config.packTokenizerLabel,
    packSourceLabel: config.packSourceLabel,
    assetsManifest: config.assetsManifest,

    async tokenize(text: string): Promise<Token[]> {
      if (config.id === 'zh') {
        const dict = await getMandarinLexiconCache();
        return tokenizeMultilingualText('zh', text, dict);
      }
      return tokenizeMultilingualText(config.id, text);
    },

    async lookup(word: string, lemma?: string, options?: { properNoun?: boolean }): Promise<DictionaryEntry | null> {
      const clean = normalizeExactSpelling(word);
      if (!clean) return null;

      const norm = normalizeLookupKey(clean, config.id);
      const isProperNoun = config.id === 'tr' && Boolean(options?.properNoun);

      // Bare French/Italian elision prefixes (j', l', d', un', dell', dov', etc.):
      // 1) If the user explicitly imported an exact entry for it in IndexedDB, prefer that.
      // 2) Otherwise resolve to ONE clean combined entry: e.g. "elided form of le/la: the".
      if (isBareElisionPrefix(config.id, clean)) {
        const exactDbElision = await findExactDbEntries(config.id, [clean]);
        if (exactDbElision.length > 0) {
          exactDbElision.sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
          const mapped = exactDbElision.map((m) => dbEntryToDictionaryEntry(config.id, m));
          const sorted = await attachFrequencyToEntriesAndSort(config.id, mapped, [clean]);
          const dbExamples = await findDbExamplesForTerms(config.id, [clean, sorted[0].word]);
          return attachExamplesToEntry({ ...sorted[0], allEntries: sorted }, dbExamples);
        }

        const targetFullWords = new Set<string>();
        const elisionFormImportIds: string[] = [];
        try {
          const elisionFormRow = await db.packForms.get([config.id, norm]);
          if (elisionFormRow) {
            for (const l of elisionFormRow.lemmas) {
              if (l.trim()) targetFullWords.add(l.trim());
            }
            if (Array.isArray(elisionFormRow.importIds)) {
              elisionFormImportIds.push(...elisionFormRow.importIds);
            }
          }
        } catch {
          // Ignore DB error
        }

        const elisionMap =
          config.id === 'fr'
            ? FR_ELISION_FULL_WORDS
            : config.id === 'it'
            ? IT_ELISION_FULL_WORDS
            : {};
        for (const fw of elisionMap[norm] || []) {
          targetFullWords.add(fw);
        }

        if (targetFullWords.size === 0) return null;

        const targetList = Array.from(targetFullWords);
        const resolved = await resolveLemmaEntries(config.id, targetList);
        const resolvedNormSet = new Set(resolved.map((r) => normalizeLookupKey(r.word, config.id)));
        const fallbackMap = ELISION_FALLBACK_ENTRIES[config.id] || {};
        for (const targetWord of targetList) {
          const tNorm = normalizeLookupKey(targetWord, config.id);
          if (resolvedNormSet.has(tNorm)) continue;
          const fb = fallbackMap[tNorm];
          if (fb) {
            resolved.push({
              id: `elision-${config.id}-${tNorm}`,
              word: targetWord,
              readings: [],
              meanings: deduplicateMeaningVariations(fb.meanings, config.id),
              partsOfSpeech: fb.pos,
              isSampleFallback: true,
              sourceKind: 'dictionary',
            });
            resolvedNormSet.add(tNorm);
          }
        }

        if (resolved.length === 0) return null;

        const sortedResolved = await attachFrequencyToEntriesAndSort(config.id, resolved);
        const primary = sortedResolved[0];
        const rawPrimaryGloss = stripParentheticalNotes(primary.meanings[0] || '')
          .split(';')[0]
          .trim();
        const cleanGloss = rawPrimaryGloss || primary.meanings[0] || '';
        const targetLabel = targetList.slice(0, 3).join('/');
        const singleMeaning = cleanGloss
          ? `elided form of ${targetLabel}: ${cleanGloss}`
          : `elided form of ${targetLabel}`;

        const combinedImportIds = Array.from(
          new Set([
            ...sortedResolved.flatMap((r) => r.importIds || []),
            ...elisionFormImportIds,
          ])
        );
        const combinedEntry: DictionaryEntry = {
          ...primary,
          meanings: [singleMeaning],
          conjugatedForm: clean,
          inflectedSurface: clean,
          grammarMeaning: 'elided form (contraction before vowel or silent h)',
          importIds: combinedImportIds.length > 0 ? combinedImportIds : undefined,
          isSampleFallback: sortedResolved.every((r) => Boolean(r.isSampleFallback)),
        };
        const dbExamples = await findDbExamplesForTerms(config.id, [primary.word]);
        return attachExamplesToEntry({ ...combinedEntry, allEntries: [combinedEntry] }, dbExamples);
      }

      // Protect Mandarin standalone attributive particle 的
      if (config.id === 'zh' && clean === '的') {
        return {
          id: 'zh-grammar-de',
          word: '的',
          readings: ['de'],
          meanings: ["attributive modifier particle ('s / -al)"],
          partsOfSpeech: ['Grammar Particle'],
          level: 'HSK 1',
          frequencyRank: 1,
          furiganaSegments: [{ text: '的', ruby: 'de' }],
          isSampleFallback: false,
          sourceKind: 'dictionary',
        };
      }

      // Turkish apostrophe case ending token (e.g. "'da" from "Ankara'da")
      if (config.id === 'tr' && norm.startsWith("'") && norm.length > 1) {
        const suffixKey = norm.slice(1);
        const caseMeaning = TURKISH_APOSTROPHE_CASE_ENDINGS[suffixKey];
        if (caseMeaning) {
          const exactDbSuffix = await findExactDbEntries('tr', [clean]);
          if (exactDbSuffix.length === 0) {
            return {
              id: `tr-case-${suffixKey}`,
              word: `'${suffixKey}`,
              readings: [],
              meanings: [caseMeaning],
              partsOfSpeech: ['Case ending'],
              isSampleFallback: false,
              sourceKind: 'dictionary',
            };
          }
        }
      }

      const { exactMap, aliasMap } = getStarterIndex(config.id);

      const readPackFormInfo = async (
        keyNorm: string
      ): Promise<{ lemmas: string[]; importIds: string[] }> => {
        const lemmas = new Set<string>();
        const importIds = new Set<string>();
        try {
          const formRow = await db.packForms.get([config.id, keyNorm]);
          if (formRow) {
            for (const l of formRow.lemmas) {
              if (l.trim()) lemmas.add(l.trim());
            }
            for (const impId of formRow.importIds || []) {
              if (impId) importIds.add(impId);
            }
          }
        } catch {
          // Ignore if packForms unavailable
        }
        return { lemmas: Array.from(lemmas), importIds: Array.from(importIds) };
      };

      const enrichFormMatchEntry = (
        r: DictionaryEntry,
        overrideMeaning?: string,
        formImportIds: string[] = []
      ): DictionaryEntry => {
        const isInflected = norm !== normalizeLookupKey(r.word, config.id);
        const info = isInflected ? explainMultilingualInflection(config.id, clean, r) : {};
        const mergedImportIds = Array.from(
          new Set([...(r.importIds || []), ...formImportIds])
        );
        return {
          ...r,
          isFormMatch: true,
          importIds: mergedImportIds.length > 0 ? mergedImportIds : undefined,
          conjugatedForm: clean,
          inflectedSurface: clean,
          grammarSuffix: info.grammarSuffix,
          grammarMeaning: info.grammarMeaning || (isInflected ? overrideMeaning : undefined),
          grammarSteps: info.grammarSteps,
          grammarComponents: info.grammarComponents || r.grammarComponents,
        };
      };

      const buildFormResult = async (
        entries: DictionaryEntry[],
        extraTerms: string[],
        overrideMeaning?: string,
        options?: { isFormsTable?: boolean; formImportIds?: string[] }
      ): Promise<DictionaryEntry> => {
        const prepared = entries.map((r) => {
          const isInflected = norm !== normalizeLookupKey(r.word, config.id);
          const info = isInflected ? explainMultilingualInflection(config.id, clean, r) : {};
          const mergedImportIds = Array.from(
            new Set([...(r.importIds || []), ...(options?.formImportIds || [])])
          );
          return {
            ...r,
            isFormMatch: Boolean(options?.isFormsTable),
            importIds: mergedImportIds.length > 0 ? mergedImportIds : undefined,
            conjugatedForm: isInflected || options?.isFormsTable ? clean : undefined,
            inflectedSurface: isInflected || options?.isFormsTable ? clean : undefined,
            grammarSuffix: info.grammarSuffix,
            grammarMeaning: info.grammarMeaning || (isInflected ? overrideMeaning : undefined),
            grammarSteps: info.grammarSteps,
            grammarComponents: info.grammarComponents || r.grammarComponents,
          };
        });
        const sorted = await attachFrequencyToEntriesAndSort(config.id, prepared, extraTerms);
        const dbExamples = await findDbExamplesForTerms(config.id, [clean, sorted[0].word]);
        return attachExamplesToEntry({ ...sorted[0], allEntries: sorted }, dbExamples);
      };

      // -----------------------------------------------------------------
      // Tier (a): Exact Dictionary Entry by Normalized Key (DB + Starter)
      //           + Promote any forms-table matches as separate entry chips
      //           ranked after direct dictionary matches
      // -----------------------------------------------------------------
      const exactDbMatches = await findExactDbEntries(config.id, [clean]);
      exactDbMatches.sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0));
      const exactStarter = exactMap.get(clean) || exactMap.get(norm);

      const dbFormInfo = await readPackFormInfo(norm);
      const formLemmas = new Set<string>(dbFormInfo.lemmas);
      for (const sEntry of aliasMap.get(clean) || aliasMap.get(norm) || []) {
        formLemmas.add(sEntry.word);
      }

      if (exactDbMatches.length > 0 || exactStarter) {
        const rawExactList: DictionaryEntry[] = (
          exactDbMatches.length > 0
            ? exactDbMatches.map((m) => dbEntryToDictionaryEntry(config.id, m))
            : [starterEntryToDictionaryEntry(config.id, exactStarter!)]
        ).map((e) => ({ ...e, isFormMatch: false }));

        // Enrich Korean light-verb compounds (공부하다) with grammarMeaning & 2-part Breakdown
        if (config.id === 'ko' && rawExactList.length > 0) {
          const koLvInfo = explainMultilingualInflection('ko', clean, rawExactList[0]);
          if (koLvInfo.grammarMeaning) {
            rawExactList[0] = {
              ...rawExactList[0],
              grammarSuffix: koLvInfo.grammarSuffix,
              grammarMeaning: koLvInfo.grammarMeaning,
              grammarSteps: koLvInfo.grammarSteps,
              grammarComponents: koLvInfo.grammarComponents || rawExactList[0].grammarComponents,
            };
          }
        }

        const directHeadNorms = new Set(
          rawExactList.map((e) => normalizeLookupKey(e.word, config.id))
        );
        const distinctFormLemmas = isProperNoun
          ? []
          : Array.from(formLemmas).filter(
              (l) => !directHeadNorms.has(normalizeLookupKey(l, config.id))
            );

        let formEntries: DictionaryEntry[] = [];
        if (distinctFormLemmas.length > 0) {
          const resolvedFormEntries = await resolveLemmaEntries(config.id, distinctFormLemmas);
          formEntries = resolvedFormEntries.map((matchedEntry) =>
            enrichFormMatchEntry(matchedEntry, undefined, dbFormInfo.importIds)
          );
        }

        const combinedSorted = await attachFrequencyToEntriesAndSort(
          config.id,
          [...rawExactList, ...formEntries],
          [clean, ...(lemma ? [lemma] : [])]
        );
        const primary = combinedSorted[0];
        const dbExamples = await findDbExamplesForTerms(config.id, [clean, primary.word]);
        return attachExamplesToEntry({ ...primary, allEntries: combinedSorted }, dbExamples);
      }

      // -----------------------------------------------------------------
      // Tier (b): `forms` Table Lookup (Most Frequent Entry First)
      // -----------------------------------------------------------------
      if (!isProperNoun && formLemmas.size > 0) {
        const resolved = await resolveLemmaEntries(config.id, Array.from(formLemmas));
        if (resolved.length > 0) {
          return await buildFormResult(resolved, [clean, ...(lemma ? [lemma] : [])], undefined, {
            isFormsTable: true,
            formImportIds: dbFormInfo.importIds,
          });
        }
      }

      // -----------------------------------------------------------------
      // Turkish-specific Step (c): turkishCandidates(word) fallback (max 3 lemmas, order preserved)
      // Step (d): if none exist, return null ("No definition found")
      // -----------------------------------------------------------------
      if (config.id === 'tr') {
        const candidates = getCachedTurkishCandidates(
          clean,
          isProperNoun ? { properNoun: true } : undefined
        );
        if (candidates.length > 0) {
          const uniqueCandLemmas = Array.from(
            new Set(
              candidates
                .map((c) => normalizeLookupKey(c.lemma, 'tr'))
                .filter((k) => Boolean(k) && k !== norm)
            )
          );

          if (uniqueCandLemmas.length > 0) {
            const [dbRows, importDateById] = await Promise.all([
              findExactDbEntries('tr', uniqueCandLemmas),
              loadImportDatesById('tr'),
            ]);

            const dbByNorm = new Map<string, JmdictEntryItem[]>();
            for (const row of dbRows) {
              const rowNorm = normalizeLookupKey(row.primaryWord, 'tr');
              if (rowNorm) {
                const list = dbByNorm.get(rowNorm) || [];
                list.push(row);
                dbByNorm.set(rowNorm, list);
              }
              for (const k of row.kanji || []) {
                const kn = normalizeLookupKey(k.text, 'tr');
                if (kn && kn !== rowNorm) {
                  const list = dbByNorm.get(kn) || [];
                  list.push(row);
                  dbByNorm.set(kn, list);
                }
              }
            }

            const kept: DictionaryEntry[] = [];
            const seenLemmas = new Set<string>();

            for (const cand of candidates) {
              const candNorm = normalizeLookupKey(cand.lemma, 'tr');
              if (!candNorm || candNorm === norm || seenLemmas.has(candNorm)) continue;

              const matchingDb = dbByNorm.get(candNorm);
              let rawForLemma: DictionaryEntry[] = [];
              if (matchingDb && matchingDb.length > 0) {
                rawForLemma = matchingDb.map((r) => dbEntryToDictionaryEntry('tr', r));
              } else {
                const starterHit = exactMap.get(cand.lemma) || exactMap.get(candNorm);
                if (starterHit) {
                  rawForLemma = [starterEntryToDictionaryEntry('tr', starterHit)];
                }
              }

              if (rawForLemma.length === 0) continue;

              seenLemmas.add(candNorm);
              const mergedForLemma = mergeDuplicateEntries('tr', rawForLemma, importDateById);
              const picked =
                mergedForLemma.find((e) =>
                  e.partsOfSpeech.some((p) =>
                    cand.kind === 'verb' ? /verb/i.test(p) : !/verb/i.test(p)
                  )
                ) || mergedForLemma[0];

              const info = explainMultilingualInflection('tr', clean, picked);
              kept.push({
                ...picked,
                isStemmerFallback: true,
                removedEndings: cand.via.slice(),
                conjugatedForm: clean,
                inflectedSurface: clean,
                grammarSuffix: info.grammarSuffix,
                grammarMeaning: info.grammarMeaning,
                grammarSteps: info.grammarSteps,
                grammarComponents: info.grammarComponents || picked.grammarComponents,
              });

              if (kept.length >= 3) break;
            }

            if (kept.length > 0) {
              // Enrich frequency ranks without altering candidate order from turkishCandidates()
              try {
                const freqIds = kept.map((e) => `tr:${normalizeLookupKey(e.word, 'tr')}`);
                const freqRows = await db.frequencyEntries.bulkGet(freqIds);
                for (let i = 0; i < kept.length; i++) {
                  const fRow = freqRows[i];
                  if (fRow && typeof fRow.rank === 'number' && fRow.rank > 0) {
                    const rank =
                      kept[i].frequencyRank && kept[i].frequencyRank! > 0
                        ? Math.min(kept[i].frequencyRank!, fRow.rank)
                        : fRow.rank;
                    kept[i] = {
                      ...kept[i],
                      frequencyRank: rank,
                      frequencyBand: deriveBandFromRank(rank),
                    };
                  }
                }
              } catch {
                // Ignore DB frequency error
              }

              const dbExamples = await findDbExamplesForTerms('tr', [clean, kept[0].word]);
              return attachExamplesToEntry({ ...kept[0], allEntries: kept }, dbExamples);
            }
          }
        }

        return null;
      }

      // Check explicitly provided lemma argument if distinct
      if (lemma && lemma.trim() && normalizeLookupKey(lemma, config.id) !== norm) {
        const lemmaResolved = await resolveLemmaEntries(config.id, [lemma.trim()]);
        if (lemmaResolved.length > 0) {
          return await buildFormResult(lemmaResolved, [clean, lemma.trim()]);
        }
      }

      // -----------------------------------------------------------------
      // Tier (c): Accent-Insensitive Match — ONLY when 1 dictionary word matches
      // -----------------------------------------------------------------
      const folded = foldAccentInsensitive(clean, config.id);
      if (folded) {
        const foldedCandidates: DictionaryEntry[] = [];
        const uniqueHeadwords = new Set<string>();

        try {
          const foldRows = await db.jmdictEntries
            .where('forms')
            .equals(`${FOLD_FORM_PREFIX}${folded}`)
            .filter((r) => (r.languageCode || 'ja') === config.id && !r.kinds?.includes('sentences'))
            .toArray();
          for (const r of foldRows) {
            const headKey = normalizeLookupKey(r.primaryWord, config.id);
            if (headKey) uniqueHeadwords.add(headKey);
            foldedCandidates.push(dbEntryToDictionaryEntry(config.id, r));
          }
        } catch {
          // Ignore DB error
        }

        for (const sEntry of starterList) {
          const headMatches = foldAccentInsensitive(sEntry.word, config.id) === folded;
          const aliasMatches = (sEntry.aliases || []).some(
            (a) => foldAccentInsensitive(a, config.id) === folded
          );
          if (headMatches || aliasMatches) {
            const headKey = normalizeLookupKey(sEntry.word, config.id);
            if (headKey && !uniqueHeadwords.has(headKey)) {
              uniqueHeadwords.add(headKey);
              foldedCandidates.push(starterEntryToDictionaryEntry(config.id, sEntry));
            }
          }
        }

        if (uniqueHeadwords.size === 1 && foldedCandidates.length > 0) {
          return await buildFormResult(
            foldedCandidates,
            [clean, foldedCandidates[0].word],
            'accent-insensitive match'
          );
        }
      }

      // -----------------------------------------------------------------
      // Tier (d): Capitalisation Variants Lookup
      // -----------------------------------------------------------------
      const capVariants = collectCapitalisationVariants(clean, config.id);
      if (capVariants.length > 0) {
        const capFormsQuery = Array.from(
          new Set(
            capVariants.flatMap((v) => [v, normalizeLookupKey(v, config.id)]).filter(Boolean)
          )
        );
        try {
          const capDbRows = await db.jmdictEntries
            .where('forms')
            .anyOf(capFormsQuery)
            .filter((r) => (r.languageCode || 'ja') === config.id && !r.kinds?.includes('sentences'))
            .toArray();
          if (capDbRows.length > 0) {
            const mapped = capDbRows.map((m) => dbEntryToDictionaryEntry(config.id, m));
            return await buildFormResult(mapped, [clean, ...capVariants]);
          }
        } catch {
          // Ignore DB error
        }

        const capStarterHits: StarterLexiconEntry[] = [];
        for (const v of capFormsQuery) {
          const s = exactMap.get(v) || aliasMap.get(v)?.[0];
          if (s && !capStarterHits.includes(s)) capStarterHits.push(s);
        }
        if (capStarterHits.length > 0) {
          const mapped = capStarterHits.map((s) => starterEntryToDictionaryEntry(config.id, s));
          return await buildFormResult(mapped, [clean, ...capVariants]);
        }

        // Also check packForms with capitalisation variants' normalized keys
        try {
          const formKeys: [string, string][] = Array.from(
            new Set(capVariants.map((v) => normalizeLookupKey(v, config.id)).filter(Boolean))
          ).map((k) => [config.id, k]);
          if (formKeys.length > 0) {
            const capFormRows = await db.packForms.bulkGet(formKeys);
            const capLemmas = Array.from(
              new Set(
                capFormRows
                  .flatMap((r) => (r ? r.lemmas : []))
                  .map((l) => l.trim())
                  .filter(Boolean)
              )
            );
              if (capLemmas.length > 0) {
                const resolved = await resolveLemmaEntries(config.id, capLemmas);
                if (resolved.length > 0) {
                  const capFormImportIds = Array.from(
                    new Set(capFormRows.flatMap((r) => (r?.importIds ? r.importIds : [])))
                  );
                  return await buildFormResult(resolved, [clean, ...capVariants], undefined, {
                    isFormsTable: true,
                    formImportIds: capFormImportIds,
                  });
                }
              }
          }
        } catch {
          // Ignore DB error
        }
      }

      // -----------------------------------------------------------------
      // Tier (e): Conservative Morphological / Vowel-Harmony / Stem Fallback
      // -----------------------------------------------------------------
      const stemCandidates = generateLookupCandidates(config.id, clean, lemma).filter(
        (c) => normalizeLookupKey(c, config.id) !== norm
      );

      if (stemCandidates.length > 0) {
        const stemQueryKeys = collectNormalizedForms(stemCandidates, config.id);
        try {
          const stemMatches = await db.jmdictEntries
            .where('forms')
            .anyOf(stemQueryKeys)
            .filter((r) => r.languageCode === config.id && !r.kinds?.includes('sentences'))
            .toArray();

          if (stemMatches.length > 0) {
            // For Turkish, prefer longest valid dictionary root; otherwise priorityScore
            stemMatches.sort((a, b) => {
              if (config.id === 'tr' && a.primaryWord.length !== b.primaryWord.length) {
                return b.primaryWord.length - a.primaryWord.length;
              }
              return (b.priorityScore || 0) - (a.priorityScore || 0);
            });
            const converted = stemMatches.map((m) => dbEntryToDictionaryEntry(config.id, m));
            return await buildFormResult(converted, [clean, ...(lemma ? [lemma] : [])]);
          }
        } catch {
          // Ignore DB error and check starter
        }

        // Starter stem fallback (prefer longest root for Turkish)
        const starterHits: StarterLexiconEntry[] = [];
        for (const c of stemCandidates) {
          const cNorm = normalizeLookupKey(c, config.id);
          const s = exactMap.get(c) || exactMap.get(cNorm) || aliasMap.get(c)?.[0] || aliasMap.get(cNorm)?.[0];
          if (s && !starterHits.includes(s)) starterHits.push(s);
        }
        if (starterHits.length > 0) {
          if (config.id === 'tr') {
            starterHits.sort((a, b) => b.word.length - a.word.length);
          }
          const converted = starterHits.map((s) => starterEntryToDictionaryEntry(config.id, s));
          return await buildFormResult(converted, [clean, ...(lemma ? [lemma] : [])]);
        }
      }

      // 4. Mandarin character fallback: build pinyin even for unindexed Hanzi compounds
      if (config.id === 'zh' && HANZI_REGEX.test(clean)) {
        const pyInfo = buildMandarinPinyinSegments(clean);
        return {
          id: `zh-pinyin-${clean}`,
          word: clean,
          readings: pyInfo.reading ? [pyInfo.reading] : [],
          meanings: [`No dictionary entry found for "${clean}".`],
          partsOfSpeech: ['Word'],
          furiganaSegments: pyInfo.furiganaSegments,
          isSampleFallback: true,
        };
      }

      return null;
    },

    async searchDictionary(query: string, limit = 20): Promise<DictionaryEntry[]> {
      const q = normalizeLookupKey(query, config.id);
      if (!q) {
        return starterList.slice(0, limit).map((e) => starterEntryToDictionaryEntry(config.id, e));
      }

      const results: DictionaryEntry[] = [];
      const seen = new Set<string>();

      try {
        const [dbMatches, importDateById] = await Promise.all([
          db.jmdictEntries
            .where('languageCode')
            .equals(config.id)
            .filter(
              (e) =>
                !e.kinds?.includes('sentences') &&
                (normalizeLookupKey(e.primaryWord, config.id).includes(q) ||
                  e.forms.some(
                    (f) => !f.startsWith(FOLD_FORM_PREFIX) && normalizeLookupKey(f, config.id).includes(q)
                  ) ||
                  e.senses.some((s) => s.glosses.some((g) => g.toLowerCase().includes(q))))
            )
            .limit(limit * 4)
            .toArray(),
          loadImportDatesById(config.id),
        ]);
        const merged = mergeDuplicateEntries(
          config.id,
          dbMatches.map((m) => dbEntryToDictionaryEntry(config.id, m)),
          importDateById
        );
        for (const item of merged) {
          if (results.length >= limit) break;
          seen.add(normalizeLookupKey(item.word, config.id));
          results.push(item);
        }
      } catch {
        // Ignore DB error in offline/SSR contexts
      }

      for (const entry of starterList) {
        if (results.length >= limit) break;
        const entryNorm = normalizeLookupKey(entry.word, config.id);
        if (seen.has(entryNorm)) continue;
        const hit =
          entryNorm.includes(q) ||
          (entry.readings || []).some((r) => normalizeLookupKey(r, config.id).includes(q)) ||
          entry.meanings.some((m) => m.toLowerCase().includes(q));
        if (hit) {
          seen.add(entryNorm);
          results.push(starterEntryToDictionaryEntry(config.id, entry));
        }
      }

      return results.slice(0, limit);
    },

    getFrequency(word: string): number | null {
      return findStarterEntry(config.id, word)?.frequencyRank ?? null;
    },

    getLevel(word: string): string | null {
      const entry = findStarterEntry(config.id, word);
      return entry?.level || null;
    },

    getReading(token: Token | string) {
      const surface = typeof token === 'string' ? token : token.surface;
      if (config.id === 'zh' && HANZI_REGEX.test(surface)) {
        const starterZh = findStarterEntry('zh', surface);
        const dictReading =
          zhLexiconCache?.readingsByWord.get(surface) ||
          (starterZh?.word === surface ? starterZh.readings?.[0] : undefined);
        const pyInfo = buildMandarinPinyinSegments(surface, dictReading);
        return {
          displayReading: pyInfo.reading || undefined,
          furiganaSegments: pyInfo.furiganaSegments,
          romanization: pyInfo.reading || undefined,
        };
      }
      const starter = findStarterEntry(config.id, surface);
      const reading = starter?.readings?.[0] || (typeof token !== 'string' ? token.reading : undefined);
      return {
        displayReading: reading,
        romanization: reading,
      };
    },

    async lookupGrammar(query: string): Promise<GrammarPoint[]> {
      const points = config.grammarPoints || [];
      const q = query.trim().toLowerCase();
      if (!q) return points;
      return points.filter(
        (g) =>
          g.title.toLowerCase().includes(q) ||
          g.pattern.toLowerCase().includes(q) ||
          g.explanation.toLowerCase().includes(q)
      );
    },
  };
}
