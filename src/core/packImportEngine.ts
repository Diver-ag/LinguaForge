import { pinyin } from 'pinyin-pro';
import {
  type FrequencyEntryItem,
  type ImportRecord,
  type InstalledLanguagePackRecord,
  type JmdictEntryItem,
  type KanjiEntryItem,
  type LinguaForgeDatabase,
  type PackFormItem,
} from '../db/db';
import { deriveBandFromRank, deriveFrequencyInfo } from '../packs/japanese/jmdictFrequency';
import {
  isEasierLevel,
  parseKanjiListTable,
  resolveRowJlptLevel,
  SINGLE_KANJI_REGEX,
} from '../packs/japanese/kanjiListParser';
import { mapFrequencyRankToLevel } from './languagePack';
import {
  FOLD_FORM_PREFIX,
  collectDictionaryForms,
  normalizeExactSpelling,
  normalizeLookupKey,
} from './textNormalize';
import {
  extractDictRowsFromTable,
  extractFormRowsFromTable,
  extractFrequencyRowsFromTable,
  parseDelimitedPackTable,
} from './packCsvParser';
import { detectAndDecodePackContent } from './packFormatDetector';

export const FAST_IMPORT_BATCH_SIZE = 5000;
export const MAIN_THREAD_IMPORT_BATCH_SIZE = 2000;
export const PROGRESS_THROTTLE_MS = 200; // <= 5 progress updates/sec

export interface ImportProgressMeta {
  phase: 'importing' | 'saving';
  processedEntries?: number;
  totalEntries?: number;
}

export interface RawPackEntryInput {
  id?: string;
  word: string;
  traditionalForm?: string;
  readings?: string[];
  meanings: string[];
  partsOfSpeech?: string[];
  level?: string;
  frequencyRank?: number;
  aliases?: string[];
  priorityTags?: string[];
  examples?: { original: string; translation: string; reading?: string }[];
}

export interface ExtractedPackData {
  entries: RawPackEntryInput[];
  forms: Record<string, string[]>;
}

export interface FastPackImportOptions {
  importId?: string;
  sourceTag?: 'hosted' | 'manual' | 'bundled';
  hostedFileId?: string;
  manifestVersion?: string;
  sha256?: string;
  variant?: string;
  fileUrl?: string;
  description?: string;
  version?: string;
  skipInstalledPackUpdate?: boolean;
  defaultPackVersion?: string;
}

export interface FastPackImportRequest {
  languageId: string;
  content: Uint8Array | ArrayBuffer | string;
  kind: 'dictionary' | 'frequency' | 'forms' | 'kanji-levels';
  fileName: string;
  format?: string;
  options?: FastPackImportOptions;
}

export interface FastPackImportResult {
  importedCount: number;
  hasDictionary?: boolean;
  matchedCount?: number;
  importId: string;
  fileSize: number;
  durationMs: number;
  executionThread?: 'worker' | 'main-thread';
}

export function transformJmdictSimplifiedWord(
  w: any,
  index: number,
  languageId: string,
  importId: string
): JmdictEntryItem | null {
  if (!w || typeof w !== 'object') return null;

  const kanjiList: { text: string; common?: boolean; tags?: string[] }[] = (
    Array.isArray(w.kanji) ? w.kanji : []
  )
    .map((k: any) => ({
      text: normalizeExactSpelling(String(k?.text || '')),
      common: Boolean(k?.common),
      tags: Array.isArray(k?.tags)
        ? k.tags.map((t: any) => String(t).trim()).filter(Boolean)
        : [],
    }))
    .filter((k: { text: string }) => Boolean(k.text));

  const kanaList: { text: string; common?: boolean; tags?: string[] }[] = (
    Array.isArray(w.kana) ? w.kana : []
  )
    .map((k: any) => ({
      text: normalizeExactSpelling(String(k?.text || '')),
      common: Boolean(k?.common),
      tags: Array.isArray(k?.tags)
        ? k.tags.map((t: any) => String(t).trim()).filter(Boolean)
        : [],
    }))
    .filter((k: { text: string }) => Boolean(k.text));

  const commonKanji = kanjiList.find((k) => k.common);
  const commonKana = kanaList.find((k) => k.common);
  const primaryWord =
    commonKanji?.text || kanjiList[0]?.text || commonKana?.text || kanaList[0]?.text || '';
  if (!primaryWord) return null;

  const primaryReading = commonKana?.text || kanaList[0]?.text || '';

  const formTerms: string[] = [];
  for (const k of kanjiList) if (k.text) formTerms.push(k.text);
  for (const r of kanaList) if (r.text) formTerms.push(r.text);
  const forms = collectDictionaryForms(formTerms, languageId);

  const tagsSet = new Set<string>();
  let anyCommon = false;
  for (const k of kanjiList) {
    if (k.common) anyCommon = true;
    for (const t of k.tags || []) tagsSet.add(t);
  }
  for (const r of kanaList) {
    if (r.common) anyCommon = true;
    for (const t of r.tags || []) tagsSet.add(t);
  }
  if (anyCommon && tagsSet.size === 0) {
    tagsSet.add('spec1');
  }
  const priorityTags = Array.from(tagsSet);
  const freq = deriveFrequencyInfo(priorityTags);

  const senseArr = Array.isArray(w.sense) ? w.sense : [];
  const senses: { partsOfSpeech: string[]; glosses: string[] }[] = senseArr
    .map((s: any) => {
      const glosses: string[] = [];
      if (Array.isArray(s?.gloss)) {
        for (const g of s.gloss) {
          if (typeof g === 'string') {
            const txt = g.trim();
            if (txt) glosses.push(txt);
          } else if (g && typeof g === 'object') {
            const lang = g.lang || g['xml:lang'];
            if (lang && lang !== 'eng' && lang !== 'en') {
              continue;
            }
            const txt = String(g.text ?? g.$ ?? '').trim();
            if (txt) glosses.push(txt);
          }
        }
      }
      const partsOfSpeech: string[] = Array.isArray(s?.partOfSpeech)
        ? s.partOfSpeech.map((p: any) => String(p).trim()).filter(Boolean)
        : typeof s?.partOfSpeech === 'string' && s.partOfSpeech.trim()
        ? [s.partOfSpeech.trim()]
        : [];
      return { partsOfSpeech, glosses };
    })
    .filter(
      (s: { partsOfSpeech: string[]; glosses: string[] }) =>
        s.glosses.length > 0 || s.partsOfSpeech.length > 0
    );

  if (!senses.some((s) => s.glosses.length > 0)) {
    return null;
  }

  const examples = extractJmdictExamplesFromSenses(senseArr);
  const entryId =
    languageId === 'ja'
      ? String(w.id ?? `dictionary-${primaryWord}-${index}`)
      : w.id !== undefined && w.id !== null
      ? `${languageId}-${String(w.id)}`
      : `${importId}-${index}-${primaryWord}`;

  return {
    id: entryId,
    languageCode: languageId,
    forms,
    kanji: kanjiList,
    kana: kanaList,
    senses,
    primaryWord,
    primaryReading,
    priorityScore: freq.priorityScore,
    priorityTags,
    frequencyBand: priorityTags.length > 0 ? freq.frequencyBand : undefined,
    frequencyRank: freq.frequencyRank,
    importIds: [importId],
    kinds: ['dictionary'],
    ...(examples.length > 0 ? { examples } : {}),
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Download cancelled', 'AbortError');
  }
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function extractJmdictExamplesFromSenses(
  senseArr: unknown[]
): { original: string; translation: string; reading?: string }[] {
  const out: { original: string; translation: string; reading?: string }[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(senseArr)) return out;

  for (const s of senseArr) {
    if (!s || typeof s !== 'object') continue;
    const rawExamples = (s as Record<string, any>).examples;
    if (!Array.isArray(rawExamples)) continue;

    for (const ex of rawExamples) {
      if (!ex || typeof ex !== 'object') continue;
      let original = '';
      let translation = '';
      let reading: string | undefined;

      if (Array.isArray(ex.sentences)) {
        for (const sent of ex.sentences) {
          if (!sent || typeof sent !== 'object') continue;
          const lang = String(sent.land ?? sent.lang ?? sent['xml:lang'] ?? '').toLowerCase();
          const txt = String(sent.text ?? '').trim();
          if (!txt) continue;
          if (lang === 'eng' || lang === 'en') {
            if (!translation) translation = txt;
          } else if (!original) {
            original = txt;
          }
        }
      } else {
        original = String(ex.original ?? ex.sentence ?? ex.japanese ?? ex.jpn ?? '').trim();
        translation = String(ex.translation ?? ex.english ?? ex.eng ?? '').trim();
      }
      if (typeof ex.reading === 'string' && ex.reading.trim()) {
        reading = ex.reading.trim();
      }

      if (original && !seen.has(original)) {
        seen.add(original);
        out.push({
          original,
          translation,
          ...(reading ? { reading } : {}),
        });
      }
    }
  }
  return out;
}

export function isJmdictSimplifiedPayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object') return false;

  const hasEntryShape = (item: unknown): boolean => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const rec = item as Record<string, unknown>;
    return (
      (Array.isArray(rec.kanji) || Array.isArray(rec.kana)) &&
      Array.isArray(rec.sense)
    );
  };

  if (Array.isArray(parsed)) {
    for (let i = 0; i < Math.min(parsed.length, 10); i++) {
      if (hasEntryShape(parsed[i])) return true;
    }
    return false;
  }

  const obj = parsed as Record<string, unknown>;
  if (hasEntryShape(obj)) return true;

  const candidateLists = [obj.words, obj.entries, obj.items];
  for (const list of candidateLists) {
    if (Array.isArray(list)) {
      for (let i = 0; i < Math.min(list.length, 10); i++) {
        if (hasEntryShape(list[i])) return true;
      }
    }
  }
  return false;
}

function extractJmdictSimplifiedItem(obj: Record<string, any>): RawPackEntryInput | null {
  const kanjiArr = Array.isArray(obj.kanji) ? obj.kanji : [];
  const kanaArr = Array.isArray(obj.kana) ? obj.kana : [];
  const senseArr = Array.isArray(obj.sense) ? obj.sense : [];

  const kanjiItems = kanjiArr
    .map((k: any) => ({
      text: String(k?.text ?? '').trim(),
      common: Boolean(k?.common),
      tags: Array.isArray(k?.tags) ? k.tags.map((t: any) => String(t).trim()).filter(Boolean) : [],
    }))
    .filter((k: { text: string }) => Boolean(k.text));

  const kanaItems = kanaArr
    .map((k: any) => ({
      text: String(k?.text ?? '').trim(),
      common: Boolean(k?.common),
      tags: Array.isArray(k?.tags) ? k.tags.map((t: any) => String(t).trim()).filter(Boolean) : [],
    }))
    .filter((k: { text: string }) => Boolean(k.text));

  const commonKanji = kanjiItems.find((k: { common: boolean }) => k.common);
  const commonKana = kanaItems.find((k: { common: boolean }) => k.common);
  const word = commonKanji?.text || kanjiItems[0]?.text || commonKana?.text || kanaItems[0]?.text || '';
  if (!word) return null;

  const readings = Array.from(new Set(kanaItems.map((k: { text: string }) => k.text)));
  const aliases = Array.from(
    new Set([
      ...kanjiItems.map((k: { text: string }) => k.text),
      ...kanaItems.map((k: { text: string }) => k.text),
    ])
  ).filter((a) => a !== word);

  const meaningsSet = new Set<string>();
  const posSet = new Set<string>();

  for (const s of senseArr) {
    if (!s || typeof s !== 'object') continue;
    const rawPos = Array.isArray(s.partOfSpeech)
      ? s.partOfSpeech
      : typeof s.partOfSpeech === 'string'
      ? [s.partOfSpeech]
      : [];
    for (const p of rawPos) {
      const cleanP = String(p).trim();
      if (cleanP) posSet.add(cleanP);
    }

    if (Array.isArray(s.gloss)) {
      for (const g of s.gloss) {
        if (typeof g === 'string') {
          const txt = g.trim();
          if (txt) meaningsSet.add(txt);
        } else if (g && typeof g === 'object') {
          const lang = g.lang || g['xml:lang'];
          if (lang && lang !== 'eng' && lang !== 'en') {
            continue;
          }
          const txt = String(g.text ?? g.$ ?? '').trim();
          if (txt) meaningsSet.add(txt);
        }
      }
    }
  }

  const meanings = Array.from(meaningsSet);
  if (meanings.length === 0) {
    return null;
  }

  const examples = extractJmdictExamplesFromSenses(senseArr);

  const tagsSet = new Set<string>();
  let anyCommon = false;
  for (const k of kanjiItems) {
    if (k.common) anyCommon = true;
    for (const t of k.tags) tagsSet.add(t);
  }
  for (const k of kanaItems) {
    if (k.common) anyCommon = true;
    for (const t of k.tags) tagsSet.add(t);
  }
  if (anyCommon && tagsSet.size === 0) {
    tagsSet.add('spec1');
  }

  return {
    id: obj.id !== undefined ? String(obj.id) : undefined,
    word,
    readings,
    meanings,
    partsOfSpeech: posSet.size > 0 ? Array.from(posSet) : undefined,
    aliases: aliases.length > 0 ? aliases : undefined,
    priorityTags: tagsSet.size > 0 ? Array.from(tagsSet) : undefined,
    examples: examples.length > 0 ? examples : undefined,
  };
}

export function normalizeRawPackItem(
  item: unknown,
  kind: 'dictionary' | 'frequency' = 'dictionary'
): RawPackEntryInput | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, any>;

  if (Array.isArray(obj.kanji) || Array.isArray(obj.kana) || Array.isArray(obj.sense)) {
    return extractJmdictSimplifiedItem(obj);
  }

  const word = String(obj.w ?? obj.word ?? obj.term ?? obj.headword ?? '').trim();
  if (!word) return null;

  const tradRaw = typeof obj.t === 'string' ? obj.t.trim() : '';
  const traditionalForm = tradRaw && tradRaw !== word ? tradRaw : undefined;

  const readingsRaw = obj.r ?? obj.readings ?? obj.reading ?? obj.pinyin ?? '';
  const readings = Array.isArray(readingsRaw)
    ? readingsRaw.map((v) => String(v).trim()).filter(Boolean)
    : String(readingsRaw || '')
        .split(/[;|]/)
        .map((v) => v.trim())
        .filter(Boolean);

  const meaningsRaw = obj.m ?? obj.meanings ?? obj.meaning ?? obj.glosses ?? obj.definition ?? '';
  const meanings = Array.isArray(meaningsRaw)
    ? meaningsRaw.map((v) => String(v).trim()).filter(Boolean)
    : String(meaningsRaw || '')
        .split(/[;|]/)
        .map((v) => v.trim())
        .filter(Boolean);

  const posRaw = obj.p ?? obj.partsOfSpeech ?? obj.pos;
  const partsOfSpeech = Array.isArray(posRaw)
    ? posRaw.map((v) => String(v).trim()).filter(Boolean)
    : typeof posRaw === 'string' && posRaw.trim()
    ? posRaw
        .split(/[,;|]/)
        .map((v) => v.trim())
        .filter(Boolean)
    : undefined;

  const rankNum = Number(obj.f ?? obj.frequencyRank ?? obj.rank ?? obj.freq);
  const frequencyRank = Number.isFinite(rankNum) && rankNum > 0 ? Math.round(rankNum) : undefined;

  const levelRaw = obj.level ?? obj.cefr ?? obj.hsk ?? obj.topik ?? obj.jlpt;
  const level = typeof levelRaw === 'string' && levelRaw.trim() ? levelRaw.trim() : undefined;

  const aliases: string[] = Array.isArray(obj.aliases)
    ? obj.aliases.map((v) => String(v).trim()).filter(Boolean)
    : [];
  if (traditionalForm && !aliases.includes(traditionalForm)) {
    aliases.push(traditionalForm);
  }

  return {
    id: typeof obj.id === 'string' ? obj.id : undefined,
    word,
    traditionalForm,
    readings,
    meanings:
      meanings.length > 0
        ? meanings
        : kind === 'frequency'
        ? [`Frequency entry (${word})`]
        : [word],
    partsOfSpeech,
    level,
    frequencyRank,
    aliases: aliases.length > 0 ? aliases : undefined,
  };
}

function generateZhPinyinReading(word: string): string {
  if (!word || !/[\u4e00-\u9fff\u3400-\u4dbf]/.test(word)) return '';
  try {
    return String(pinyin(word, { toneType: 'symbol' }) || '').trim();
  } catch {
    return '';
  }
}

export function normalizeEntriesToJmdictItems(
  languageId: string,
  importId: string,
  entries: RawPackEntryInput[],
  kind: 'dictionary' | 'frequency' = 'dictionary'
): JmdictEntryItem[] {
  const out: JmdictEntryItem[] = [];
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i];
    const word = normalizeExactSpelling(String(raw.word || ''));
    if (!word) continue;

    const readings = Array.isArray(raw.readings)
      ? raw.readings.map((r) => normalizeExactSpelling(String(r))).filter(Boolean)
      : [];
    if (languageId === 'zh' && readings.length === 0) {
      const py = generateZhPinyinReading(word);
      if (py) readings.push(py);
    }

    const meanings = Array.isArray(raw.meanings)
      ? raw.meanings.map((m) => String(m).trim()).filter(Boolean)
      : [];
    const pos =
      Array.isArray(raw.partsOfSpeech) && raw.partsOfSpeech.length > 0 ? raw.partsOfSpeech : [];

    const formTerms = [word, ...readings];
    if (raw.traditionalForm) {
      formTerms.push(normalizeExactSpelling(raw.traditionalForm));
    }
    for (const a of raw.aliases || []) {
      const clean = normalizeExactSpelling(String(a));
      if (clean) formTerms.push(clean);
    }
    const forms = collectDictionaryForms(formTerms, languageId);

    const freqRank =
      typeof raw.frequencyRank === 'number' && Number.isFinite(raw.frequencyRank)
        ? raw.frequencyRank
        : undefined;
    const priorityTags = Array.isArray(raw.priorityTags) ? raw.priorityTags : [];
    const freqInfo = deriveFrequencyInfo(priorityTags, freqRank);
    const resolvedRank = freqRank ?? freqInfo.frequencyRank;
    const frequencyBand =
      resolvedRank !== undefined
        ? deriveBandFromRank(resolvedRank)
        : priorityTags.length > 0
        ? freqInfo.frequencyBand
        : undefined;
    const priorityScore = resolvedRank
      ? Math.max(freqInfo.priorityScore, Math.max(10, 10000 - Math.min(9990, resolvedRank)))
      : Math.max(100, freqInfo.priorityScore);

    // Never fabricate CEFR/HSK/TOPIK levels from frequency ranks on non-Japanese dictionaries
    const resolvedLevel =
      raw.level || (languageId === 'ja' ? mapFrequencyRankToLevel(languageId, resolvedRank) : undefined);

    const isCommon =
      resolvedRank !== undefined ? resolvedRank <= 2500 : priorityTags.length > 0 || true;
    const kanjiList = raw.traditionalForm
      ? [
          { text: word, common: isCommon },
          { text: normalizeExactSpelling(raw.traditionalForm), common: isCommon },
        ]
      : [{ text: word, common: isCommon }];

    out.push({
      id: raw.id ? `${languageId}-${raw.id}` : `${importId}-${i}-${word}`,
      languageCode: languageId,
      forms,
      kanji: kanjiList,
      kana: readings.map((r) => ({ text: r })),
      senses: [
        {
          partsOfSpeech: pos,
          glosses: meanings.length > 0 ? meanings : [`Vocabulary entry (${word})`],
        },
      ],
      primaryWord: word,
      primaryReading: readings[0] || '',
      priorityScore,
      priorityTags,
      frequencyBand,
      frequencyRank: resolvedRank,
      jlptLevel: resolvedLevel,
      importIds: [importId],
      kinds: [kind],
      ...(raw.examples && raw.examples.length > 0 ? { examples: raw.examples } : {}),
    });
  }
  return out;
}

export function normalizeFormsMap(
  rawForms: unknown,
  languageId?: string
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!rawForms || typeof rawForms !== 'object' || Array.isArray(rawForms)) {
    return out;
  }

  for (const [rawKey, rawVal] of Object.entries(rawForms as Record<string, unknown>)) {
    const formKey = normalizeLookupKey(rawKey, languageId);
    if (!formKey) continue;

    const lemmaList = Array.isArray(rawVal)
      ? rawVal.map((v) => normalizeExactSpelling(String(v))).filter(Boolean)
      : typeof rawVal === 'string'
      ? rawVal
          .split(/[;|]/)
          .map((v) => normalizeExactSpelling(v))
          .filter(Boolean)
      : [];

    if (lemmaList.length === 0) continue;
    if (!out[formKey]) {
      out[formKey] = [];
    }
    for (const l of lemmaList) {
      if (!out[formKey].includes(l)) {
        out[formKey].push(l);
      }
    }
  }

  return out;
}

export function extractRawPackDataFromParsedJson(
  parsed: unknown,
  maxRows?: number,
  languageId?: string
): ExtractedPackData {
  let rawArray: unknown[] | null = null;
  let forms: Record<string, string[]> = {};

  if (Array.isArray(parsed)) {
    rawArray = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, any>;
    if (Array.isArray(obj.entries)) {
      rawArray = obj.entries;
    } else if (Array.isArray(obj.words)) {
      rawArray = obj.words;
    } else if (Array.isArray(obj.items)) {
      rawArray = obj.items;
    } else if (Array.isArray(obj.kanji) || Array.isArray(obj.kana) || Array.isArray(obj.sense)) {
      rawArray = [obj];
    } else if (obj.forms && typeof obj.forms === 'object' && !Array.isArray(obj.forms)) {
      rawArray = [];
    } else {
      const mapped: unknown[] = [];
      for (const [k, v] of Object.entries(obj)) {
        if (k === 'version' || k === 'manifestVersion' || k === 'languages') continue;
        if (typeof v === 'string') {
          mapped.push({ word: k, meanings: [v] });
        } else if (v && typeof v === 'object' && !Array.isArray(v)) {
          mapped.push({ word: k, ...v });
        }
        if (maxRows !== undefined && mapped.length >= maxRows) break;
      }
      if (mapped.length > 0) {
        rawArray = mapped;
      }
    }
    if (obj.forms && typeof obj.forms === 'object') {
      forms = normalizeFormsMap(obj.forms, languageId);
    }
  }

  if (!rawArray) {
    throw new Error('Unexpected pack bundle format.');
  }

  const out: RawPackEntryInput[] = [];
  for (const item of rawArray) {
    const normalized = normalizeRawPackItem(item);
    if (normalized) {
      out.push(normalized);
      if (maxRows !== undefined && out.length >= maxRows) break;
    }
  }
  return { entries: out, forms };
}

export async function storePackFormsBatchedTx(
  targetDb: LinguaForgeDatabase,
  languageId: string,
  formsMap: Record<string, string[]>,
  options?: {
    importId?: string;
    signal?: AbortSignal;
    batchSize?: number;
    yieldBetweenBatches?: boolean;
    onBatchProgress?: (done: number, total: number) => void;
  }
): Promise<number> {
  const entries = Object.entries(formsMap);
  if (entries.length === 0) return 0;

  const effectiveBatchSize = Math.max(200, options?.batchSize || FAST_IMPORT_BATCH_SIZE);
  const total = entries.length;
  for (let i = 0; i < total; i += effectiveBatchSize) {
    throwIfAborted(options?.signal);
    const slice = entries.slice(i, i + effectiveBatchSize);
    const keys: [string, string][] = slice.map(([form]) => [languageId, form]);

    await targetDb.transaction('rw', [targetDb.packForms], async () => {
      const existingRows = await targetDb.packForms.bulkGet(keys);
      const toPut: PackFormItem[] = [];
      for (let j = 0; j < slice.length; j++) {
        const [form, lemmas] = slice[j];
        const prev = existingRows[j];
        const mergedLemmas = prev
          ? Array.from(new Set([...prev.lemmas, ...lemmas]))
          : lemmas;
        const nextImportIds = options?.importId
          ? Array.from(new Set([...(prev?.importIds || []), options.importId]))
          : prev?.importIds;
        const nextByImport = options?.importId
          ? {
              ...(prev?.lemmasByImport || {}),
              [options.importId]: lemmas,
            }
          : prev?.lemmasByImport;

        const row: PackFormItem = {
          languageCode: languageId,
          form,
          lemmas: mergedLemmas,
        };
        if (nextImportIds && nextImportIds.length > 0) {
          row.importIds = nextImportIds;
        }
        if (nextByImport) {
          row.lemmasByImport = nextByImport;
        }
        toPut.push(row);
      }
      await targetDb.packForms.bulkPut(toPut);
    });

    options?.onBatchProgress?.(Math.min(i + slice.length, total), total);
    if (options?.yieldBetweenBatches) {
      await yieldToMainThread();
    }
  }
  return total;
}

function addFormMapping(
  target: Map<string, Set<string>>,
  rawForm: string,
  rawLemma: string,
  languageId: string
): void {
  const formKey = normalizeLookupKey(rawForm, languageId);
  const lemmaClean = normalizeExactSpelling(rawLemma);
  if (!formKey || !lemmaClean) return;
  let set = target.get(formKey);
  if (!set) {
    set = new Set<string>();
    target.set(formKey, set);
  }
  set.add(lemmaClean);
}

/**
 * Executes decoding, parsing, and batched transactional IndexedDB writes
 * for non-Japanese dictionary, frequency, and word-forms files.
 * Zero per-row console logging; progress updates throttled to at most 5 times/sec.
 */
export async function executeFastNonJapaneseImport(
  targetDb: LinguaForgeDatabase,
  request: FastPackImportRequest,
  callbacks?: {
    signal?: AbortSignal;
    batchSize?: number;
    yieldBetweenBatches?: boolean;
    executionThread?: 'worker' | 'main-thread';
    onProgress?: (percent: number, stage: string, meta?: ImportProgressMeta) => void;
  }
): Promise<FastPackImportResult> {
  const startedAt = Date.now();
  const { languageId, content, kind, fileName, options } = request;
  const signal = callbacks?.signal;
  const effectiveBatchSize = Math.max(
    200,
    callbacks?.batchSize ||
      (callbacks?.yieldBetweenBatches ? MAIN_THREAD_IMPORT_BATCH_SIZE : FAST_IMPORT_BATCH_SIZE)
  );
  const shouldYield = Boolean(callbacks?.yieldBetweenBatches);
  const executionThread: 'worker' | 'main-thread' =
    callbacks?.executionThread || (shouldYield ? 'main-thread' : 'worker');

  let lastEmitAt = 0;
  const emitProgress = (
    percent: number,
    stage: string,
    force = false,
    meta?: ImportProgressMeta
  ) => {
    if (!callbacks?.onProgress) return;
    const now = Date.now();
    if (!force && percent < 100 && now - lastEmitAt < PROGRESS_THROTTLE_MS) {
      return;
    }
    lastEmitAt = now;
    callbacks.onProgress(percent, stage, meta);
  };

  throwIfAborted(signal);
  emitProgress(0, 'Importing entries...', true, { phase: 'importing' });

  const detected = await detectAndDecodePackContent(content, {
    packTitle: fileName,
    filePath: fileName,
    declaredFormat: request.format,
  });
  throwIfAborted(signal);

  const resolvedSourceTag: 'hosted' | 'manual' | 'bundled' = options?.sourceTag || 'manual';

  if (kind === 'forms') {
    const formMap = new Map<string, Set<string>>();

    if (detected.format === 'csv' || detected.format === 'tsv') {
      const table = parseDelimitedPackTable(detected.text, fileName);
      const rows = extractFormRowsFromTable(table);
      for (const r of rows) {
        addFormMapping(formMap, r.form, r.lemma, languageId);
      }
    } else if (detected.format === 'jsonl') {
      const lines = detected.text.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const t = lines[idx].trim();
        if (!t) continue;
        let obj: any = null;
        try {
          obj = JSON.parse(t);
        } catch (err: any) {
          throw new Error(
            `Failed to parse "${fileName}" (detected ${detected.detectedLabel}) on line ${idx + 1}: ${err?.message || 'invalid JSONL'}`
          );
        }
        if (Array.isArray(obj) && obj.length >= 2) {
          addFormMapping(formMap, String(obj[0] || ''), String(obj[1] || ''), languageId);
        } else if (obj && typeof obj === 'object') {
          const rawForm = String(obj.form ?? obj.surface ?? obj.inflection ?? obj.word ?? '');
          const rawLemmas = obj.lemmas ?? obj.lemma ?? obj.base ?? obj.baseform ?? obj.target;
          if (Array.isArray(rawLemmas)) {
            for (const l of rawLemmas) addFormMapping(formMap, rawForm, String(l || ''), languageId);
          } else if (typeof rawLemmas === 'string') {
            for (const l of rawLemmas.split(/[;|]/)) {
              addFormMapping(formMap, rawForm, l, languageId);
            }
          }
        }
      }
    } else if (detected.format === 'json') {
      let data: any = null;
      try {
        data = JSON.parse(detected.text);
      } catch (err: any) {
        throw new Error(
          `Failed to parse "${fileName}" (detected ${detected.detectedLabel}): ${err?.message || 'invalid JSON'}`
        );
      }
      if (!data || typeof data !== 'object') {
        throw new Error(
          `Invalid word-forms format in "${fileName}" (detected ${detected.detectedLabel}).`
        );
      }

      if (data.forms && typeof data.forms === 'object' && !Array.isArray(data.forms)) {
        const normalized = normalizeFormsMap(data.forms, languageId);
        for (const [f, lemmas] of Object.entries(normalized)) {
          for (const l of lemmas) addFormMapping(formMap, f, l, languageId);
        }
      } else {
        const list = Array.isArray(data)
          ? data
          : Array.isArray(data.entries)
          ? data.entries
          : Array.isArray(data.items)
          ? data.items
          : null;
        if (list) {
          for (const it of list) {
            if (Array.isArray(it) && it.length >= 2) {
              addFormMapping(formMap, String(it[0] || ''), String(it[1] || ''), languageId);
            } else if (it && typeof it === 'object') {
              const rawForm = String(it.form ?? it.surface ?? it.inflection ?? it.word ?? '');
              const rawLemmas = it.lemmas ?? it.lemma ?? it.base ?? it.baseform ?? it.target;
              if (Array.isArray(rawLemmas)) {
                for (const l of rawLemmas) addFormMapping(formMap, rawForm, String(l || ''), languageId);
              } else if (typeof rawLemmas === 'string') {
                for (const l of rawLemmas.split(/[;|]/)) {
                  addFormMapping(formMap, rawForm, l, languageId);
                }
              }
            }
          }
        } else {
          const normalized = normalizeFormsMap(data, languageId);
          for (const [f, lemmas] of Object.entries(normalized)) {
            for (const l of lemmas) addFormMapping(formMap, f, l, languageId);
          }
        }
      }
    } else {
      throw new Error(
        `Unsupported word-forms format in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    if (formMap.size === 0) {
      throw new Error(
        `No valid word forms found in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    const now = Date.now();
    const importId =
      options?.importId ||
      (resolvedSourceTag === 'hosted'
        ? `hosted-${languageId}-${options?.hostedFileId || 'forms'}-${now}`
        : `custom-${languageId}-forms-${now}`);

    const plainFormsMap: Record<string, string[]> = {};
    for (const [f, set] of formMap.entries()) {
      plainFormsMap[f] = Array.from(set);
    }

    const totalForms = Object.keys(plainFormsMap).length;
    emitProgress(
      15,
      `Importing 0 / ${totalForms.toLocaleString()} entries`,
      true,
      { phase: 'importing', processedEntries: 0, totalEntries: totalForms }
    );
    const totalSaved = await storePackFormsBatchedTx(targetDb, languageId, plainFormsMap, {
      importId,
      signal,
      batchSize: effectiveBatchSize,
      yieldBetweenBatches: shouldYield,
      onBatchProgress: (done, total) => {
        const pct = Math.min(92, 15 + Math.round((done / Math.max(1, total)) * 77));
        emitProgress(
          pct,
          `Importing ${done.toLocaleString()} / ${total.toLocaleString()} entries`,
          false,
          { phase: 'importing', processedEntries: done, totalEntries: total }
        );
      },
    });

    emitProgress(96, 'Saving', true, {
      phase: 'saving',
      processedEntries: totalSaved,
      totalEntries: totalSaved,
    });

    const durationMs = Math.max(1, Date.now() - startedAt);
    const imp: ImportRecord = {
      importId,
      languageCode: languageId,
      kind: 'forms',
      fileName,
      fileSize: detected.sizeBytes,
      fingerprint: options?.sha256 || `${importId}-${totalSaved}`,
      date: now,
      entryCount: totalSaved,
      durationMs,
      version: options?.version || options?.manifestVersion || 'custom',
      description:
        options?.description ||
        `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} word forms import (${fileName})`,
      sourceTag: resolvedSourceTag,
      hostedFileId: options?.hostedFileId,
      manifestVersion: options?.manifestVersion,
      sha256: options?.sha256,
      variant: options?.variant,
      fileUrl: options?.fileUrl,
    };

    await targetDb.transaction('rw', [targetDb.imports], async () => {
      await targetDb.imports.put(imp);
    });

    emitProgress(100, 'Saving', true, {
      phase: 'saving',
      processedEntries: totalSaved,
      totalEntries: totalSaved,
    });
    return {
      importedCount: totalSaved,
      importId,
      fileSize: detected.sizeBytes,
      durationMs,
      executionThread,
    };
  }

  if (kind === 'frequency') {
    const rawFreqRows: Array<{ word: string; rank: number }> = [];

    if (detected.format === 'csv' || detected.format === 'tsv') {
      const table = parseDelimitedPackTable(detected.text, fileName, 'frequency');
      const extracted = extractFrequencyRowsFromTable(table);
      for (const r of extracted) {
        rawFreqRows.push({ word: r.word, rank: r.rank });
      }
    } else if (detected.format === 'jsonl') {
      const lines = detected.text.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const t = lines[idx].trim();
        if (!t) continue;
        let obj: any = null;
        try {
          obj = JSON.parse(t);
        } catch (err: any) {
          throw new Error(
            `Failed to parse "${fileName}" (detected ${detected.detectedLabel}) on line ${idx + 1}: ${err?.message || 'invalid JSONL'}`
          );
        }
        if (typeof obj === 'string') {
          const w = normalizeExactSpelling(obj);
          if (w) rawFreqRows.push({ word: w, rank: idx + 1 });
        } else if (obj && typeof obj === 'object') {
          const w = normalizeExactSpelling(
            String(obj.word ?? obj.expression ?? obj.text ?? obj.surface ?? obj.w ?? '')
          );
          const r = Number(obj.rank ?? obj.frequencyRank ?? obj.freq ?? obj.f ?? idx + 1);
          if (w && Number.isFinite(r) && r > 0) rawFreqRows.push({ word: w, rank: Math.round(r) });
        }
      }
    } else if (detected.format === 'json') {
      let data: any = null;
      try {
        data = JSON.parse(detected.text);
      } catch (err: any) {
        throw new Error(
          `Failed to parse "${fileName}" (detected ${detected.detectedLabel}): ${err?.message || 'invalid JSON'}`
        );
      }
      if (!data || typeof data !== 'object') {
        throw new Error(
          `Invalid frequency format in "${fileName}" (detected ${detected.detectedLabel}): expected JSON array or object.`
        );
      }
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data.entries)
        ? data.entries
        : Array.isArray(data.words)
        ? data.words
        : Array.isArray(data.items)
        ? data.items
        : null;

      if (list) {
        list.forEach((it: any, idx: number) => {
          if (typeof it === 'string') {
            const w = normalizeExactSpelling(it);
            if (w) rawFreqRows.push({ word: w, rank: idx + 1 });
          } else if (it && typeof it === 'object') {
            const w = normalizeExactSpelling(
              String(it.word ?? it.expression ?? it.text ?? it.surface ?? it.w ?? '')
            );
            const r = Number(it.rank ?? it.frequencyRank ?? it.freq ?? it.f ?? idx + 1);
            if (w && Number.isFinite(r) && r > 0) rawFreqRows.push({ word: w, rank: Math.round(r) });
          }
        });
      } else {
        for (const [k, v] of Object.entries(data)) {
          if (k === 'version' || k === 'kind') continue;
          const w = normalizeExactSpelling(k);
          const r = Number(v);
          if (w && Number.isFinite(r) && r > 0) rawFreqRows.push({ word: w, rank: Math.round(r) });
        }
      }
    } else {
      throw new Error(
        `Unsupported frequency format in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    const dedupMap = new Map<string, { word: string; normalizedWord: string; rank: number }>();
    for (const row of rawFreqRows) {
      const exact = normalizeExactSpelling(row.word);
      const normKey = normalizeLookupKey(exact, languageId);
      if (!normKey || !Number.isFinite(row.rank) || row.rank <= 0) continue;
      const prev = dedupMap.get(normKey);
      if (!prev || row.rank < prev.rank) {
        dedupMap.set(normKey, { word: exact, normalizedWord: normKey, rank: Math.round(row.rank) });
      }
    }

    const uniqueRows = Array.from(dedupMap.values());
    if (uniqueRows.length === 0) {
      throw new Error(
        `No valid frequency entries found in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    const now = Date.now();
    const importId =
      options?.importId ||
      (resolvedSourceTag === 'hosted'
        ? `hosted-${languageId}-${options?.hostedFileId || 'frequency'}-${now}`
        : `custom-${languageId}-frequency-${now}`);

    emitProgress(
      15,
      `Importing 0 / ${uniqueRows.length.toLocaleString()} entries`,
      true,
      { phase: 'importing', processedEntries: 0, totalEntries: uniqueRows.length }
    );
    for (let i = 0; i < uniqueRows.length; i += effectiveBatchSize) {
      throwIfAborted(signal);
      const slice = uniqueRows.slice(i, i + effectiveBatchSize);
      const ids = slice.map((item) => `${languageId}:${item.normalizedWord}`);

      await targetDb.transaction('rw', [targetDb.frequencyEntries], async () => {
        const existingRows = await targetDb.frequencyEntries.bulkGet(ids);
        const toPut: FrequencyEntryItem[] = [];
        for (let j = 0; j < slice.length; j++) {
          const item = slice[j];
          const existing = existingRows[j];
          const ranksByImport: Record<string, number> = {
            ...(existing?.ranksByImport || {}),
            [importId]: item.rank,
          };
          const bestRank = Math.min(
            ...Object.values(ranksByImport).filter((r): r is number => typeof r === 'number' && r > 0)
          );
          toPut.push({
            id: ids[j],
            languageCode: languageId,
            word: existing?.word || item.word,
            normalizedWord: item.normalizedWord,
            rank: Number.isFinite(bestRank) ? bestRank : item.rank,
            importIds: Array.from(new Set([...(existing?.importIds || []), importId])),
            ranksByImport,
            updatedAt: now,
          });
        }
        await targetDb.frequencyEntries.bulkPut(toPut);
      });

      const doneCount = Math.min(i + slice.length, uniqueRows.length);
      const ratio = doneCount / Math.max(1, uniqueRows.length);
      emitProgress(
        Math.min(90, 15 + Math.round(ratio * 75)),
        `Importing ${doneCount.toLocaleString()} / ${uniqueRows.length.toLocaleString()} entries`,
        false,
        { phase: 'importing', processedEntries: doneCount, totalEntries: uniqueRows.length }
      );
      if (shouldYield) {
        await yieldToMainThread();
      }
    }

    emitProgress(94, 'Saving', true, {
      phase: 'saving',
      processedEntries: uniqueRows.length,
      totalEntries: uniqueRows.length,
    });

    let hasDictionary = false;
    let matchedCount: number | undefined = undefined;
    const dictKeys = new Set<string>();
    await targetDb.jmdictEntries
      .where('languageCode')
      .equals(languageId)
      .each((e) => {
        if (e.kinds?.includes('sentences')) return;
        hasDictionary = true;
        if (e.primaryWord) {
          const k = normalizeLookupKey(e.primaryWord, languageId);
          if (k) dictKeys.add(k);
        }
        for (const f of e.forms || []) {
          if (f.startsWith(FOLD_FORM_PREFIX)) continue;
          const k = normalizeLookupKey(f, languageId);
          if (k) dictKeys.add(k);
        }
      });

    if (hasDictionary) {
      let matches = 0;
      for (const row of uniqueRows) {
        if (dictKeys.has(row.normalizedWord)) matches++;
      }
      matchedCount = matches;
    }

    const durationMs = Math.max(1, Date.now() - startedAt);
    const imp: ImportRecord = {
      importId,
      languageCode: languageId,
      kind: 'frequency',
      fileName,
      fileSize: detected.sizeBytes,
      fingerprint: options?.sha256 || `${importId}-${uniqueRows.length}`,
      date: now,
      entryCount: uniqueRows.length,
      durationMs,
      version: options?.version || options?.manifestVersion || 'custom',
      description:
        options?.description ||
        `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} frequency import (${fileName})`,
      sourceTag: resolvedSourceTag,
      hostedFileId: options?.hostedFileId,
      manifestVersion: options?.manifestVersion,
      sha256: options?.sha256,
      variant: options?.variant,
      fileUrl: options?.fileUrl,
    };

    await targetDb.transaction('rw', [targetDb.imports], async () => {
      await targetDb.imports.put(imp);
    });

    emitProgress(100, 'Saving', true, {
      phase: 'saving',
      processedEntries: uniqueRows.length,
      totalEntries: uniqueRows.length,
    });
    return {
      importedCount: uniqueRows.length,
      hasDictionary,
      matchedCount,
      importId,
      fileSize: detected.sizeBytes,
      durationMs,
      executionThread,
    };
  }

  if (kind === 'kanji-levels') {
    const parsedTable = parseKanjiListTable(detected.text, fileName);
    const {
      charCol,
      levelCol,
      readingCol,
      onCol,
      kunCol,
      meaningCol,
      strokeCol,
    } = parsedTable.detectedMapping;
    const inferredLevel = parsedTable.inferredLevel;
    const now = Date.now();
    const importId =
      options?.importId ||
      (resolvedSourceTag === 'hosted'
        ? `hosted-${languageId}-${options?.hostedFileId || 'kanji-levels'}-${now}`
        : `custom-${languageId}-kanji-levels-${now}`);

    const kanjiMap = new Map<string, KanjiEntryItem>();
    for (const row of parsedTable.rows) {
      const rawChar = charCol >= 0 ? (row[charCol] || '').normalize('NFC').trim() : '';
      if (!rawChar || !SINGLE_KANJI_REGEX.test(rawChar)) continue;

      const rawLvl = levelCol >= 0 ? row[levelCol] : '';
      const lvl = resolveRowJlptLevel(rawLvl, inferredLevel);

      const onReadings: string[] = [];
      const kunReadings: string[] = [];
      if (onCol !== -1 && row[onCol]) {
        onReadings.push(
          ...row[onCol]
            .split(/[,;/、\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        );
      }
      if (kunCol !== -1 && row[kunCol]) {
        kunReadings.push(
          ...row[kunCol]
            .split(/[,;/、\s]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        );
      }
      if (readingCol !== -1 && row[readingCol] && onReadings.length === 0 && kunReadings.length === 0) {
        const rParts = row[readingCol]
          .split(/[,;/、\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const r of rParts) {
          if (/[\u30a0-\u30ff]/.test(r)) onReadings.push(r);
          else kunReadings.push(r);
        }
      }

      const meanings: string[] = [];
      if (meaningCol !== -1 && row[meaningCol]) {
        meanings.push(
          ...row[meaningCol]
            .split(/[,;/|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        );
      }

      let strokeCount: number | undefined = undefined;
      if (strokeCol !== -1 && row[strokeCol]) {
        const parsedStroke = parseInt(row[strokeCol].replace(/\D/g, ''), 10);
        if (!Number.isNaN(parsedStroke) && parsedStroke > 0) strokeCount = parsedStroke;
      }

      const existing = kanjiMap.get(rawChar);
      if (existing) {
        if (isEasierLevel(lvl, existing.jlptLevel)) {
          existing.jlptLevel = lvl;
        }
        if (onReadings.length > 0) {
          existing.readings = {
            ...existing.readings,
            on: Array.from(new Set([...(existing.readings?.on || []), ...onReadings])),
          };
        }
        if (kunReadings.length > 0) {
          existing.readings = {
            ...existing.readings,
            kun: Array.from(new Set([...(existing.readings?.kun || []), ...kunReadings])),
          };
        }
        if (meanings.length > 0) {
          existing.meanings = Array.from(new Set([...(existing.meanings || []), ...meanings]));
        }
        if (strokeCount && !existing.strokeCount) {
          existing.strokeCount = strokeCount;
        }
        existing.updatedAt = now;
      } else {
        kanjiMap.set(rawChar, {
          character: rawChar,
          jlptLevel: lvl,
          readings:
            onReadings.length > 0 || kunReadings.length > 0
              ? { on: onReadings, kun: kunReadings }
              : undefined,
          meanings: meanings.length > 0 ? meanings : undefined,
          strokeCount,
          importIds: [importId],
          updatedAt: now,
        });
      }
    }

    const kanjiList = Array.from(kanjiMap.values());
    if (kanjiList.length === 0) {
      throw new Error(
        `No valid kanji entries found in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    emitProgress(
      15,
      `Importing 0 / ${kanjiList.length.toLocaleString()} entries`,
      true,
      { phase: 'importing', processedEntries: 0, totalEntries: kanjiList.length }
    );

    for (let i = 0; i < kanjiList.length; i += effectiveBatchSize) {
      throwIfAborted(signal);
      const slice = kanjiList.slice(i, i + effectiveBatchSize);
      const chars = slice.map((item) => item.character);

      await targetDb.transaction('rw', [targetDb.kanjiEntries], async () => {
        const existingRows = await targetDb.kanjiEntries.bulkGet(chars);
        const toPut: KanjiEntryItem[] = [];
        for (let j = 0; j < slice.length; j++) {
          const item = slice[j];
          const prev = existingRows[j];
          if (!prev) {
            toPut.push(item);
          } else {
            const nextLevel = isEasierLevel(item.jlptLevel, prev.jlptLevel)
              ? item.jlptLevel
              : prev.jlptLevel;
            const mergedOn = Array.from(
              new Set([...(prev.readings?.on || []), ...(item.readings?.on || [])])
            );
            const mergedKun = Array.from(
              new Set([...(prev.readings?.kun || []), ...(item.readings?.kun || [])])
            );
            const mergedMeanings = Array.from(
              new Set([...(prev.meanings || []), ...(item.meanings || [])])
            );
            toPut.push({
              character: item.character,
              jlptLevel: nextLevel,
              readings:
                mergedOn.length > 0 || mergedKun.length > 0
                  ? { ...(prev.readings || {}), on: mergedOn, kun: mergedKun }
                  : prev.readings,
              meanings: mergedMeanings.length > 0 ? mergedMeanings : prev.meanings,
              strokeCount: prev.strokeCount || item.strokeCount,
              importIds: Array.from(new Set([...(prev.importIds || []), importId])),
              updatedAt: now,
            });
          }
        }
        await targetDb.kanjiEntries.bulkPut(toPut);
      });

      const doneCount = Math.min(i + slice.length, kanjiList.length);
      const ratio = doneCount / Math.max(1, kanjiList.length);
      emitProgress(
        Math.min(92, 15 + Math.round(ratio * 77)),
        `Importing ${doneCount.toLocaleString()} / ${kanjiList.length.toLocaleString()} entries`,
        false,
        { phase: 'importing', processedEntries: doneCount, totalEntries: kanjiList.length }
      );
      if (shouldYield) {
        await yieldToMainThread();
      }
    }

    emitProgress(96, 'Saving', true, {
      phase: 'saving',
      processedEntries: kanjiList.length,
      totalEntries: kanjiList.length,
    });

    const durationMs = Math.max(1, Date.now() - startedAt);
    const imp: ImportRecord = {
      importId,
      languageCode: languageId,
      kind: 'kanji-levels',
      fileName,
      fileSize: detected.sizeBytes,
      fingerprint: options?.sha256 || `${importId}-${kanjiList.length}`,
      date: now,
      entryCount: kanjiList.length,
      durationMs,
      version: options?.version || options?.manifestVersion || 'custom',
      description:
        options?.description ||
        `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} kanji-levels import (${fileName})`,
      sourceTag: resolvedSourceTag,
      hostedFileId: options?.hostedFileId,
      manifestVersion: options?.manifestVersion,
      sha256: options?.sha256,
      variant: options?.variant,
      fileUrl: options?.fileUrl,
    };

    await targetDb.transaction('rw', [targetDb.imports], async () => {
      await targetDb.imports.put(imp);
    });

    emitProgress(100, 'Saving', true, {
      phase: 'saving',
      processedEntries: kanjiList.length,
      totalEntries: kanjiList.length,
    });

    return {
      importedCount: kanjiList.length,
      importId,
      fileSize: detected.sizeBytes,
      durationMs,
      executionThread,
    };
  }

  // kind === 'dictionary'
  const parsedEntries: RawPackEntryInput[] = [];
  let parsedForms: Record<string, string[]> = {};
  let jmdictRawWords: any[] | null = null;

  if (detected.format === 'csv' || detected.format === 'tsv') {
    const table = parseDelimitedPackTable(detected.text, fileName, 'common-dict');
    const dictRows = extractDictRowsFromTable(table);
    for (const r of dictRows) {
      parsedEntries.push({
        word: r.word,
        readings: r.readings,
        meanings: r.meanings,
        partsOfSpeech: r.partsOfSpeech,
        level: r.level,
        frequencyRank: r.frequencyRank,
      });
    }
  } else if (detected.format === 'jsonl') {
    const lines = detected.text.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const t = lines[idx].trim();
      if (!t) continue;
      let obj: unknown = null;
      try {
        obj = JSON.parse(t);
      } catch (err: any) {
        throw new Error(
          `Failed to parse "${fileName}" (detected ${detected.detectedLabel}) on line ${idx + 1}: ${err?.message || 'invalid JSONL'}`
        );
      }
      const norm = normalizeRawPackItem(obj, 'dictionary');
      if (norm) parsedEntries.push(norm);
    }
  } else if (detected.format === 'json') {
    let data: any = null;
    try {
      data = JSON.parse(detected.text);
    } catch (err: any) {
      throw new Error(
        `Failed to parse "${fileName}" (detected ${detected.detectedLabel}): ${err?.message || 'invalid JSON'}`
      );
    }
    if (!data || typeof data !== 'object') {
      throw new Error(
        `Invalid dictionary JSON in "${fileName}" (detected ${detected.detectedLabel}): expected JSON object or array.`
      );
    }

    if (request.format === 'jmdict-simplified-zip' || isJmdictSimplifiedPayload(data)) {
      jmdictRawWords = Array.isArray(data)
        ? data
        : Array.isArray(data.words)
        ? data.words
        : Array.isArray(data.entries)
        ? data.entries
        : Array.isArray(data.items)
        ? data.items
        : [data];
      if (data.forms && typeof data.forms === 'object') {
        parsedForms = normalizeFormsMap(data.forms, languageId);
      }
    } else {
      const isJmdict = !Array.isArray(data) && Array.isArray(data.words);
      if (Array.isArray(data) || Array.isArray(data.entries) || isJmdict || Array.isArray(data.items)) {
        const extracted = extractRawPackDataFromParsedJson(data, undefined, languageId);
        parsedEntries.push(...extracted.entries);
        parsedForms = extracted.forms;
      } else {
        const list: any[] = Object.entries(data).map(([word, val]: [string, any]) =>
          typeof val === 'object' && val !== null
            ? { word, ...val }
            : { word, meanings: [String(val)] }
        );
        for (const item of list) {
          const normalizedItem = normalizeRawPackItem(item, 'dictionary');
          if (normalizedItem) {
            parsedEntries.push(normalizedItem);
          }
        }
      }
    }
  } else {
    throw new Error(
      `Unsupported dictionary format in "${fileName}" (detected ${detected.detectedLabel}).`
    );
  }

  if (jmdictRawWords !== null) {
    const totalRaw = jmdictRawWords.length;
    if (totalRaw === 0) {
      throw new Error(
        `No valid vocabulary entries were found in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    throwIfAborted(signal);
    const now = Date.now();
    const importId =
      options?.importId ||
      (resolvedSourceTag === 'hosted'
        ? `hosted-${languageId}-${options?.hostedFileId || kind}-${now}`
        : `custom-${languageId}-${kind}-${now}`);

    emitProgress(
      12,
      `Importing 0 / ${totalRaw.toLocaleString()} entries`,
      true,
      { phase: 'importing', processedEntries: 0, totalEntries: totalRaw }
    );

    let importedCount = 0;
    for (let i = 0; i < totalRaw; i += effectiveBatchSize) {
      throwIfAborted(signal);
      const sliceEnd = Math.min(i + effectiveBatchSize, totalRaw);
      const batchItems: JmdictEntryItem[] = [];
      for (let j = i; j < sliceEnd; j++) {
        const item = transformJmdictSimplifiedWord(jmdictRawWords[j], j, languageId, importId);
        if (item) {
          batchItems.push(item);
        }
      }
      if (batchItems.length > 0) {
        await targetDb.transaction('rw', [targetDb.jmdictEntries], async () => {
          await targetDb.jmdictEntries.bulkPut(batchItems);
        });
        importedCount += batchItems.length;
      }
      const ratio = Math.min(1, sliceEnd / Math.max(1, totalRaw));
      emitProgress(
        Math.min(92, 12 + Math.round(ratio * 80)),
        `Importing ${sliceEnd.toLocaleString()} / ${totalRaw.toLocaleString()} entries`,
        false,
        { phase: 'importing', processedEntries: sliceEnd, totalEntries: totalRaw }
      );
      if (shouldYield) {
        await yieldToMainThread();
      }
    }

    if (importedCount === 0) {
      throw new Error(
        `No valid vocabulary entries were found in "${fileName}" (detected ${detected.detectedLabel}).`
      );
    }

    if (Object.keys(parsedForms).length > 0) {
      throwIfAborted(signal);
      await storePackFormsBatchedTx(targetDb, languageId, parsedForms, {
        importId,
        signal,
        batchSize: effectiveBatchSize,
        yieldBetweenBatches: shouldYield,
      });
    }

    emitProgress(96, 'Saving', true, {
      phase: 'saving',
      processedEntries: importedCount,
      totalEntries: importedCount,
    });

    const totalCount = await targetDb.jmdictEntries
      .where('languageCode')
      .equals(languageId)
      .filter((r) => !r.kinds?.includes('sentences'))
      .count();
    const durationMs = Math.max(1, Date.now() - startedAt);

    const imp: ImportRecord = {
      importId,
      languageCode: languageId,
      kind: 'dictionary',
      fileName,
      fileSize: detected.sizeBytes,
      fingerprint: options?.sha256 || `${importId}-${importedCount}`,
      date: now,
      entryCount: importedCount,
      durationMs,
      version: options?.version || options?.manifestVersion || 'custom',
      description:
        options?.description ||
        `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} dictionary import (${fileName})`,
      sourceTag: resolvedSourceTag,
      hostedFileId: options?.hostedFileId,
      manifestVersion: options?.manifestVersion,
      sha256: options?.sha256,
      variant: options?.variant,
      fileUrl: options?.fileUrl,
    };

    await targetDb.transaction('rw', [targetDb.imports, targetDb.installedPacks], async () => {
      await targetDb.imports.put(imp);

      if (!options?.skipInstalledPackUpdate) {
        const existingPack = await targetDb.installedPacks.get(languageId);
        const nextRecord: InstalledLanguagePackRecord = {
          languageId,
          version:
            options?.manifestVersion ||
            existingPack?.version ||
            options?.defaultPackVersion ||
            '1.0.0',
          installedAt: existingPack?.installedAt || now,
          updatedAt: now,
          source: resolvedSourceTag === 'hosted' ? 'cloud' : existingPack?.source || 'custom',
          entryCount: totalCount,
          sizeBytes: (existingPack?.sizeBytes || 0) + detected.sizeBytes,
          subpacks: Array.from(new Set([...(existingPack?.subpacks || []), importId])),
        };
        await targetDb.installedPacks.put(nextRecord);
      }
    });

    emitProgress(100, 'Saving', true, {
      phase: 'saving',
      processedEntries: importedCount,
      totalEntries: importedCount,
    });
    return {
      importedCount,
      importId,
      fileSize: detected.sizeBytes,
      durationMs,
      executionThread,
    };
  }

  if (parsedEntries.length === 0) {
    throw new Error(
      `No valid vocabulary entries were found in "${fileName}" (detected ${detected.detectedLabel}).`
    );
  }

  throwIfAborted(signal);
  emitProgress(
    12,
    `Importing 0 / ${parsedEntries.length.toLocaleString()} entries`,
    true,
    { phase: 'importing', processedEntries: 0, totalEntries: parsedEntries.length }
  );

  const now = Date.now();
  const importId =
    options?.importId ||
    (resolvedSourceTag === 'hosted'
      ? `hosted-${languageId}-${options?.hostedFileId || kind}-${now}`
      : `custom-${languageId}-${kind}-${now}`);

  const normalized: JmdictEntryItem[] = [];
  if (shouldYield && parsedEntries.length > effectiveBatchSize) {
    for (let i = 0; i < parsedEntries.length; i += effectiveBatchSize) {
      throwIfAborted(signal);
      const chunk = parsedEntries.slice(i, i + effectiveBatchSize);
      const chunkItems = normalizeEntriesToJmdictItems(languageId, importId, chunk, kind);
      // Ensure unique IDs across chunks when raw.id is omitted
      for (let k = 0; k < chunkItems.length; k++) {
        if (!chunk[k]?.id) {
          chunkItems[k].id = `${importId}-${i + k}-${chunkItems[k].primaryWord}`;
        }
        normalized.push(chunkItems[k]);
      }
      const prepDone = Math.min(i + chunk.length, parsedEntries.length);
      emitProgress(
        12 + Math.round((prepDone / Math.max(1, parsedEntries.length)) * 13),
        `Importing ${prepDone.toLocaleString()} / ${parsedEntries.length.toLocaleString()} entries`,
        false,
        { phase: 'importing', processedEntries: prepDone, totalEntries: parsedEntries.length }
      );
      await yieldToMainThread();
    }
  } else {
    normalized.push(...normalizeEntriesToJmdictItems(languageId, importId, parsedEntries, kind));
  }

  for (let i = 0; i < normalized.length; i += effectiveBatchSize) {
    throwIfAborted(signal);
    const slice = normalized.slice(i, i + effectiveBatchSize);
    await targetDb.transaction('rw', [targetDb.jmdictEntries], async () => {
      await targetDb.jmdictEntries.bulkPut(slice);
    });
    const doneCount = Math.min(i + slice.length, normalized.length);
    const ratio = Math.min(1, doneCount / Math.max(1, normalized.length));
    emitProgress(
      Math.min(90, 25 + Math.round(ratio * 65)),
      `Importing ${doneCount.toLocaleString()} / ${normalized.length.toLocaleString()} entries`,
      false,
      { phase: 'importing', processedEntries: doneCount, totalEntries: normalized.length }
    );
    if (shouldYield) {
      await yieldToMainThread();
    }
  }

  if (Object.keys(parsedForms).length > 0) {
    throwIfAborted(signal);
    await storePackFormsBatchedTx(targetDb, languageId, parsedForms, {
      importId,
      signal,
      batchSize: effectiveBatchSize,
      yieldBetweenBatches: shouldYield,
    });
  }

  emitProgress(95, 'Saving', true, {
    phase: 'saving',
    processedEntries: normalized.length,
    totalEntries: normalized.length,
  });

  const totalCount = await targetDb.jmdictEntries.where('languageCode').equals(languageId).count();
  const durationMs = Math.max(1, Date.now() - startedAt);

  const imp: ImportRecord = {
    importId,
    languageCode: languageId,
    kind,
    fileName,
    fileSize: detected.sizeBytes,
    fingerprint: options?.sha256 || `${importId}-${normalized.length}`,
    date: now,
    entryCount: normalized.length,
    durationMs,
    version: options?.version || options?.manifestVersion || 'custom',
    description:
      options?.description ||
      `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} ${kind} import (${fileName})`,
    sourceTag: resolvedSourceTag,
    hostedFileId: options?.hostedFileId,
    manifestVersion: options?.manifestVersion,
    sha256: options?.sha256,
    variant: options?.variant,
    fileUrl: options?.fileUrl,
  };

  await targetDb.transaction('rw', [targetDb.imports, targetDb.installedPacks], async () => {
    await targetDb.imports.put(imp);

    if (!options?.skipInstalledPackUpdate) {
      const existingPack = await targetDb.installedPacks.get(languageId);
      const nextRecord: InstalledLanguagePackRecord = {
        languageId,
        version:
          options?.manifestVersion ||
          existingPack?.version ||
          options?.defaultPackVersion ||
          '1.0.0',
        installedAt: existingPack?.installedAt || now,
        updatedAt: now,
        source: resolvedSourceTag === 'hosted' ? 'cloud' : existingPack?.source || 'custom',
        entryCount: totalCount,
        sizeBytes: (existingPack?.sizeBytes || 0) + detected.sizeBytes,
        subpacks: Array.from(new Set([...(existingPack?.subpacks || []), importId])),
      };
      await targetDb.installedPacks.put(nextRecord);
    }
  });

  emitProgress(100, 'Saving', true, {
    phase: 'saving',
    processedEntries: normalized.length,
    totalEntries: normalized.length,
  });
  return {
    importedCount: normalized.length,
    importId,
    fileSize: detected.sizeBytes,
    durationMs,
    executionThread,
  };
}
