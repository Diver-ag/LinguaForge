import {
  db,
  deleteImportInBatches,
  type ImportRecord,
  type InstalledLanguagePackRecord,
} from '../db/db';
import { ensureDefaultDeck } from '../db/cards';
import { getLanguagePack } from '../packs/registry';
import {
  DEFAULT_HOSTED_MANIFEST_URL,
  getDeveloperSettings,
} from './studySettings';
import {
  decompressGzipBytesToText,
  isGzipBytes,
} from './packFormatDetector';
import {
  importCustomLanguageJsonOrCsv,
  isAbortError,
} from './packManager';
import { logEvent } from './eventLogger';

export { DEFAULT_HOSTED_MANIFEST_URL };

export const FRIENDLY_SERVER_ERROR =
  "Couldn't reach the download server. Check your connection and retry.";

export const HOSTED_MANIFEST_CACHE_KEY = 'hostedCatalogManifestCache';
export const HOSTED_CREDITS_CACHE_KEY = 'hostedCreditsCache';
const LOCAL_STORAGE_MANIFEST_KEY = 'linguaforge:hostedCatalogManifestCache';

export type HostedFileKind = 'dictionary' | 'frequency' | 'credits';

export interface HostedCatalogFile {
  id: string;
  kind: HostedFileKind;
  variant?: string;
  label?: string;
  url: string;
  sizeBytes: number;
  sha256: string;
  installByDefault: boolean;
  replaces?: string;
}

export interface HostedCatalogLanguage {
  code: string;
  name: string;
  nativeName: string;
  badge: string;
  levelSystem: string;
  license: string;
  sources: string;
  defaultDownloadBytes: number;
  files: HostedCatalogFile[];
}

export interface HostedCatalogManifest {
  schema: string | number;
  version: string;
  languages: HostedCatalogLanguage[];
}

export interface CachedHostedManifestEntry {
  manifest: HostedCatalogManifest;
  manifestUrl: string;
  fetchedAt: number;
}

export interface HostedCreditRecord {
  languageCode: string;
  fileId: string;
  url: string;
  sha256: string;
  text: string;
  updatedAt: number;
}

export interface HostedFileDownloadProgress {
  languageCode: string;
  fileId: string;
  fileLabel: string;
  fileKind: HostedFileKind;
  fileIndex: number;
  totalFiles: number;
  filePercent: number;
  overallPercent: number;
  loadedBytes: number;
  totalBytes: number;
  stage: string;
}

export interface HostedFileFailure {
  languageCode: string;
  file: HostedCatalogFile;
  error: string;
  kind: 'network' | 'verification' | 'import';
}

export interface HostedLanguageInstallResult {
  languageCode: string;
  installedFiles: HostedCatalogFile[];
  skippedFiles: HostedCatalogFile[];
  failedFiles: HostedFileFailure[];
  replacedImportIds: string[];
  totalBytesInstalled: number;
}

export interface HostedBatchProgress {
  languageIndex: number;
  totalLanguages: number;
  currentLanguageCode: string;
  currentLanguageName: string;
  overallPercent: number;
  fileProgress?: HostedFileDownloadProgress;
  stage: string;
}

export interface HostedBatchInstallResult {
  completedLanguages: string[];
  partialLanguages: string[];
  failedLanguages: Array<{
    languageCode: string;
    languageName: string;
    failures: HostedFileFailure[];
  }>;
  resultsByLanguage: Record<string, HostedLanguageInstallResult>;
}

export interface HostedLanguageDeviceStatus {
  languageCode: string;
  isInstalled: boolean;
  hasDictionary: boolean;
  hasFullDictionary: boolean;
  fullVariantFile?: HostedCatalogFile;
  fullExtraBytes: number;
  hostedImports: ImportRecord[];
  manualImports: ImportRecord[];
  onDeviceBytes: number;
  hostedOnDeviceBytes: number;
  manualOnDeviceBytes: number;
  updateAvailable: boolean;
  filesToUpdate: HostedCatalogFile[];
  installedFileById: Record<string, ImportRecord>;
}

export interface HostedFileCheckResult {
  languageCode: string;
  languageName: string;
  fileId: string;
  kind: HostedFileKind;
  variant?: string;
  label: string;
  url: string;
  expectedBytes: number;
  actualBytes?: number;
  expectedSha256: string;
  actualSha256?: string;
  httpStatus?: number;
  ok: boolean;
  error?: string;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Download cancelled', 'AbortError');
  }
}

export function resolveHostedFileUrl(fileUrl: string, manifestUrl: string): string {
  const clean = (fileUrl || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean) || clean.startsWith('data:') || clean.startsWith('blob:')) {
    return clean;
  }
  try {
    return new URL(clean, manifestUrl).toString();
  } catch {
    const base = manifestUrl.replace(/\/[^/]*$/, '/');
    return `${base}${clean.replace(/^\.\//, '')}`;
  }
}

export function extractFileNameFromUrl(url: string, fallback = 'hosted-pack.csv'): string {
  try {
    const u = new URL(url, 'https://example.com');
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last || fallback;
  } catch {
    const clean = url.split('?')[0].split('#')[0];
    return clean.split('/').filter(Boolean).pop() || fallback;
  }
}

export function parseHostedCatalogManifest(raw: unknown): HostedCatalogManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.languages)) return null;

  const languages: HostedCatalogLanguage[] = [];
  for (const rawLang of obj.languages) {
    if (!rawLang || typeof rawLang !== 'object') continue;
    const l = rawLang as Record<string, unknown>;
    const code = String(l.code || '').trim().toLowerCase();
    if (!code) continue;

    const filesRaw = Array.isArray(l.files) ? l.files : [];
    const files: HostedCatalogFile[] = [];
    for (const rawFile of filesRaw) {
      if (!rawFile || typeof rawFile !== 'object') continue;
      const f = rawFile as Record<string, unknown>;
      const id = String(f.id || '').trim();
      const url = String(f.url || '').trim();
      const rawKind = String(f.kind || '').trim().toLowerCase();
      const kind: HostedFileKind =
        rawKind === 'frequency'
          ? 'frequency'
          : rawKind === 'credits'
          ? 'credits'
          : 'dictionary';
      if (!id || !url) continue;

      files.push({
        id,
        kind,
        variant: typeof f.variant === 'string' && f.variant.trim() ? f.variant.trim() : undefined,
        label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : undefined,
        url,
        sizeBytes: Number.isFinite(Number(f.sizeBytes)) ? Math.max(0, Number(f.sizeBytes)) : 0,
        sha256: String(f.sha256 || '').trim().toLowerCase(),
        installByDefault: Boolean(f.installByDefault),
        replaces: typeof f.replaces === 'string' && f.replaces.trim() ? f.replaces.trim() : undefined,
      });
    }

    const defaultDownloadBytes = Number.isFinite(Number(l.defaultDownloadBytes))
      ? Math.max(0, Number(l.defaultDownloadBytes))
      : files
          .filter((f) => f.installByDefault)
          .reduce((sum, f) => sum + f.sizeBytes, 0);

    languages.push({
      code,
      name: String(l.name || code.toUpperCase()).trim(),
      nativeName: String(l.nativeName || l.name || code.toUpperCase()).trim(),
      badge: String(l.badge || '').trim(),
      levelSystem: String(l.levelSystem || 'CEFR').trim(),
      license: String(l.license || '').trim(),
      sources: String(l.sources || '').trim(),
      defaultDownloadBytes,
      files,
    });
  }

  return {
    schema:
      typeof obj.schema === 'string' || typeof obj.schema === 'number'
        ? obj.schema
        : 1,
    version: String(obj.version || '1.0.0').trim(),
    languages,
  };
}

export async function getHostedManifestUrl(): Promise<string> {
  const dev = await getDeveloperSettings();
  return (dev.hostedManifestUrl || DEFAULT_HOSTED_MANIFEST_URL).trim() || DEFAULT_HOSTED_MANIFEST_URL;
}

export async function getCachedHostedManifest(): Promise<CachedHostedManifestEntry | null> {
  try {
    const row = await db.settings.get(HOSTED_MANIFEST_CACHE_KEY);
    if (row?.value && typeof row.value === 'object') {
      const parsed = parseHostedCatalogManifest((row.value as any).manifest);
      if (parsed) {
        return {
          manifest: parsed,
          manifestUrl: String((row.value as any).manifestUrl || DEFAULT_HOSTED_MANIFEST_URL),
          fetchedAt: Number((row.value as any).fetchedAt || Date.now()),
        };
      }
    }
  } catch {
    // Fallback to localStorage
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_MANIFEST_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        const parsed = parseHostedCatalogManifest(obj?.manifest);
        if (parsed) {
          return {
            manifest: parsed,
            manifestUrl: String(obj.manifestUrl || DEFAULT_HOSTED_MANIFEST_URL),
            fetchedAt: Number(obj.fetchedAt || Date.now()),
          };
        }
      }
    } catch {
      // Ignore parse errors
    }
  }

  return null;
}

async function saveCachedHostedManifest(entry: CachedHostedManifestEntry): Promise<void> {
  try {
    await db.settings.put({ key: HOSTED_MANIFEST_CACHE_KEY, value: entry });
  } catch {
    // Ignore DB errors
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_STORAGE_MANIFEST_KEY, JSON.stringify(entry));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export const MANIFEST_FETCH_TIMEOUT_MS = 10_000;

export async function fetchHostedCatalogManifest(options?: {
  manifestUrl?: string;
  signal?: AbortSignal;
}): Promise<{
  manifest: HostedCatalogManifest | null;
  manifestUrl: string;
  fromCache: boolean;
  error?: string;
}> {
  const targetUrl = (options?.manifestUrl || (await getHostedManifestUrl())).trim();
  const cached = await getCachedHostedManifest();

  if (typeof fetch === 'undefined') {
    return {
      manifest: cached?.manifest || null,
      manifestUrl: cached?.manifestUrl || targetUrl,
      fromCache: Boolean(cached),
      error: cached ? undefined : FRIENDLY_SERVER_ERROR,
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      manifest: cached?.manifest || null,
      manifestUrl: cached?.manifestUrl || targetUrl,
      fromCache: Boolean(cached),
      error: cached ? undefined : FRIENDLY_SERVER_ERROR,
    };
  }

  const timeoutController = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, MANIFEST_FETCH_TIMEOUT_MS);

  const onExternalAbort = () => timeoutController.abort();
  if (options?.signal) {
    if (options.signal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Request aborted', 'AbortError');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(targetUrl, {
      signal: timeoutController.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return {
        manifest: cached?.manifest || null,
        manifestUrl: targetUrl,
        fromCache: Boolean(cached),
        error: FRIENDLY_SERVER_ERROR,
      };
    }
    const json = await res.json();
    const parsed = parseHostedCatalogManifest(json);
    if (!parsed) {
      return {
        manifest: cached?.manifest || null,
        manifestUrl: targetUrl,
        fromCache: Boolean(cached),
        error: 'The catalog manifest has an unexpected format.',
      };
    }

    const entry: CachedHostedManifestEntry = {
      manifest: parsed,
      manifestUrl: targetUrl,
      fetchedAt: Date.now(),
    };
    await saveCachedHostedManifest(entry);
    return {
      manifest: parsed,
      manifestUrl: targetUrl,
      fromCache: false,
    };
  } catch (err) {
    if (isAbortError(err) && !timedOut) throw err;
    return {
      manifest: cached?.manifest || null,
      manifestUrl: targetUrl,
      fromCache: Boolean(cached),
      error: FRIENDLY_SERVER_ERROR,
    };
  } finally {
    clearTimeout(timeoutId);
    if (options?.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toLowerCase();
  }

  // Node.js fallback for older runtimes without WebCrypto subtle
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(bytes).digest('hex').toLowerCase();
}

export class HostedFileError extends Error {
  readonly kind: 'network' | 'verification' | 'import';
  constructor(message: string, kind: 'network' | 'verification' | 'import') {
    super(message);
    this.name = 'HostedFileError';
    this.kind = kind;
  }
}

async function fetchAndVerifyOnce(
  file: HostedCatalogFile,
  resolvedUrl: string,
  options?: {
    signal?: AbortSignal;
    onByteProgress?: (loadedBytes: number, totalBytes: number) => void;
  }
): Promise<{ bytes: Uint8Array; actualSha256: string }> {
  const signal = options?.signal;
  throwIfAborted(signal);

  let res: Response;
  try {
    res = await fetch(resolvedUrl, { signal, cache: 'no-store' });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network');
  }

  if (!res.ok) {
    throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network');
  }

  const totalHeader = Number(res.headers.get('content-length') || 0) || file.sizeBytes || 0;
  let bytes: Uint8Array;

  try {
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
          options?.onByteProgress?.(loaded, totalHeader || loaded);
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
      options?.onByteProgress?.(bytes.byteLength, totalHeader || bytes.byteLength);
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network');
  }

  throwIfAborted(signal);

  if (file.sizeBytes > 0 && bytes.byteLength !== file.sizeBytes) {
    throw new HostedFileError(
      `File size verification failed for ${file.label || file.id} (expected ${file.sizeBytes} bytes, got ${bytes.byteLength} bytes).`,
      'verification'
    );
  }

  const actualSha256 = await computeSha256Hex(bytes);
  if (file.sha256 && actualSha256 !== file.sha256.toLowerCase()) {
    throw new HostedFileError(
      `Checksum verification failed for ${file.label || file.id}.`,
      'verification'
    );
  }

  return { bytes, actualSha256 };
}

/**
 * Downloads a hosted file and checks exact sizeBytes and sha256 BEFORE returning bytes.
 * Automatically retries ONCE on size or SHA-256 mismatch.
 */
export async function downloadAndVerifyHostedFile(
  file: HostedCatalogFile,
  manifestUrl: string,
  options?: {
    signal?: AbortSignal;
    onByteProgress?: (loadedBytes: number, totalBytes: number) => void;
    onRetrying?: () => void;
  }
): Promise<{ bytes: Uint8Array; actualSha256: string; resolvedUrl: string }> {
  const resolvedUrl = resolveHostedFileUrl(file.url, manifestUrl);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await fetchAndVerifyOnce(file, resolvedUrl, options);
      return { ...result, resolvedUrl };
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastErr = err;
      if (
        attempt === 1 &&
        err instanceof HostedFileError &&
        err.kind === 'verification'
      ) {
        options?.onRetrying?.();
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new HostedFileError(FRIENDLY_SERVER_ERROR, 'network');
}

export async function getHostedCreditsCache(): Promise<Record<string, HostedCreditRecord>> {
  try {
    const row = await db.settings.get(HOSTED_CREDITS_CACHE_KEY);
    if (row?.value && typeof row.value === 'object') {
      return row.value as Record<string, HostedCreditRecord>;
    }
  } catch {
    // Ignore DB errors
  }
  return {};
}

async function saveHostedCreditRecord(record: HostedCreditRecord): Promise<void> {
  const current = await getHostedCreditsCache();
  current[record.languageCode] = record;
  await db.settings.put({ key: HOSTED_CREDITS_CACHE_KEY, value: current });
}

async function deleteHostedCreditRecord(languageCode: string): Promise<void> {
  const current = await getHostedCreditsCache();
  if (current[languageCode]) {
    delete current[languageCode];
    await db.settings.put({ key: HOSTED_CREDITS_CACHE_KEY, value: current });
  }
}

export async function syncInstalledPackRecordFromImports(
  languageCode: string,
  manifestVersion?: string,
  manifestUrl?: string
): Promise<void> {
  const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
  const entryCount = await db.jmdictEntries.where('languageCode').equals(languageCode).count();

  if (imports.length === 0 && entryCount === 0) {
    await db.installedPacks.delete(languageCode);
    return;
  }

  const totalBytes = imports.reduce((sum, imp) => sum + (imp.fileSize || 0), 0);
  const hasDict = imports.some((imp) => imp.kind === 'dictionary') || entryCount > 0;
  const hasHosted = imports.some((imp) => imp.sourceTag === 'hosted');
  const existing = await db.installedPacks.get(languageCode);
  const now = Date.now();
  const packMeta = getLanguagePack(languageCode);

  await db.installedPacks.put({
    languageId: languageCode,
    version: manifestVersion || existing?.version || packMeta.packVersion || '1.0.0',
    installedAt: existing?.installedAt || now,
    updatedAt: now,
    source: hasHosted ? 'cloud' : existing?.source || 'custom',
    status: hasDict ? 'installed' : 'partial',
    entryCount,
    sizeBytes: totalBytes,
    subpacks: imports.map((imp) => imp.hostedFileId || imp.importId),
    manifestUrl: manifestUrl || existing?.manifestUrl,
  });
}

function fileInstallOrder(kind: HostedFileKind): number {
  if (kind === 'dictionary') return 1;
  if (kind === 'frequency') return 2;
  return 3;
}

function getHostedImportMatch(
  imports: ImportRecord[],
  file: HostedCatalogFile
): ImportRecord | undefined {
  return imports.find(
    (imp) =>
      imp.sourceTag === 'hosted' &&
      (imp.hostedFileId === file.id ||
        (file.sha256 && imp.sha256?.toLowerCase() === file.sha256.toLowerCase()))
  );
}

/**
 * Inspects local IndexedDB imports against the hosted manifest entry for a language.
 */
export async function computeHostedLanguageStatus(
  lang: HostedCatalogLanguage,
  allLangImports?: ImportRecord[]
): Promise<HostedLanguageDeviceStatus> {
  const imports =
    allLangImports ||
    (await db.imports.where('languageCode').equals(lang.code).toArray());

  const hostedImports = imports.filter((i) => i.sourceTag === 'hosted');
  const manualImports = imports.filter((i) => i.sourceTag !== 'hosted');

  const onDeviceBytes = imports.reduce((sum, i) => sum + (i.fileSize || 0), 0);
  const hostedOnDeviceBytes = hostedImports.reduce((sum, i) => sum + (i.fileSize || 0), 0);
  const manualOnDeviceBytes = manualImports.reduce((sum, i) => sum + (i.fileSize || 0), 0);

  const installedFileById: Record<string, ImportRecord> = {};
  for (const file of lang.files) {
    const match = hostedImports.find((imp) => imp.hostedFileId === file.id);
    if (match) {
      installedFileById[file.id] = match;
    }
  }

  const hasHostedDict = hostedImports.some((i) => i.kind === 'dictionary');
  const hasAnyDict = imports.some((i) => i.kind === 'dictionary');
  const isInstalled = hostedImports.length > 0 && hasHostedDict;

  const fullVariantFile = lang.files.find(
    (f) => f.kind === 'dictionary' && f.variant === 'full'
  );
  const commonVariantFile = lang.files.find(
    (f) => f.kind === 'dictionary' && f.variant === 'common'
  );

  const hasFullDictionary = Boolean(
    fullVariantFile &&
      hostedImports.some(
        (imp) =>
          imp.hostedFileId === fullVariantFile.id ||
          (imp.kind === 'dictionary' && imp.variant === 'full')
      )
  );

  let fullExtraBytes = 0;
  if (fullVariantFile && !hasFullDictionary) {
    const currentCommonImp =
      (fullVariantFile.replaces && installedFileById[fullVariantFile.replaces]) ||
      (commonVariantFile && installedFileById[commonVariantFile.id]) ||
      hostedImports.find((imp) => imp.kind === 'dictionary' && imp.variant === 'common');
    const currentCommonBytes = currentCommonImp?.fileSize || commonVariantFile?.sizeBytes || 0;
    const diff = fullVariantFile.sizeBytes - currentCommonBytes;
    fullExtraBytes = diff > 0 ? diff : fullVariantFile.sizeBytes;
  }

  // Detect updates for already-installed hosted files or newly added default files
  const filesToUpdate: HostedCatalogFile[] = [];
  if (isInstalled) {
    for (const file of lang.files) {
      const existing = installedFileById[file.id];
      if (existing) {
        const hashChanged =
          Boolean(file.sha256) &&
          existing.sha256?.toLowerCase() !== file.sha256.toLowerCase();
        if (hashChanged) {
          filesToUpdate.push(file);
        }
      } else if (file.installByDefault) {
        // Default file wasn't installed yet (or was replaced by full dict?)
        const coveredByFull =
          file.kind === 'dictionary' &&
          file.variant === 'common' &&
          hasFullDictionary;
        if (!coveredByFull) {
          filesToUpdate.push(file);
        }
      }
    }
  }

  return {
    languageCode: lang.code,
    isInstalled,
    hasDictionary: hasAnyDict,
    hasFullDictionary,
    fullVariantFile,
    fullExtraBytes,
    hostedImports,
    manualImports,
    onDeviceBytes,
    hostedOnDeviceBytes,
    manualOnDeviceBytes,
    updateAvailable: filesToUpdate.length > 0,
    filesToUpdate,
    installedFileById,
  };
}

/**
 * Downloads, verifies, and imports the requested files (by default all `installByDefault: true` files)
 * sequentially for a single language.
 */
export async function downloadHostedLanguageFiles(
  lang: HostedCatalogLanguage,
  manifest: HostedCatalogManifest,
  manifestUrl: string,
  options?: {
    filesToInstall?: HostedCatalogFile[];
    signal?: AbortSignal;
    onProgress?: (progress: HostedFileDownloadProgress) => void;
  }
): Promise<HostedLanguageInstallResult> {
  const signal = options?.signal;
  throwIfAborted(signal);

  const selectedFiles = (
    options?.filesToInstall ?? lang.files.filter((f) => f.installByDefault)
  ).slice().sort((a, b) => fileInstallOrder(a.kind) - fileInstallOrder(b.kind));

  const existingImports = await db.imports
    .where('languageCode')
    .equals(lang.code)
    .toArray();

  const installedFiles: HostedCatalogFile[] = [];
  const skippedFiles: HostedCatalogFile[] = [];
  const failedFiles: HostedFileFailure[] = [];
  const replacedImportIds: string[] = [];
  let totalBytesInstalled = 0;

  const totalFiles = Math.max(1, selectedFiles.length);

  for (let idx = 0; idx < selectedFiles.length; idx++) {
    throwIfAborted(signal);
    const file = selectedFiles[idx];
    const fileLabel = file.label || `${lang.name} ${file.kind}`;
    const baseSliceStart = (idx / totalFiles) * 100;
    const sliceSpan = 100 / totalFiles;

    const hasFullHostedDict = existingImports.some(
      (imp) =>
        imp.sourceTag === 'hosted' &&
        imp.kind === 'dictionary' &&
        imp.variant === 'full'
    );
    const coveredByFull =
      !options?.filesToInstall &&
      file.kind === 'dictionary' &&
      file.variant === 'common' &&
      hasFullHostedDict;

    // Skip files already installed with identical sha256 or superseded by installed full dictionary
    const existingMatch = getHostedImportMatch(existingImports, file);
    if (
      coveredByFull ||
      (existingMatch &&
        file.sha256 &&
        existingMatch.sha256?.toLowerCase() === file.sha256.toLowerCase())
    ) {
      skippedFiles.push(file);
      options?.onProgress?.({
        languageCode: lang.code,
        fileId: file.id,
        fileLabel,
        fileKind: file.kind,
        fileIndex: idx + 1,
        totalFiles: selectedFiles.length,
        filePercent: 100,
        overallPercent: Math.round(((idx + 1) / totalFiles) * 100),
        loadedBytes: file.sizeBytes,
        totalBytes: file.sizeBytes,
        stage: `${fileLabel} already up to date`,
      });
      continue;
    }

    options?.onProgress?.({
      languageCode: lang.code,
      fileId: file.id,
      fileLabel,
      fileKind: file.kind,
      fileIndex: idx + 1,
      totalFiles: selectedFiles.length,
      filePercent: 4,
      overallPercent: Math.max(2, Math.round(baseSliceStart + sliceSpan * 0.04)),
      loadedBytes: 0,
      totalBytes: file.sizeBytes,
      stage: `Downloading ${fileLabel}...`,
    });

    let downloaded: { bytes: Uint8Array; actualSha256: string; resolvedUrl: string };
    try {
      downloaded = await downloadAndVerifyHostedFile(file, manifestUrl, {
        signal,
        onRetrying: () => {
          options?.onProgress?.({
            languageCode: lang.code,
            fileId: file.id,
            fileLabel,
            fileKind: file.kind,
            fileIndex: idx + 1,
            totalFiles: selectedFiles.length,
            filePercent: 15,
            overallPercent: Math.round(baseSliceStart + sliceSpan * 0.15),
            loadedBytes: 0,
            totalBytes: file.sizeBytes,
            stage: `Verifying ${fileLabel} (retrying once)...`,
          });
        },
        onByteProgress: (loadedBytes, totalBytes) => {
          const ratio = totalBytes > 0 ? Math.min(1, loadedBytes / totalBytes) : 0.4;
          const filePct = Math.round(ratio * 70);
          options?.onProgress?.({
            languageCode: lang.code,
            fileId: file.id,
            fileLabel,
            fileKind: file.kind,
            fileIndex: idx + 1,
            totalFiles: selectedFiles.length,
            filePercent: filePct,
            overallPercent: Math.round(baseSliceStart + (sliceSpan * filePct) / 100),
            loadedBytes,
            totalBytes,
            stage: `Downloading ${fileLabel}...`,
          });
        },
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      const errMsg =
        err instanceof Error ? err.message : FRIENDLY_SERVER_ERROR;
      const errKind = err instanceof HostedFileError ? err.kind : 'network';
      failedFiles.push({
        languageCode: lang.code,
        file,
        error: errMsg,
        kind: errKind,
      });
      continue;
    }

    throwIfAborted(signal);

    // Import verified bytes into IndexedDB
    try {
      const fileName = extractFileNameFromUrl(
        downloaded.resolvedUrl,
        `${lang.code}-${file.kind}.csv`
      );
      const uniqueImportId = `hosted-${lang.code}-${file.id}-${Date.now()}-${idx}`;
      let createdImportId = uniqueImportId;

      if (file.kind === 'dictionary' || file.kind === 'frequency') {
        const importRes = await importCustomLanguageJsonOrCsv(
          lang.code,
          downloaded.bytes,
          file.kind,
          fileName,
          {
            importId: uniqueImportId,
            sourceTag: 'hosted',
            hostedFileId: file.id,
            manifestVersion: manifest.version,
            sha256: file.sha256 || downloaded.actualSha256,
            variant: file.variant,
            fileUrl: downloaded.resolvedUrl,
            description: fileLabel,
            version: manifest.version,
            signal,
            skipInstalledPackUpdate: true,
            onProgress: (pct, stage) => {
              const filePct = Math.min(98, 70 + Math.round((pct / 100) * 28));
              options?.onProgress?.({
                languageCode: lang.code,
                fileId: file.id,
                fileLabel,
                fileKind: file.kind,
                fileIndex: idx + 1,
                totalFiles: selectedFiles.length,
                filePercent: filePct,
                overallPercent: Math.round(baseSliceStart + (sliceSpan * filePct) / 100),
                loadedBytes: downloaded.bytes.byteLength,
                totalBytes: downloaded.bytes.byteLength,
                stage,
              });
            },
          }
        );
        createdImportId = importRes.importId;
      } else {
        // kind === 'credits'
        const creditsText = isGzipBytes(downloaded.bytes)
          ? await decompressGzipBytesToText(downloaded.bytes)
          : new TextDecoder('utf-8').decode(downloaded.bytes);

        const now = Date.now();
        const imp: ImportRecord = {
          importId: uniqueImportId,
          languageCode: lang.code,
          kind: 'other',
          fileName,
          fileSize: downloaded.bytes.byteLength,
          fingerprint: file.sha256 || downloaded.actualSha256,
          date: now,
          entryCount: 0,
          version: manifest.version,
          description: `${lang.name} Data Credits`,
          sourceTag: 'hosted',
          hostedFileId: file.id,
          manifestVersion: manifest.version,
          sha256: file.sha256 || downloaded.actualSha256,
          variant: file.variant,
          fileUrl: downloaded.resolvedUrl,
        };
        await db.imports.put(imp);
        await saveHostedCreditRecord({
          languageCode: lang.code,
          fileId: file.id,
          url: downloaded.resolvedUrl,
          sha256: file.sha256 || downloaded.actualSha256,
          text: creditsText,
          updatedAt: now,
        });
      }

      // Safely remove superseded hosted imports (same hostedFileId or explicit replaces / common->full)
      const currentLangImports = await db.imports
        .where('languageCode')
        .equals(lang.code)
        .toArray();

      const superseded = currentLangImports.filter((imp) => {
        if (imp.importId === createdImportId) return false;
        if (imp.sourceTag !== 'hosted') return false;
        if (imp.hostedFileId === file.id) return true;
        if (file.replaces && imp.hostedFileId === file.replaces) return true;
        if (
          file.kind === 'dictionary' &&
          file.variant === 'full' &&
          imp.kind === 'dictionary' &&
          imp.variant === 'common'
        ) {
          return true;
        }
        return false;
      });

      for (const oldImp of superseded) {
        await deleteImportInBatches(oldImp.importId);
        replacedImportIds.push(oldImp.importId);
      }

      installedFiles.push(file);
      totalBytesInstalled += downloaded.bytes.byteLength;

      options?.onProgress?.({
        languageCode: lang.code,
        fileId: file.id,
        fileLabel,
        fileKind: file.kind,
        fileIndex: idx + 1,
        totalFiles: selectedFiles.length,
        filePercent: 100,
        overallPercent: Math.round(((idx + 1) / totalFiles) * 100),
        loadedBytes: downloaded.bytes.byteLength,
        totalBytes: downloaded.bytes.byteLength,
        stage: `Installed ${fileLabel}`,
      });
    } catch (err) {
      if (isAbortError(err)) throw err;
      failedFiles.push({
        languageCode: lang.code,
        file,
        error: err instanceof Error ? err.message : `Failed to import ${fileLabel}.`,
        kind: 'import',
      });
    }
  }

  await syncInstalledPackRecordFromImports(lang.code, manifest.version, manifestUrl);
  await ensureDefaultDeck(lang.code);

  await logEvent('hosted_language_downloaded', {
    languageCode: lang.code,
    installedCount: installedFiles.length,
    skippedCount: skippedFiles.length,
    failedCount: failedFiles.length,
    manifestVersion: manifest.version,
  });

  return {
    languageCode: lang.code,
    installedFiles,
    skippedFiles,
    failedFiles,
    replacedImportIds,
    totalBytesInstalled,
  };
}

/**
 * Installs the full dictionary variant for an already-installed language, replacing common.
 */
export async function installCompleteHostedDictionary(
  lang: HostedCatalogLanguage,
  manifest: HostedCatalogManifest,
  manifestUrl: string,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: HostedFileDownloadProgress) => void;
  }
): Promise<HostedLanguageInstallResult> {
  const fullFile = lang.files.find(
    (f) => f.kind === 'dictionary' && f.variant === 'full'
  );
  if (!fullFile) {
    throw new Error(`No complete dictionary found for ${lang.name}.`);
  }
  return downloadHostedLanguageFiles(lang, manifest, manifestUrl, {
    filesToInstall: [fullFile],
    signal: options?.signal,
    onProgress: options?.onProgress,
  });
}

/**
 * Downloads multiple selected languages sequentially; one failure never stops the others.
 */
export async function downloadSelectedHostedLanguages(
  languages: HostedCatalogLanguage[],
  manifest: HostedCatalogManifest,
  manifestUrl: string,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: HostedBatchProgress) => void;
  }
): Promise<HostedBatchInstallResult> {
  const signal = options?.signal;
  const completedLanguages: string[] = [];
  const partialLanguages: string[] = [];
  const failedLanguages: HostedBatchInstallResult['failedLanguages'] = [];
  const resultsByLanguage: Record<string, HostedLanguageInstallResult> = {};

  const totalLangs = Math.max(1, languages.length);

  for (let i = 0; i < languages.length; i++) {
    throwIfAborted(signal);
    const lang = languages[i];
    const basePct = (i / totalLangs) * 100;
    const spanPct = 100 / totalLangs;

    options?.onProgress?.({
      languageIndex: i + 1,
      totalLanguages: languages.length,
      currentLanguageCode: lang.code,
      currentLanguageName: lang.name,
      overallPercent: Math.max(2, Math.round(basePct)),
      stage: `Downloading ${lang.name} (${i + 1} of ${languages.length})...`,
    });

    const res = await downloadHostedLanguageFiles(lang, manifest, manifestUrl, {
      signal,
      onProgress: (fp) => {
        options?.onProgress?.({
          languageIndex: i + 1,
          totalLanguages: languages.length,
          currentLanguageCode: lang.code,
          currentLanguageName: lang.name,
          overallPercent: Math.round(basePct + (fp.overallPercent / 100) * spanPct),
          fileProgress: fp,
          stage: `${lang.name} · ${fp.stage}`,
        });
      },
    });

    resultsByLanguage[lang.code] = res;
    if (res.failedFiles.length === 0) {
      completedLanguages.push(lang.code);
    } else {
      failedLanguages.push({
        languageCode: lang.code,
        languageName: lang.name,
        failures: res.failedFiles,
      });
      if (res.installedFiles.length > 0) {
        partialLanguages.push(lang.code);
      }
    }
  }

  return {
    completedLanguages,
    partialLanguages,
    failedLanguages,
    resultsByLanguage,
  };
}

/**
 * Safely deletes ONLY hosted imports for a language (or optionally manual imports if explicitly confirmed).
 * NEVER touches flashcards, cards, decks, reviewLogs, lookups, documents, wordStatuses, or settings.
 */
export async function removeHostedLanguagePack(
  languageCode: string,
  options?: {
    includeManual?: boolean;
    onProgress?: (percent: number) => void;
  }
): Promise<{ removedCount: number; remainingManualCount: number }> {
  const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
  const toDelete = options?.includeManual
    ? imports
    : imports.filter((imp) => imp.sourceTag === 'hosted');
  const remainingManual = imports.filter(
    (imp) => !toDelete.some((d) => d.importId === imp.importId)
  );

  for (let i = 0; i < toDelete.length; i++) {
    const imp = toDelete[i];
    await deleteImportInBatches(imp.importId, (pct) => {
      const overall = Math.round(((i + pct / 100) / Math.max(1, toDelete.length)) * 100);
      options?.onProgress?.(overall);
    });
  }

  await deleteHostedCreditRecord(languageCode);
  await syncInstalledPackRecordFromImports(languageCode);

  if (remainingManual.length === 0) {
    // Also clean leftover packForms only if no imports remain
    const remainingEntries = await db.jmdictEntries
      .where('languageCode')
      .equals(languageCode)
      .count();
    if (remainingEntries === 0) {
      await db.packForms.where('languageCode').equals(languageCode).delete();
      await db.installedPacks.delete(languageCode);
    }
  }

  await logEvent('hosted_language_removed', {
    languageCode,
    removedCount: toDelete.length,
    includeManual: Boolean(options?.includeManual),
    remainingManualCount: remainingManual.length,
  });

  return {
    removedCount: toDelete.length,
    remainingManualCount: remainingManual.length,
  };
}

/**
 * Developer utility: checks every file in the hosted manifest by fetching and verifying exact byte size and SHA-256.
 */
export async function checkAllHostedManifestFiles(
  manifest: HostedCatalogManifest,
  manifestUrl: string,
  options?: {
    signal?: AbortSignal;
    onFileChecked?: (index: number, total: number, row: HostedFileCheckResult) => void;
  }
): Promise<HostedFileCheckResult[]> {
  const allTargets: Array<{ lang: HostedCatalogLanguage; file: HostedCatalogFile }> = [];
  for (const lang of manifest.languages) {
    for (const file of lang.files) {
      allTargets.push({ lang, file });
    }
  }

  const results: HostedFileCheckResult[] = [];

  for (let i = 0; i < allTargets.length; i++) {
    throwIfAborted(options?.signal);
    const { lang, file } = allTargets[i];
    const resolvedUrl = resolveHostedFileUrl(file.url, manifestUrl);
    const label = file.label || `${lang.name} (${file.kind})`;

    let row: HostedFileCheckResult;
    try {
      const res = await fetch(resolvedUrl, {
        signal: options?.signal,
        cache: 'no-store',
      });
      if (!res.ok) {
        row = {
          languageCode: lang.code,
          languageName: lang.name,
          fileId: file.id,
          kind: file.kind,
          variant: file.variant,
          label,
          url: resolvedUrl,
          expectedBytes: file.sizeBytes,
          expectedSha256: file.sha256,
          httpStatus: res.status,
          ok: false,
          error: `HTTP ${res.status}`,
        };
      } else {
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const actualSha256 = await computeSha256Hex(bytes);
        const sizeOk = file.sizeBytes <= 0 || bytes.byteLength === file.sizeBytes;
        const hashOk =
          !file.sha256 || actualSha256.toLowerCase() === file.sha256.toLowerCase();

        const problems: string[] = [];
        if (!sizeOk) {
          problems.push(`Size mismatch (expected ${file.sizeBytes}, got ${bytes.byteLength})`);
        }
        if (!hashOk) {
          problems.push('SHA-256 mismatch');
        }

        row = {
          languageCode: lang.code,
          languageName: lang.name,
          fileId: file.id,
          kind: file.kind,
          variant: file.variant,
          label,
          url: resolvedUrl,
          expectedBytes: file.sizeBytes,
          actualBytes: bytes.byteLength,
          expectedSha256: file.sha256,
          actualSha256,
          httpStatus: res.status,
          ok: sizeOk && hashOk,
          error: problems.length > 0 ? problems.join('; ') : undefined,
        };
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      row = {
        languageCode: lang.code,
        languageName: lang.name,
        fileId: file.id,
        kind: file.kind,
        variant: file.variant,
        label,
        url: resolvedUrl,
        expectedBytes: file.sizeBytes,
        expectedSha256: file.sha256,
        ok: false,
        error: err instanceof Error ? err.message : FRIENDLY_SERVER_ERROR,
      };
    }

    results.push(row);
    options?.onFileChecked?.(i + 1, allTargets.length, row);
  }

  return results;
}
