import {
  db,
  deleteJmdictInBatches,
  type FrequencyEntryItem,
  type ImportRecord,
  type InstalledLanguagePackRecord,
  type JmdictEntryItem,
} from '../db/db';
import { ensureDefaultDeck } from '../db/cards';
import { getAllLanguagePacks, getLanguagePack } from '../packs/registry';
import { STARTER_LEXICONS, type StarterLexiconEntry } from '../packs/starterData';
import { JAPANESE_DICTIONARY_SAMPLE } from '../packs/japanese/dictionaryData';
import { deriveBandFromRank, deriveFrequencyInfo } from '../packs/japanese/jmdictFrequency';
import { buildMandarinPinyinSegments, invalidateMandarinLexiconCache } from '../packs/multilingualPack';
import { mapFrequencyRankToLevel } from './languagePack';
import { logEvent } from './eventLogger';
import {
  collectNormalizedForms,
  normalizeExactSpelling,
  normalizeLookupKey,
} from './textNormalize';
import {
  extractDictRowsFromTable,
  extractFrequencyRowsFromTable,
  parseDelimitedPackTable,
} from './packCsvParser';
import {
  PackLoadError,
  decompressGzipBytesToText,
  detectAndDecodePackContent,
  isGzipBytes,
} from './packFormatDetector';

export const DEFAULT_PACK_MANIFEST_URL =
  'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v2.1/packs/manifest.json';
const LEGACY_DEFAULT_MANIFEST_URL =
  'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@main/packs/manifest.json';
export const PACK_MANIFEST_URL_KEY = 'packManifestUrl';
const INSTALLED_PACKS_SEEDED_KEY = 'installedPacksSeededV1';

export interface CloudPackManifestItem {
  version?: string;
  file?: string;
  bundleUrl?: string;
  sizeBytes?: number;
  entryCount?: number;
  checksum?: string;
}

export interface CloudPackManifest {
  manifestVersion?: string;
  updatedAt?: string;
  packs: Record<string, CloudPackManifestItem>;
}

export function resolveManifestPackUrl(
  item: CloudPackManifestItem | undefined,
  manifestUrl: string
): string | null {
  const rawRef = (item?.file || item?.bundleUrl || '').trim();
  if (!rawRef) return null;
  try {
    return new URL(rawRef, manifestUrl).toString();
  } catch {
    if (rawRef.startsWith('http://') || rawRef.startsWith('https://')) {
      return rawRef;
    }
    const base = manifestUrl.replace(/\/[^/]*$/, '/');
    return `${base}${rawRef.replace(/^\.\//, '')}`;
  }
}

export interface PackInstallProgress {
  percent: number;
  stage: string;
  loadedBytes?: number;
  totalBytes?: number;
}

export interface PackInstallResult {
  record: InstalledLanguagePackRecord;
  source: 'starter' | 'cloud' | 'bundled';
  entryCount: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Download cancelled', 'AbortError');
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError')
  );
}

export async function getPackManifestUrl(): Promise<string> {
  try {
    const row = await db.settings.get(PACK_MANIFEST_URL_KEY);
    if (row && typeof row.value === 'string' && row.value.trim()) {
      const val = row.value.trim();
      if (val === LEGACY_DEFAULT_MANIFEST_URL) {
        return DEFAULT_PACK_MANIFEST_URL;
      }
      return val;
    }
  } catch {
    // Ignore DB errors
  }
  return DEFAULT_PACK_MANIFEST_URL;
}

export async function setPackManifestUrl(url: string): Promise<string> {
  const clean = url.trim() || DEFAULT_PACK_MANIFEST_URL;
  await db.settings.put({ key: PACK_MANIFEST_URL_KEY, value: clean });
  return clean;
}

export async function ensureInitialInstalledPacks(): Promise<void> {
  try {
    const existing = await db.installedPacks.toArray();
    if (existing.length > 0) return;

    const seededFlag = await db.settings.get(INSTALLED_PACKS_SEEDED_KEY);
    if (seededFlag?.value === true) return;

    const now = Date.now();
    const jaCount = await db.jmdictEntries.where('languageCode').equals('ja').count().catch(() => 0);
    await db.installedPacks.put({
      languageId: 'ja',
      version: '1.0.4',
      installedAt: now,
      updatedAt: now,
      source: jaCount > 0 ? 'cloud' : 'bundled',
      entryCount: jaCount,
      sizeBytes: jaCount > 0 ? 15728640 : 0,
      subpacks: jaCount > 0 ? ['jmdict-core'] : ['bundled-starter'],
    });
    await db.settings.put({ key: INSTALLED_PACKS_SEEDED_KEY, value: true });
  } catch {
    // Ignore DB errors in non-browser test runners
  }
}

export async function getInstalledPacksMap(): Promise<Record<string, InstalledLanguagePackRecord>> {
  await ensureInitialInstalledPacks();
  try {
    const rows = await db.installedPacks.toArray();
    const map: Record<string, InstalledLanguagePackRecord> = {};
    for (const r of rows) {
      map[r.languageId] = r;
    }
    return map;
  } catch {
    return {};
  }
}

export async function getInstalledLanguageIds(): Promise<string[]> {
  const map = await getInstalledPacksMap();
  const registryIds = getAllLanguagePacks().map((p) => p.id);
  const installed = registryIds.filter((id) => Boolean(map[id]) && map[id].status !== 'partial');
  if (installed.length === 0) {
    return ['ja'];
  }
  return installed;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function checkPackUpdateAvailable(
  installed: InstalledLanguagePackRecord | undefined,
  manifestVersion?: string
): boolean {
  if (!installed) return false;
  const target = manifestVersion || installed.latestManifestVersion;
  if (!target) return false;
  return compareVersions(target, installed.version) > 0;
}

export async function fetchCloudPackManifest(
  url?: string,
  signal?: AbortSignal
): Promise<CloudPackManifest | null> {
  if (typeof fetch === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const targetUrl = (url || (await getPackManifestUrl())).trim();
  if (!targetUrl) return null;

  try {
    const res = await fetch(targetUrl, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data === 'object' && data.packs && typeof data.packs === 'object') {
      return data as CloudPackManifest;
    }
    return null;
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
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
  };
}

export function normalizeRawPackItem(
  item: unknown,
  kind: 'dictionary' | 'frequency' = 'dictionary'
): RawPackEntryInput | null {
  if (!item || typeof item !== 'object') return null;
  const obj = item as Record<string, any>;

  // Handle jmdict-simplified word objects ({ kanji: [{text}], kana: [{text}], sense: [{gloss: [{lang:'eng', text}]}] })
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
      const py = buildMandarinPinyinSegments(word).reading;
      if (py) readings.push(py);
    }

    const meanings = Array.isArray(raw.meanings)
      ? raw.meanings.map((m) => String(m).trim()).filter(Boolean)
      : [];
    const pos = Array.isArray(raw.partsOfSpeech) && raw.partsOfSpeech.length > 0
      ? raw.partsOfSpeech
      : [];

    const formTerms = [word, ...readings];
    if (raw.traditionalForm) {
      formTerms.push(normalizeExactSpelling(raw.traditionalForm));
    }
    for (const a of raw.aliases || []) {
      const clean = normalizeExactSpelling(String(a));
      if (clean) formTerms.push(clean);
    }
    const forms = collectNormalizedForms(formTerms, languageId);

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
    const resolvedLevel = raw.level || mapFrequencyRankToLevel(languageId, resolvedRank);
    const isCommon =
      resolvedRank !== undefined
        ? resolvedRank <= 2500
        : priorityTags.length > 0 || true;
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
    });
  }
  return out;
}

export { isGzipBytes, decompressGzipBytesToText };

export interface ExtractedPackData {
  entries: RawPackEntryInput[];
  forms: Record<string, string[]>;
}

function normalizeFormsMap(rawForms: unknown, languageId?: string): Record<string, string[]> {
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
      // Plain dictionary map { word: definition | { meanings, readings } }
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

export function extractRawPackEntriesFromParsedJson(parsed: unknown): RawPackEntryInput[] {
  return extractRawPackDataFromParsedJson(parsed).entries;
}

export async function storePackFormsInBatches(
  languageId: string,
  formsMap: Record<string, string[]>,
  signal?: AbortSignal
): Promise<void> {
  const entries = Object.entries(formsMap);
  if (entries.length === 0) return;

  const rows = entries.map(([form, lemmas]) => ({
    languageCode: languageId,
    form,
    lemmas,
  }));

  const BATCH_SIZE = 3000;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    throwIfAborted(signal);
    await db.packForms.bulkPut(rows.slice(i, i + BATCH_SIZE));
  }
}

async function streamAndParseCloudBundle(
  bundleUrl: string,
  expectedTotalBytes?: number,
  signal?: AbortSignal,
  onProgress?: (p: PackInstallProgress) => void,
  packTitle = 'Cloud Language Pack',
  languageId?: string
): Promise<ExtractedPackData> {
  const res = await fetch(bundleUrl, { signal });
  if (!res.ok) {
    throw new PackLoadError({
      packTitle,
      filePath: bundleUrl,
      httpStatus: res.status,
      reason: res.status === 404 ? `File not found on server: ${bundleUrl}` : `HTTP ${res.status} ${res.statusText || 'download error'}`,
    });
  }

  const totalHeader = Number(res.headers.get('content-length') || 0) || expectedTotalBytes || 0;
  let bytes: Uint8Array;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;

    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const pct =
          totalHeader > 0
            ? Math.min(72, Math.max(15, Math.round((loaded / totalHeader) * 72)))
            : 35;
        onProgress?.({
          percent: pct,
          stage: 'Downloading language pack...',
          loadedBytes: loaded,
          totalBytes: totalHeader || undefined,
        });
      }
    }

    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const buf = await res.arrayBuffer();
    bytes = new Uint8Array(buf);
    onProgress?.({ percent: 72, stage: 'Downloaded pack bundle' });
  }

  throwIfAborted(signal);
  onProgress?.({ percent: 75, stage: 'Decompressing pack...' });

  const detected = await detectAndDecodePackContent(bytes, {
    packTitle,
    filePath: bundleUrl,
    httpStatus: res.status,
    declaredFormat: 'json',
  });

  throwIfAborted(signal);

  if (detected.format === 'jsonl') {
    const entries: RawPackEntryInput[] = [];
    const lines = detected.text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) continue;
      let item: unknown;
      try {
        item = JSON.parse(t);
      } catch (err: any) {
        throw new PackLoadError({
          packTitle,
          filePath: bundleUrl,
          httpStatus: res.status,
          detectedFormat: detected.detectedLabel,
          reason: `Invalid JSONL on line ${i + 1}: ${err?.message || 'parse error'}`,
        });
      }
      const norm = normalizeRawPackItem(item);
      if (norm) entries.push(norm);
    }
    return { entries, forms: {} };
  }

  if (detected.format !== 'json') {
    throw new PackLoadError({
      packTitle,
      filePath: bundleUrl,
      httpStatus: res.status,
      detectedFormat: detected.detectedLabel,
      reason: `Expected JSON or JSONL vocabulary data, got ${detected.detectedLabel}.`,
    });
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(detected.text);
  } catch (err: any) {
    throw new PackLoadError({
      packTitle,
      filePath: bundleUrl,
      httpStatus: res.status,
      detectedFormat: detected.detectedLabel,
      reason: err?.message || 'Invalid JSON syntax.',
    });
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new PackLoadError({
      packTitle,
      filePath: bundleUrl,
      httpStatus: res.status,
      detectedFormat: detected.detectedLabel,
      reason: `Expected JSON object or array in "${packTitle}" (detected ${detected.detectedLabel}).`,
    });
  }
  return extractRawPackDataFromParsedJson(parsed, undefined, languageId);
}

function getBundledStarterInput(languageId: string): RawPackEntryInput[] {
  if (languageId === 'ja') {
    return JAPANESE_DICTIONARY_SAMPLE.map((entry) => ({
      id: entry.id,
      word: entry.word,
      readings: entry.readings,
      meanings: entry.meanings,
      partsOfSpeech: entry.partsOfSpeech,
      level: entry.level,
      frequencyRank: entry.frequencyRank,
    }));
  }

  const starter: StarterLexiconEntry[] = STARTER_LEXICONS[languageId] || [];
  return starter.map((entry) => ({
    word: entry.word,
    readings: entry.readings,
    meanings: entry.meanings,
    partsOfSpeech: entry.partsOfSpeech,
    level: entry.level,
    frequencyRank: entry.frequencyRank,
    aliases: entry.aliases,
  }));
}

export async function installLanguagePack(
  languageId: string,
  options?: {
    signal?: AbortSignal;
    mode?: 'auto' | 'cloud-strict' | 'starter';
    manifestUrl?: string;
    onProgress?: (progress: PackInstallProgress) => void;
  }
): Promise<PackInstallResult> {
  const signal = options?.signal;
  const mode = options?.mode ?? 'auto';
  const onProgress = options?.onProgress;
  const pack = getLanguagePack(languageId);

  throwIfAborted(signal);
  onProgress?.({ percent: 5, stage: `Preparing ${pack.name} pack...` });

  let rawEntries: RawPackEntryInput[] = [];
  let rawForms: Record<string, string[]> = {};
  let resolvedSource: 'starter' | 'cloud' | 'bundled' = 'starter';
  let resolvedVersion = pack.packVersion || '1.0.0';
  let resolvedSizeBytes = pack.packSizeBytes || 0;
  let usedManifestUrl: string | undefined;

  const shouldTryCloud =
    mode !== 'starter' &&
    typeof fetch !== 'undefined' &&
    (typeof navigator === 'undefined' || navigator.onLine !== false);

  const manifestUrl = (options?.manifestUrl || (await getPackManifestUrl())).trim();

  if (shouldTryCloud) {
    try {
      onProgress?.({ percent: 10, stage: 'Fetching pack manifest...' });
      const manifest = await fetchCloudPackManifest(manifestUrl, signal);
      throwIfAborted(signal);

      if (!manifest && mode === 'cloud-strict') {
        throw new Error('Could not reach cloud pack manifest. Check connection or use offline starter.');
      }

      const manifestEntry = manifest?.packs?.[languageId];
      const resolvedUrl = resolveManifestPackUrl(manifestEntry, manifestUrl);
      if (resolvedUrl) {
        const bundleData = await streamAndParseCloudBundle(
          resolvedUrl,
          manifestEntry?.sizeBytes,
          signal,
          onProgress,
          `${pack.name} Core Dictionary`,
          languageId
        );
        rawEntries = bundleData.entries;
        rawForms = bundleData.forms;
        resolvedSource = 'cloud';
        resolvedVersion = manifestEntry?.version || resolvedVersion;
        resolvedSizeBytes = manifestEntry?.sizeBytes || resolvedSizeBytes;
        usedManifestUrl = manifestUrl;
      } else if (mode === 'cloud-strict') {
        throw new Error(`No cloud pack entry found for ${pack.name} in manifest.`);
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (mode === 'cloud-strict') {
        throw err;
      }
      // In 'auto' mode, cleanly fall back to bundled starter dataset
    }
  } else if (mode === 'cloud-strict') {
    throw new Error('You appear to be offline. Connect to download or install the offline starter pack.');
  }

  throwIfAborted(signal);

  if (rawEntries.length === 0) {
    onProgress?.({ percent: 45, stage: `Loading ${pack.name} offline pack...` });
    await new Promise((r) => setTimeout(r, 80));
    throwIfAborted(signal);
    rawEntries = getBundledStarterInput(languageId);
    resolvedSource = languageId === 'ja' ? 'bundled' : 'starter';
  }

  onProgress?.({ percent: 80, stage: `Indexing ${rawEntries.length.toLocaleString()} vocabulary entries...` });

  const importId = `pack-${languageId}-${resolvedSource}`;
  const normalizedRows = normalizeEntriesToJmdictItems(languageId, importId, rawEntries, 'dictionary');

  const now = Date.now();
  const importRecord: ImportRecord = {
    importId,
    languageCode: languageId,
    kind: 'dictionary',
    fileName: `${languageId}-${resolvedSource}-pack.json`,
    fileSize: resolvedSizeBytes || normalizedRows.length * 240,
    fingerprint: `${importId}-v${resolvedVersion}-${normalizedRows.length}`,
    date: now,
    entryCount: normalizedRows.length,
    version: resolvedVersion,
    description: `${pack.name} ${resolvedSource === 'cloud' ? 'Cloud' : 'Starter'} Vocabulary Pack`,
  };

  // Batch IndexedDB writes in chunks so large cloud packs don't freeze the UI thread
  const BATCH_SIZE = 2000;
  for (let i = 0; i < normalizedRows.length; i += BATCH_SIZE) {
    throwIfAborted(signal);
    const slice = normalizedRows.slice(i, i + BATCH_SIZE);
    await db.jmdictEntries.bulkPut(slice);
    const ratio = (i + slice.length) / Math.max(1, normalizedRows.length);
    onProgress?.({
      percent: Math.min(94, 80 + Math.round(ratio * 14)),
      stage: `Storing offline dictionary (${Math.min(i + slice.length, normalizedRows.length).toLocaleString()} / ${normalizedRows.length.toLocaleString()})...`,
    });
  }

  if (Object.keys(rawForms).length > 0) {
    onProgress?.({ percent: 96, stage: 'Indexing inflection forms...' });
    await db.packForms.where('languageCode').equals(languageId).delete();
    await storePackFormsInBatches(languageId, rawForms, signal);
  }

  // Record metadata without touching flashcards, decks, lookups, or documents
  await db.transaction(
    'rw',
    [db.imports, db.downloadedAssets, db.installedPacks],
    async () => {
      await db.imports.put(importRecord);

      for (const asset of pack.assetsManifest) {
        await db.downloadedAssets.put({
          packId: languageId,
          assetId: asset.id,
          name: asset.name,
          version: resolvedVersion,
          sizeBytes: asset.sizeBytes,
          installedAt: now,
        });
      }
    }
  );

  throwIfAborted(signal);
  await ensureDefaultDeck(languageId);
  if (languageId === 'zh') {
    invalidateMandarinLexiconCache();
  }

  const totalDbCount = await db.jmdictEntries.where('languageCode').equals(languageId).count();
  const installedRecord: InstalledLanguagePackRecord = {
    languageId,
    version: resolvedVersion,
    installedAt: now,
    updatedAt: now,
    source: resolvedSource,
    entryCount: totalDbCount || normalizedRows.length,
    sizeBytes: resolvedSizeBytes || normalizedRows.length * 240,
    subpacks: pack.assetsManifest.map((a) => a.id),
    manifestUrl: usedManifestUrl,
  };

  await db.installedPacks.put(installedRecord);
  await db.settings.put({ key: INSTALLED_PACKS_SEEDED_KEY, value: true });

  onProgress?.({ percent: 100, stage: 'Installed' });
  await logEvent('language_pack_installed', {
    languageId,
    source: resolvedSource,
    entryCount: installedRecord.entryCount,
    version: resolvedVersion,
  });

  return {
    record: installedRecord,
    source: resolvedSource,
    entryCount: installedRecord.entryCount,
  };
}

/**
 * Removes a downloaded language pack and its vocabulary/cache records cleanly.
 * Strictly preserves user flashcards, decks, lookups, documents, and word statuses.
 */
export async function removeLanguagePack(
  languageId: string,
  onProgress?: (percent: number) => void
): Promise<void> {
  await deleteJmdictInBatches(languageId, (pct) => {
    onProgress?.(pct);
  });

  await db.transaction('rw', [db.downloadedAssets, db.installedPacks], async () => {
    const assets = await db.downloadedAssets.where('packId').equals(languageId).toArray();
    for (const a of assets) {
      await db.downloadedAssets.delete([languageId, a.assetId]);
    }
    await db.installedPacks.delete(languageId);
  });

  await db.settings.put({ key: INSTALLED_PACKS_SEEDED_KEY, value: true });
  try {
    const bundleStatusRow = await db.settings.get('installedBundledPacksMap');
    if (bundleStatusRow?.value && typeof bundleStatusRow.value === 'object') {
      const nextMap: Record<string, any> = {};
      for (const [k, v] of Object.entries(bundleStatusRow.value)) {
        if ((v as any)?.languageId !== languageId) {
          nextMap[k] = v;
        }
      }
      await db.settings.put({ key: 'installedBundledPacksMap', value: nextMap });
    }
  } catch {
    // Ignore DB errors
  }

  if (languageId === 'zh') {
    invalidateMandarinLexiconCache();
  }
  if (languageId === 'ja' && typeof caches !== 'undefined') {
    try {
      await caches.delete('kuromoji-dict-v1');
    } catch {
      // Ignore cache API errors
    }
  }

  await logEvent('language_pack_removed', { languageId });
}

export async function clearLanguagePackCache(languageId: string): Promise<void> {
  const assets = await db.downloadedAssets.where('packId').equals(languageId).toArray();
  for (const a of assets) {
    await db.downloadedAssets.delete([languageId, a.assetId]);
  }
  if (languageId === 'ja' && typeof caches !== 'undefined') {
    try {
      await caches.delete('kuromoji-dict-v1');
    } catch {
      // Ignore
    }
  }
  await logEvent('language_pack_cache_cleared', { languageId });
}

export interface CustomLanguageImportResult {
  importedCount: number;
  hasDictionary?: boolean;
  matchedCount?: number;
  importId: string;
  fileSize: number;
}

export interface CustomLanguageImportOptions {
  importId?: string;
  sourceTag?: 'hosted' | 'manual' | 'bundled';
  hostedFileId?: string;
  manifestVersion?: string;
  sha256?: string;
  variant?: string;
  fileUrl?: string;
  description?: string;
  version?: string;
  signal?: AbortSignal;
  skipInstalledPackUpdate?: boolean;
  onProgress?: (percent: number, stage: string) => void;
}

/**
 * Import custom or hosted JSON, JSONL, CSV, TSV, GZ, or ZIP dictionary/frequency list
 * strictly for the specified active language pack.
 */
export async function importCustomLanguageJsonOrCsv(
  languageId: string,
  content: string | Uint8Array | ArrayBuffer,
  kind: 'dictionary' | 'frequency',
  fileName = 'custom-import',
  options?: CustomLanguageImportOptions
): Promise<CustomLanguageImportResult> {
  const signal = options?.signal;
  throwIfAborted(signal);
  options?.onProgress?.(5, `Decoding ${fileName}...`);

  const detected = await detectAndDecodePackContent(content, {
    packTitle: fileName,
    filePath: fileName,
  });
  throwIfAborted(signal);

  const resolvedSourceTag: 'hosted' | 'manual' | 'bundled' = options?.sourceTag || 'manual';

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
          const w = normalizeExactSpelling(String(obj.word ?? obj.expression ?? obj.text ?? obj.surface ?? obj.w ?? ''));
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
            const w = normalizeExactSpelling(String(it.word ?? it.expression ?? it.text ?? it.surface ?? it.w ?? ''));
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
    const BATCH_SIZE = 2000;
    for (let i = 0; i < uniqueRows.length; i += BATCH_SIZE) {
      throwIfAborted(signal);
      const slice = uniqueRows.slice(i, i + BATCH_SIZE);
      const ids = slice.map((item) => `${languageId}:${item.normalizedWord}`);
      const existingRows = await db.frequencyEntries.bulkGet(ids);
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
      await db.frequencyEntries.bulkPut(toPut);
      const ratio = (i + slice.length) / Math.max(1, uniqueRows.length);
      options?.onProgress?.(Math.min(95, 20 + Math.round(ratio * 75)), `Saving frequency ranks...`);
    }

    const langDictEntries = await db.jmdictEntries
      .where('languageCode')
      .equals(languageId)
      .filter((r) => !r.kinds?.includes('sentences'))
      .toArray();
    const hasDictionary = langDictEntries.length > 0;
    let matchedCount: number | undefined = undefined;
    if (hasDictionary) {
      const dictKeys = new Set<string>();
      for (const e of langDictEntries) {
        if (e.primaryWord) {
          const k = normalizeLookupKey(e.primaryWord, languageId);
          if (k) dictKeys.add(k);
        }
        for (const f of e.forms || []) {
          const k = normalizeLookupKey(f, languageId);
          if (k) dictKeys.add(k);
        }
      }
      let matches = 0;
      for (const row of uniqueRows) {
        if (dictKeys.has(row.normalizedWord)) matches++;
      }
      matchedCount = matches;
    }

    const imp: ImportRecord = {
      importId,
      languageCode: languageId,
      kind: 'frequency',
      fileName,
      fileSize: detected.sizeBytes,
      fingerprint: options?.sha256 || `${importId}-${uniqueRows.length}`,
      date: now,
      entryCount: uniqueRows.length,
      version: options?.version || options?.manifestVersion || 'custom',
      description: options?.description || `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} frequency import (${fileName})`,
      sourceTag: resolvedSourceTag,
      hostedFileId: options?.hostedFileId,
      manifestVersion: options?.manifestVersion,
      sha256: options?.sha256,
      variant: options?.variant,
      fileUrl: options?.fileUrl,
    };
    await db.imports.put(imp);
    await ensureDefaultDeck(languageId);
    options?.onProgress?.(100, 'Frequency list imported');
    await logEvent('custom_pack_imported', { languageId, kind, importedCount: uniqueRows.length, sourceTag: resolvedSourceTag });
    return {
      importedCount: uniqueRows.length,
      hasDictionary,
      matchedCount,
      importId,
      fileSize: detected.sizeBytes,
    };
  }

  // kind === 'dictionary'
  const parsedEntries: RawPackEntryInput[] = [];
  let parsedForms: Record<string, string[]> = {};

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
  } else {
    throw new Error(
      `Unsupported dictionary format in "${fileName}" (detected ${detected.detectedLabel}).`
    );
  }

  if (parsedEntries.length === 0) {
    throw new Error(
      `No valid vocabulary entries were found in "${fileName}" (detected ${detected.detectedLabel}).`
    );
  }

  throwIfAborted(signal);
  options?.onProgress?.(25, `Indexing ${parsedEntries.length.toLocaleString()} entries...`);

  const now = Date.now();
  const importId =
    options?.importId ||
    (resolvedSourceTag === 'hosted'
      ? `hosted-${languageId}-${options?.hostedFileId || kind}-${now}`
      : `custom-${languageId}-${kind}-${now}`);
  const normalized = normalizeEntriesToJmdictItems(languageId, importId, parsedEntries, kind);

  const imp: ImportRecord = {
    importId,
    languageCode: languageId,
    kind,
    fileName,
    fileSize: detected.sizeBytes,
    fingerprint: options?.sha256 || `${importId}-${normalized.length}`,
    date: now,
    entryCount: normalized.length,
    version: options?.version || options?.manifestVersion || 'custom',
    description: options?.description || `${resolvedSourceTag === 'hosted' ? 'Hosted' : 'Custom'} ${kind} import (${fileName})`,
    sourceTag: resolvedSourceTag,
    hostedFileId: options?.hostedFileId,
    manifestVersion: options?.manifestVersion,
    sha256: options?.sha256,
    variant: options?.variant,
    fileUrl: options?.fileUrl,
  };

  const BATCH_SIZE = 2000;
  for (let i = 0; i < normalized.length; i += BATCH_SIZE) {
    throwIfAborted(signal);
    await db.jmdictEntries.bulkPut(normalized.slice(i, i + BATCH_SIZE));
    const ratio = (i + BATCH_SIZE) / Math.max(1, normalized.length);
    options?.onProgress?.(
      Math.min(92, 30 + Math.round(Math.min(1, ratio) * 62)),
      `Saving dictionary (${Math.min(i + BATCH_SIZE, normalized.length).toLocaleString()} / ${normalized.length.toLocaleString()})...`
    );
  }
  if (Object.keys(parsedForms).length > 0) {
    throwIfAborted(signal);
    await storePackFormsInBatches(languageId, parsedForms, signal);
  }
  if (languageId === 'zh') {
    invalidateMandarinLexiconCache();
  }

  const totalCount = await db.jmdictEntries.where('languageCode').equals(languageId).count();

  await db.transaction('rw', [db.imports, db.installedPacks], async () => {
    await db.imports.put(imp);

    if (!options?.skipInstalledPackUpdate) {
      const existingPack = await db.installedPacks.get(languageId);
      const packMeta = getLanguagePack(languageId);
      await db.installedPacks.put({
        languageId,
        version: options?.manifestVersion || existingPack?.version || packMeta.packVersion || '1.0.0',
        installedAt: existingPack?.installedAt || now,
        updatedAt: now,
        source:
          resolvedSourceTag === 'hosted'
            ? 'cloud'
            : existingPack?.source || 'custom',
        entryCount: totalCount,
        sizeBytes: (existingPack?.sizeBytes || 0) + detected.sizeBytes,
        subpacks: Array.from(new Set([...(existingPack?.subpacks || []), importId])),
      });
    }
  });

  await ensureDefaultDeck(languageId);
  options?.onProgress?.(100, 'Dictionary imported');
  await logEvent('custom_pack_imported', { languageId, kind, importedCount: normalized.length, sourceTag: resolvedSourceTag });
  return { importedCount: normalized.length, importId, fileSize: detected.sizeBytes };
}

/**
 * Developer utility: imports a local .json, .jsonl, .json.gz, .zip, .csv, .tsv, or .txt pack file.
 */
export async function importCustomLanguageFile(
  languageId: string,
  file: File,
  kind: 'dictionary' | 'frequency'
): Promise<CustomLanguageImportResult> {
  const buf = await file.arrayBuffer();
  return importCustomLanguageJsonOrCsv(languageId, new Uint8Array(buf), kind, file.name, {
    sourceTag: 'manual',
  });
}

/**
 * Developer utility: adds or removes an individual sub-pack component for a language.
 */
export async function toggleLanguageSubpack(
  languageId: string,
  assetId: string,
  action: 'add' | 'remove'
): Promise<void> {
  const pack = getLanguagePack(languageId);
  const asset = pack.assetsManifest.find((a) => a.id === assetId);
  if (!asset) return;

  const now = Date.now();
  if (action === 'add') {
    await db.downloadedAssets.put({
      packId: languageId,
      assetId: asset.id,
      name: asset.name,
      version: asset.version || pack.packVersion || '1.0.0',
      sizeBytes: asset.sizeBytes,
      installedAt: now,
    });
    const existing = await db.installedPacks.get(languageId);
    const subpacks = Array.from(new Set([...(existing?.subpacks || []), assetId]));
    await db.installedPacks.put({
      languageId,
      version: existing?.version || pack.packVersion || '1.0.0',
      installedAt: existing?.installedAt || now,
      updatedAt: now,
      source: existing?.source || (languageId === 'ja' ? 'bundled' : 'starter'),
      entryCount: existing?.entryCount || 0,
      sizeBytes: (existing?.sizeBytes || 0) + asset.sizeBytes,
      subpacks,
      manifestUrl: existing?.manifestUrl,
    });
    await ensureDefaultDeck(languageId);
  } else {
    await db.downloadedAssets.delete([languageId, assetId]);
    const existing = await db.installedPacks.get(languageId);
    if (existing) {
      const nextSubpacks = (existing.subpacks || []).filter((id) => id !== assetId);
      await db.installedPacks.put({
        ...existing,
        updatedAt: now,
        subpacks: nextSubpacks,
      });
    }
  }
}
