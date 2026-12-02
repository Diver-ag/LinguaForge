import {
  db,
  deleteJmdictInBatches,
  type FrequencyEntryItem,
  type ImportRecord,
  type InstalledLanguagePackRecord,
} from '../db/db';
import { ensureDefaultDeck } from '../db/cards';
import { getAllLanguagePacks, getLanguagePack } from '../packs/registry';
import { STARTER_LEXICONS, type StarterLexiconEntry } from '../packs/starterData';
import { JAPANESE_DICTIONARY_SAMPLE } from '../packs/japanese/dictionaryData';
import { invalidateMandarinLexiconCache } from '../packs/multilingualPack';
import { logEvent } from './eventLogger';
import { normalizeExactSpelling, normalizeLookupKey } from './textNormalize';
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
import {
  FAST_IMPORT_BATCH_SIZE,
  MAIN_THREAD_IMPORT_BATCH_SIZE,
  executeFastNonJapaneseImport,
  extractRawPackDataFromParsedJson,
  normalizeEntriesToJmdictItems,
  normalizeRawPackItem,
  storePackFormsBatchedTx,
  type ExtractedPackData,
  type FastPackImportRequest,
  type FastPackImportResult,
  type ImportProgressMeta,
  type RawPackEntryInput,
} from './packImportEngine';
import type { WorkerImportOutMessage } from './packImport.worker';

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
    const jaImports = await db.imports.where('languageCode').equals('ja').toArray().catch(() => []);
    const jaCount = await db.jmdictEntries
      .where('languageCode')
      .equals('ja')
      .filter((r) => !r.kinds?.includes('sentences'))
      .count()
      .catch(() => 0);
    if (jaCount > 0 || jaImports.some((imp) => imp.kind === 'dictionary' && imp.entryCount > 0)) {
      await db.installedPacks.put({
        languageId: 'ja',
        version: '1.0.4',
        installedAt: now,
        updatedAt: now,
        source: 'cloud',
        entryCount: jaCount,
        sizeBytes: jaImports.reduce((sum, i) => sum + (i.fileSize || 0), 0),
        subpacks: jaImports.map((i) => i.importId),
      });
    }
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

export type { RawPackEntryInput, ExtractedPackData };
export {
  FAST_IMPORT_BATCH_SIZE,
  isGzipBytes,
  decompressGzipBytesToText,
  normalizeRawPackItem,
  normalizeEntriesToJmdictItems,
  extractRawPackDataFromParsedJson,
};

export function extractRawPackEntriesFromParsedJson(parsed: unknown): RawPackEntryInput[] {
  return extractRawPackDataFromParsedJson(parsed).entries;
}

export async function storePackFormsInBatches(
  languageId: string,
  formsMap: Record<string, string[]>,
  signal?: AbortSignal,
  importId?: string
): Promise<void> {
  await storePackFormsBatchedTx(db, languageId, formsMap, { importId, signal });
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

  // Batch IndexedDB writes in 5,000-row transactions
  for (let i = 0; i < normalizedRows.length; i += FAST_IMPORT_BATCH_SIZE) {
    throwIfAborted(signal);
    const slice = normalizedRows.slice(i, i + FAST_IMPORT_BATCH_SIZE);
    await db.transaction('rw', [db.jmdictEntries], async () => {
      await db.jmdictEntries.bulkPut(slice);
    });
    const ratio = (i + slice.length) / Math.max(1, normalizedRows.length);
    onProgress?.({
      percent: Math.min(94, 80 + Math.round(ratio * 14)),
      stage: `Storing offline dictionary (${Math.min(i + slice.length, normalizedRows.length).toLocaleString()} / ${normalizedRows.length.toLocaleString()})...`,
    });
  }

  if (Object.keys(rawForms).length > 0) {
    onProgress?.({ percent: 96, stage: 'Indexing inflection forms...' });
    await db.packForms.where('languageCode').equals(languageId).delete();
    await storePackFormsBatchedTx(db, languageId, rawForms, { importId, signal });
  }

  // Record metadata without touching flashcards, decks, lookups, or documents
  await db.transaction(
    'rw',
    [db.imports, db.installedPacks],
    async () => {
      await db.imports.put(importRecord);
    }
  );

  throwIfAborted(signal);
  await ensureDefaultDeck(languageId);
  if (languageId === 'zh') {
    invalidateMandarinLexiconCache();
  }

  const totalDbCount = await db.jmdictEntries
    .where('languageCode')
    .equals(languageId)
    .filter((r) => !r.kinds?.includes('sentences'))
    .count();
  const installedRecord: InstalledLanguagePackRecord = {
    languageId,
    version: resolvedVersion,
    installedAt: now,
    updatedAt: now,
    source: resolvedSource,
    entryCount: totalDbCount || normalizedRows.length,
    sizeBytes: resolvedSizeBytes || normalizedRows.length * 240,
    subpacks: [importId],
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

export const WORKER_STARTUP_TIMEOUT_MS = 10_000;
export const IMPORT_NO_PROGRESS_TIMEOUT_MS = 60_000;
export const WORKER_UNAVAILABLE_NOTE = 'Worker unavailable, using the main thread';

export type { ImportProgressMeta };

export interface ImportWorkerStatus {
  unavailable: boolean;
  reason?: string;
  lastExecutionThread?: 'worker' | 'main-thread';
  updatedAt?: number;
}

let currentImportWorkerStatus: ImportWorkerStatus = {
  unavailable: false,
};
const importWorkerStatusListeners = new Set<(status: ImportWorkerStatus) => void>();

function updateImportWorkerStatus(patch: Partial<ImportWorkerStatus>): void {
  currentImportWorkerStatus = {
    ...currentImportWorkerStatus,
    ...patch,
    updatedAt: Date.now(),
  };
  for (const listener of importWorkerStatusListeners) {
    try {
      listener(currentImportWorkerStatus);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getImportWorkerStatus(): ImportWorkerStatus {
  return currentImportWorkerStatus;
}

export function subscribeImportWorkerStatus(
  listener: (status: ImportWorkerStatus) => void
): () => void {
  importWorkerStatusListeners.add(listener);
  try {
    listener(currentImportWorkerStatus);
  } catch {
    // Ignore listener errors
  }
  return () => {
    importWorkerStatusListeners.delete(listener);
  };
}

export function resetImportWorkerStatusForTest(): void {
  currentImportWorkerStatus = { unavailable: false };
  for (const listener of importWorkerStatusListeners) {
    try {
      listener(currentImportWorkerStatus);
    } catch {
      // Ignore
    }
  }
}

export class ImportPhaseTimeoutError extends Error {
  readonly phase: 'importing' | 'saving';
  constructor(phase: 'importing' | 'saving', message?: string) {
    super(message || `Import timed out with no progress while ${phase}`);
    this.name = 'ImportPhaseTimeoutError';
    this.phase = phase;
  }
}

export interface CustomLanguageImportResult {
  importedCount: number;
  hasDictionary?: boolean;
  matchedCount?: number;
  importId: string;
  fileSize: number;
  durationMs?: number;
  executionThread?: 'worker' | 'main-thread';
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
  workerStartupTimeoutMs?: number;
  importNoProgressTimeoutMs?: number;
  forceMainThread?: boolean;
  onProgress?: (percent: number, stage: string, meta?: ImportProgressMeta) => void;
}

async function runMainThreadBatchedImport(
  request: FastPackImportRequest,
  signal?: AbortSignal,
  onProgress?: (percent: number, stage: string, meta?: ImportProgressMeta) => void,
  noProgressTimeoutMs: number = IMPORT_NO_PROGRESS_TIMEOUT_MS
): Promise<FastPackImportResult> {
  throwIfAborted(signal);
  const internalAbort = new AbortController();
  let lastPhase: 'importing' | 'saving' = 'importing';
  let timedOut = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let rejectTimeout: ((err: Error) => void) | null = null;

  const onExternalAbort = () => internalAbort.abort();
  if (signal) {
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const resetTimer = () => {
    if (timerId !== null) clearTimeout(timerId);
    timerId = setTimeout(() => {
      timedOut = true;
      internalAbort.abort();
      rejectTimeout?.(new ImportPhaseTimeoutError(lastPhase));
    }, noProgressTimeoutMs);
  };

  const timeoutPromise = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });

  resetTimer();

  try {
    const res = await Promise.race([
      executeFastNonJapaneseImport(db, request, {
        signal: internalAbort.signal,
        batchSize: MAIN_THREAD_IMPORT_BATCH_SIZE,
        yieldBetweenBatches: true,
        executionThread: 'main-thread',
        onProgress: (percent, stage, meta) => {
          if (meta?.phase) lastPhase = meta.phase;
          resetTimer();
          onProgress?.(percent, stage, meta);
        },
      }),
      timeoutPromise,
    ]);
    updateImportWorkerStatus({ lastExecutionThread: res.executionThread || 'main-thread' });
    return {
      ...res,
      executionThread: res.executionThread || 'main-thread',
    };
  } catch (err) {
    if (timedOut) {
      throw new ImportPhaseTimeoutError(lastPhase);
    }
    throw err;
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function runImportInWorkerOrFallback(
  request: FastPackImportRequest,
  signal?: AbortSignal,
  onProgress?: (percent: number, stage: string, meta?: ImportProgressMeta) => void,
  options?: {
    workerStartupTimeoutMs?: number;
    importNoProgressTimeoutMs?: number;
    forceMainThread?: boolean;
  }
): Promise<FastPackImportResult> {
  const startupTimeoutMs = Math.max(
    1,
    options?.workerStartupTimeoutMs ?? WORKER_STARTUP_TIMEOUT_MS
  );
  const noProgressTimeoutMs = Math.max(
    1,
    options?.importNoProgressTimeoutMs ?? IMPORT_NO_PROGRESS_TIMEOUT_MS
  );

  if (options?.forceMainThread) {
    return runMainThreadBatchedImport(request, signal, onProgress, noProgressTimeoutMs);
  }

  if (typeof Worker === 'undefined') {
    updateImportWorkerStatus({
      unavailable: true,
      reason: WORKER_UNAVAILABLE_NOTE,
    });
    return runMainThreadBatchedImport(request, signal, onProgress, noProgressTimeoutMs);
  }

  if (currentImportWorkerStatus.unavailable) {
    return runMainThreadBatchedImport(request, signal, onProgress, noProgressTimeoutMs);
  }

  let worker: Worker;
  try {
    worker = new Worker(new URL('./packImport.worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    updateImportWorkerStatus({
      unavailable: true,
      reason: WORKER_UNAVAILABLE_NOTE,
    });
    return runMainThreadBatchedImport(request, signal, onProgress, noProgressTimeoutMs);
  }

  return new Promise<FastPackImportResult>((resolve, reject) => {
    let settled = false;
    let hasFirstMessage = false;
    let lastPhase: 'importing' | 'saving' = 'importing';
    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    let noProgressTimer: ReturnType<typeof setTimeout> | null = null;

    const clearTimers = () => {
      if (startupTimer !== null) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (noProgressTimer !== null) {
        clearTimeout(noProgressTimer);
        noProgressTimer = null;
      }
    };

    const cleanup = () => {
      clearTimers();
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    const fallbackToMainThread = () => {
      updateImportWorkerStatus({
        unavailable: true,
        reason: WORKER_UNAVAILABLE_NOTE,
      });
      runMainThreadBatchedImport(request, signal, onProgress, noProgressTimeoutMs)
        .then(resolve)
        .catch(reject);
    };

    const resetNoProgressTimer = () => {
      if (noProgressTimer !== null) clearTimeout(noProgressTimer);
      noProgressTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          worker.postMessage({ type: 'abort' });
        } catch {
          // Ignore
        }
        cleanup();
        reject(new ImportPhaseTimeoutError(lastPhase));
      }, noProgressTimeoutMs);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        worker.postMessage({ type: 'abort' });
      } catch {
        // Ignore postMessage error during abort
      }
      cleanup();
      reject(new DOMException('Download cancelled', 'AbortError'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    // Worker health watchdog: must emit first message (ready/progress) within 10s
    startupTimer = setTimeout(() => {
      if (settled || hasFirstMessage) return;
      settled = true;
      cleanup();
      fallbackToMainThread();
    }, startupTimeoutMs);

    worker.onmessage = (event: MessageEvent<WorkerImportOutMessage>) => {
      const msg = event.data;
      if (!msg || settled) return;

      if (!hasFirstMessage) {
        hasFirstMessage = true;
        if (startupTimer !== null) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      }
      resetNoProgressTimer();

      if (msg.type === 'ready') {
        return;
      }
      if (msg.type === 'progress') {
        if (msg.meta?.phase) {
          lastPhase = msg.meta.phase;
        }
        onProgress?.(msg.percent, msg.stage, msg.meta);
      } else if (msg.type === 'done') {
        settled = true;
        cleanup();
        const thread = msg.result.executionThread || 'worker';
        updateImportWorkerStatus({
          unavailable: false,
          reason: undefined,
          lastExecutionThread: thread,
        });
        resolve({
          ...msg.result,
          executionThread: thread,
        });
      } else if (msg.type === 'error') {
        settled = true;
        cleanup();
        if (msg.isAbort) {
          reject(new DOMException(msg.message || 'Download cancelled', 'AbortError'));
        } else {
          reject(new Error(msg.message || 'Import worker failed'));
        }
      }
    };

    worker.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!hasFirstMessage) {
        fallbackToMainThread();
      } else {
        reject(new Error('Background import worker encountered an error.'));
      }
    };

    try {
      worker.postMessage({ type: 'start', request });
    } catch {
      if (settled) return;
      settled = true;
      cleanup();
      fallbackToMainThread();
    }
  });
}

/**
 * Import custom or hosted JSON, JSONL, CSV, TSV, GZ, or ZIP dictionary, frequency, or forms list
 * strictly for the specified active language pack.
 */
export async function importCustomLanguageJsonOrCsv(
  languageId: string,
  content: string | Uint8Array | ArrayBuffer,
  kind: 'dictionary' | 'frequency' | 'forms',
  fileName = 'custom-import',
  options?: CustomLanguageImportOptions
): Promise<CustomLanguageImportResult> {
  const signal = options?.signal;
  throwIfAborted(signal);
  const resolvedSourceTag: 'hosted' | 'manual' | 'bundled' = options?.sourceTag || 'manual';

  if (languageId !== 'ja' || kind === 'forms') {
    const packMeta = getLanguagePack(languageId);
    const request: FastPackImportRequest = {
      languageId,
      content,
      kind,
      fileName,
      options: {
        importId: options?.importId,
        sourceTag: resolvedSourceTag,
        hostedFileId: options?.hostedFileId,
        manifestVersion: options?.manifestVersion,
        sha256: options?.sha256,
        variant: options?.variant,
        fileUrl: options?.fileUrl,
        description: options?.description,
        version: options?.version,
        skipInstalledPackUpdate: options?.skipInstalledPackUpdate,
        defaultPackVersion: packMeta.packVersion || '1.0.0',
      },
    };

    const result = await runImportInWorkerOrFallback(request, signal, options?.onProgress, {
      workerStartupTimeoutMs: options?.workerStartupTimeoutMs,
      importNoProgressTimeoutMs: options?.importNoProgressTimeoutMs,
      forceMainThread: options?.forceMainThread,
    });
    await ensureDefaultDeck(languageId);
    if (languageId === 'zh') {
      invalidateMandarinLexiconCache();
    }
    await logEvent('custom_pack_imported', {
      languageId,
      kind,
      importedCount: result.importedCount,
      durationMs: result.durationMs,
      sourceTag: resolvedSourceTag,
      executionThread: result.executionThread,
    });
    return result;
  }

  options?.onProgress?.(5, `Decoding ${fileName}...`);

  const detected = await detectAndDecodePackContent(content, {
    packTitle: fileName,
    filePath: fileName,
  });
  throwIfAborted(signal);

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

  // kind === 'dictionary' (Japanese path)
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
  kind: 'dictionary' | 'frequency' | 'forms'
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
  const asset = pack.assetsManifest.find((a) => a.id === assetId) || {
    id: assetId,
    name: assetId,
    version: pack.packVersion || '1.0.0',
    sizeBytes: 0,
  };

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
