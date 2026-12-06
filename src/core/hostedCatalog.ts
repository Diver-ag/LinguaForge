import {
  db,
  deleteImportInBatches,
  type ImportRecord,
  type InstalledLanguagePackRecord,
} from '../db/db';
import { ensureDefaultDeck } from '../db/cards';
import { getLanguagePack } from '../packs/registry';
import { formatPackBytes } from './languagePack';
import {
  DEFAULT_HOSTED_MANIFEST_URL,
  HOSTED_MANIFEST_CACHE_KEY,
  LOCAL_STORAGE_MANIFEST_CACHE_KEY,
  clearHostedManifestCache,
  getDeveloperSettings,
} from './studySettings';
import {
  decompressGzipBytesToText,
  isGzipBytes,
} from './packFormatDetector';
import {
  ImportPhaseTimeoutError,
  importCustomLanguageJsonOrCsv,
  isAbortError,
} from './packManager';
import { logEvent } from './eventLogger';

export { DEFAULT_HOSTED_MANIFEST_URL, HOSTED_MANIFEST_CACHE_KEY };

export const NETWORK_NO_PROGRESS_TIMEOUT_MS = 30_000;
export const NETWORK_TOTAL_TIMEOUT_MS = 120_000;
export const PHASE_NO_PROGRESS_TIMEOUT_MS = 60_000;
export const LARGE_DICT_NO_PROGRESS_TIMEOUT_MS = 60_000;
export const LARGE_DICT_TOTAL_TIMEOUT_MS = 600_000;

export const FRIENDLY_SERVER_ERROR =
  "Couldn't reach the download server. Check your connection and retry.";

export const HOSTED_CREDITS_CACHE_KEY = 'hostedCreditsCache';
const LOCAL_STORAGE_MANIFEST_KEY = LOCAL_STORAGE_MANIFEST_CACHE_KEY;

export type HostedFileKind =
  | 'dictionary'
  | 'frequency'
  | 'forms'
  | 'kanji-levels'
  | 'credits';

export interface HostedCatalogFile {
  id: string;
  kind: HostedFileKind;
  variant?: string;
  format?: string;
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

export const MIN_DICTIONARY_ENTRIES_FOR_INSTALLED = 10_000;

export interface HostedLanguageDeviceStatus {
  languageCode: string;
  isInstalled: boolean;
  hasDictionary: boolean;
  hasQualifiedDictionary: boolean;
  hasManualQualifiedDictionary: boolean;
  dictionaryEntryCount: number;
  hasFullDictionary: boolean;
  fullVariantFile?: HostedCatalogFile;
  commonVariantFile?: HostedCatalogFile;
  hasCommonDictionary: boolean;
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
  phaseSeconds?: Partial<Record<HostedDiagnosticPhase, number>>;
}

export type HostedDiagnosticPhase = 'downloading' | 'checking' | 'importing' | 'saving';

export interface HostedWatchdogTimeouts {
  networkNoProgressTimeoutMs?: number;
  networkTotalTimeoutMs?: number;
  phaseNoProgressTimeoutMs?: number;
  workerStartupTimeoutMs?: number;
  importNoProgressTimeoutMs?: number;
}

export interface HostedFileDiagnostic {
  languageCode: string;
  fileId: string;
  fileLabel: string;
  kind: HostedFileKind;
  lastStatus:
    | 'idle'
    | 'downloading'
    | 'checking'
    | 'importing'
    | 'saving'
    | 'ok'
    | 'failed'
    | 'cancelled'
    | 'skipped';
  httpStatus?: number;
  bytesReceived: number;
  expectedBytes: number;
  expectedSha256: string;
  computedSha256?: string;
  phaseSeconds: Partial<Record<HostedDiagnosticPhase, number>>;
  executionThread?: 'worker' | 'main-thread';
  rowsImported?: number;
  lastError?: string;
  updatedAt: number;
}

const hostedFileDiagnosticsMap: Record<string, HostedFileDiagnostic> = {};
const hostedDiagnosticsListeners = new Set<
  (map: Record<string, HostedFileDiagnostic>) => void
>();

function diagnosticKey(languageCode: string, fileId: string): string {
  return `${languageCode}:${fileId}`;
}

function notifyHostedDiagnostics(): void {
  const snapshot = { ...hostedFileDiagnosticsMap };
  for (const listener of hostedDiagnosticsListeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore listener errors
    }
  }
}

function updateHostedFileDiagnostic(
  languageCode: string,
  file: HostedCatalogFile,
  patch: Partial<HostedFileDiagnostic> & {
    phaseSecondsPatch?: Partial<Record<HostedDiagnosticPhase, number>>;
  }
): void {
  const key = diagnosticKey(languageCode, file.id);
  const prev = hostedFileDiagnosticsMap[key];
  const { phaseSecondsPatch, ...restPatch } = patch;
  const base: HostedFileDiagnostic = prev
    ? { ...prev }
    : {
        languageCode,
        fileId: file.id,
        fileLabel: file.label || `${languageCode.toUpperCase()} ${file.kind}`,
        kind: file.kind,
        lastStatus: 'idle',
        bytesReceived: 0,
        expectedBytes: file.sizeBytes || 0,
        expectedSha256: file.sha256 || '',
        phaseSeconds: {},
        updatedAt: Date.now(),
      };
  hostedFileDiagnosticsMap[key] = {
    ...base,
    ...restPatch,
    phaseSeconds: {
      ...base.phaseSeconds,
      ...(patch.phaseSeconds || {}),
      ...(phaseSecondsPatch || {}),
    },
    updatedAt: Date.now(),
  };
  notifyHostedDiagnostics();
}

export function getHostedFileDiagnostics(): Record<string, HostedFileDiagnostic> {
  return { ...hostedFileDiagnosticsMap };
}

export function subscribeHostedFileDiagnostics(
  listener: (map: Record<string, HostedFileDiagnostic>) => void
): () => void {
  hostedDiagnosticsListeners.add(listener);
  try {
    listener({ ...hostedFileDiagnosticsMap });
  } catch {
    // Ignore listener errors
  }
  return () => {
    hostedDiagnosticsListeners.delete(listener);
  };
}

export function resetHostedFileDiagnosticsForTest(): void {
  for (const key of Object.keys(hostedFileDiagnosticsMap)) {
    delete hostedFileDiagnosticsMap[key];
  }
  notifyHostedDiagnostics();
}

export function getHostedFileTimeoutDefaults(
  langCode: string,
  file: HostedCatalogFile,
  overrides?: HostedWatchdogTimeouts
): Required<
  Pick<
    HostedWatchdogTimeouts,
    | 'networkNoProgressTimeoutMs'
    | 'networkTotalTimeoutMs'
    | 'phaseNoProgressTimeoutMs'
    | 'importNoProgressTimeoutMs'
  >
> & { workerStartupTimeoutMs?: number } {
  const isLargeJaDict =
    (langCode === 'ja' && file.kind === 'dictionary') ||
    file.format === 'jmdict-simplified-zip';
  const defaultNoProgress = isLargeJaDict
    ? LARGE_DICT_NO_PROGRESS_TIMEOUT_MS
    : NETWORK_NO_PROGRESS_TIMEOUT_MS;
  const defaultTotal = isLargeJaDict
    ? LARGE_DICT_TOTAL_TIMEOUT_MS
    : NETWORK_TOTAL_TIMEOUT_MS;
  const defaultPhase = isLargeJaDict
    ? LARGE_DICT_NO_PROGRESS_TIMEOUT_MS
    : PHASE_NO_PROGRESS_TIMEOUT_MS;

  return {
    networkNoProgressTimeoutMs:
      overrides?.networkNoProgressTimeoutMs ?? defaultNoProgress,
    networkTotalTimeoutMs: overrides?.networkTotalTimeoutMs ?? defaultTotal,
    phaseNoProgressTimeoutMs:
      overrides?.phaseNoProgressTimeoutMs ?? defaultPhase,
    importNoProgressTimeoutMs:
      overrides?.importNoProgressTimeoutMs ??
      overrides?.phaseNoProgressTimeoutMs ??
      defaultPhase,
    workerStartupTimeoutMs: overrides?.workerStartupTimeoutMs,
  };
}

export function describeHostedFileForError(file: HostedCatalogFile): string {
  if (file.kind === 'dictionary') {
    if (file.variant === 'common') return 'dictionary (common words)';
    if (file.variant === 'full') return 'dictionary (complete)';
  }
  if (file.kind === 'kanji-levels') {
    return file.label || 'kanji levels';
  }
  if (file.label) {
    return file.label.toLowerCase().includes(file.kind)
      ? file.label
      : `${file.kind} (${file.label})`;
  }
  return file.variant ? `${file.kind} (${file.variant})` : file.kind;
}

export function formatStoppedPhaseMessage(
  langName: string,
  file: HostedCatalogFile,
  phase: HostedDiagnosticPhase
): string {
  const action = phase === 'saving' ? 'importing' : phase;
  return `${langName}: ${describeHostedFileForError(file)} stopped while ${action}`;
}

function roundSeconds(ms: number): number {
  return Math.round((Math.max(0, ms) / 1000) * 100) / 100;
}

function formatDownloadStageText(loadedBytes: number, totalBytes: number): string {
  if (totalBytes >= 100 * 1024) {
    const loadedMb = (loadedBytes / (1024 * 1024)).toFixed(1);
    const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
    return `Downloading ${loadedMb} / ${totalMb} MB`;
  }
  if (totalBytes > 0) {
    return `Downloading ${formatPackBytes(loadedBytes)} / ${formatPackBytes(totalBytes)}`;
  }
  if (loadedBytes > 0) {
    return `Downloading ${formatPackBytes(loadedBytes)}`;
  }
  return 'Downloading...';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Download cancelled', 'AbortError');
  }
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Download aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new DOMException('Download aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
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
          : rawKind === 'forms'
          ? 'forms'
          : rawKind === 'kanji-levels'
          ? 'kanji-levels'
          : rawKind === 'credits'
          ? 'credits'
          : 'dictionary';
      if (!id || !url) continue;

      files.push({
        id,
        kind,
        variant: typeof f.variant === 'string' && f.variant.trim() ? f.variant.trim() : undefined,
        format: typeof f.format === 'string' && f.format.trim() ? f.format.trim() : undefined,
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

export async function getCachedHostedManifest(
  expectedManifestUrl?: string
): Promise<CachedHostedManifestEntry | null> {
  const targetUrl = (expectedManifestUrl || (await getHostedManifestUrl())).trim();
  let found: CachedHostedManifestEntry | null = null;

  try {
    const row = await db.settings.get(HOSTED_MANIFEST_CACHE_KEY);
    if (row?.value && typeof row.value === 'object') {
      const parsed = parseHostedCatalogManifest((row.value as any).manifest);
      if (parsed) {
        found = {
          manifest: parsed,
          manifestUrl: String((row.value as any).manifestUrl || '').trim(),
          fetchedAt: Number((row.value as any).fetchedAt || Date.now()),
        };
      }
    }
  } catch {
    // Fallback to localStorage
  }

  if (!found && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_MANIFEST_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        const parsed = parseHostedCatalogManifest(obj?.manifest);
        if (parsed) {
          found = {
            manifest: parsed,
            manifestUrl: String(obj.manifestUrl || '').trim(),
            fetchedAt: Number(obj.fetchedAt || Date.now()),
          };
        }
      }
    } catch {
      // Ignore parse errors
    }
  }

  if (!found) return null;
  if (!found.manifestUrl || found.manifestUrl !== targetUrl) {
    await clearHostedManifestCache();
    return null;
  }

  return found;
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
  const cached = await getCachedHostedManifest(targetUrl);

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
  readonly phase: HostedDiagnosticPhase;
  readonly isTimeout?: boolean;
  readonly httpStatus?: number;
  readonly bytesReceived?: number;
  readonly computedSha256?: string;
  readonly phaseSeconds?: Partial<Record<HostedDiagnosticPhase, number>>;
  constructor(
    message: string,
    kind: 'network' | 'verification' | 'import',
    details?: {
      phase?: HostedDiagnosticPhase;
      isTimeout?: boolean;
      httpStatus?: number;
      bytesReceived?: number;
      computedSha256?: string;
      phaseSeconds?: Partial<Record<HostedDiagnosticPhase, number>>;
    }
  ) {
    super(message);
    this.name = 'HostedFileError';
    this.kind = kind;
    this.phase =
      details?.phase ||
      (kind === 'network' ? 'downloading' : kind === 'verification' ? 'checking' : 'importing');
    this.isTimeout = details?.isTimeout;
    this.httpStatus = details?.httpStatus;
    this.bytesReceived = details?.bytesReceived;
    this.computedSha256 = details?.computedSha256;
    this.phaseSeconds = details?.phaseSeconds;
  }
}

async function fetchAndVerifyOnce(
  file: HostedCatalogFile,
  resolvedUrl: string,
  options?: {
    langName?: string;
    signal?: AbortSignal;
    timeouts?: HostedWatchdogTimeouts;
    onByteProgress?: (loadedBytes: number, totalBytes: number, httpStatus?: number) => void;
    onPhaseChange?: (
      phase: 'downloading' | 'checking',
      info?: { httpStatus?: number; bytesReceived?: number }
    ) => void;
  }
): Promise<{
  bytes: Uint8Array;
  actualSha256: string;
  httpStatus: number;
  downloadMs: number;
  checkMs: number;
}> {
  const externalSignal = options?.signal;
  throwIfAborted(externalSignal);

  const langName = options?.langName || file.id;
  const noProgressTimeoutMs = Math.max(
    1,
    options?.timeouts?.networkNoProgressTimeoutMs ?? NETWORK_NO_PROGRESS_TIMEOUT_MS
  );
  const totalTimeoutMs = Math.max(
    1,
    options?.timeouts?.networkTotalTimeoutMs ?? NETWORK_TOTAL_TIMEOUT_MS
  );
  const checkTimeoutMs = Math.max(
    1,
    options?.timeouts?.phaseNoProgressTimeoutMs ?? PHASE_NO_PROGRESS_TIMEOUT_MS
  );

  const requestController = new AbortController();
  let externalAborted = false;
  let timedOutPhase: HostedDiagnosticPhase | null = null;
  let noProgressTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    externalAborted = true;
    requestController.abort();
  };
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const clearDownloadTimers = () => {
    if (noProgressTimer !== null) {
      clearTimeout(noProgressTimer);
      noProgressTimer = null;
    }
    if (totalTimer !== null) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
  };

  const resetNoProgressTimer = () => {
    if (noProgressTimer !== null) clearTimeout(noProgressTimer);
    noProgressTimer = setTimeout(() => {
      timedOutPhase = 'downloading';
      requestController.abort();
    }, noProgressTimeoutMs);
  };

  totalTimer = setTimeout(() => {
    timedOutPhase = 'downloading';
    requestController.abort();
  }, totalTimeoutMs);
  resetNoProgressTimer();

  const downloadStartedAt = Date.now();
  let httpStatus: number | undefined = undefined;
  let loaded = 0;
  let bytes: Uint8Array;
  let readerToCancel: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    options?.onPhaseChange?.('downloading');
    let res: Response;
    try {
      res = await raceWithSignal(
        fetch(resolvedUrl, { signal: requestController.signal, cache: 'no-store' }),
        requestController.signal
      );
    } catch (err) {
      if (externalAborted || externalSignal?.aborted) {
        throw new DOMException('Download cancelled', 'AbortError');
      }
      if (timedOutPhase === 'downloading') {
        throw new HostedFileError(
          formatStoppedPhaseMessage(langName, file, 'downloading'),
          'network',
          {
            phase: 'downloading',
            isTimeout: true,
            httpStatus,
            bytesReceived: loaded,
            phaseSeconds: { downloading: roundSeconds(Date.now() - downloadStartedAt) },
          }
        );
      }
      if (isAbortError(err)) throw err;
      throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network', {
        phase: 'downloading',
        httpStatus,
        bytesReceived: loaded,
        phaseSeconds: { downloading: roundSeconds(Date.now() - downloadStartedAt) },
      });
    }

    httpStatus = res.status;
    resetNoProgressTimer();

    if (!res.ok) {
      throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network', {
        phase: 'downloading',
        httpStatus,
        bytesReceived: 0,
        phaseSeconds: { downloading: roundSeconds(Date.now() - downloadStartedAt) },
      });
    }

    const totalHeader = Number(res.headers.get('content-length') || 0) || file.sizeBytes || 0;

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        readerToCancel = reader;
        const chunks: Uint8Array[] = [];

        while (true) {
          if (externalAborted || externalSignal?.aborted) {
            throw new DOMException('Download cancelled', 'AbortError');
          }
          if (requestController.signal.aborted) {
            throw new DOMException('Download timed out', 'AbortError');
          }
          const { done, value } = await raceWithSignal(reader.read(), requestController.signal);
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            loaded += value.byteLength;
            resetNoProgressTimer();
            options?.onByteProgress?.(loaded, totalHeader || loaded, httpStatus);
          }
        }

        bytes = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else {
        const buf = await raceWithSignal(res.arrayBuffer(), requestController.signal);
        bytes = new Uint8Array(buf);
        loaded = bytes.byteLength;
        resetNoProgressTimer();
        options?.onByteProgress?.(loaded, totalHeader || loaded, httpStatus);
      }
    } catch (err) {
      if (readerToCancel) {
        readerToCancel.cancel().catch(() => {});
      }
      if (externalAborted || externalSignal?.aborted) {
        throw new DOMException('Download cancelled', 'AbortError');
      }
      if (timedOutPhase === 'downloading') {
        throw new HostedFileError(
          formatStoppedPhaseMessage(langName, file, 'downloading'),
          'network',
          {
            phase: 'downloading',
            isTimeout: true,
            httpStatus,
            bytesReceived: loaded,
            phaseSeconds: { downloading: roundSeconds(Date.now() - downloadStartedAt) },
          }
        );
      }
      if (isAbortError(err)) throw err;
      throw new HostedFileError(FRIENDLY_SERVER_ERROR, 'network', {
        phase: 'downloading',
        httpStatus,
        bytesReceived: loaded,
        phaseSeconds: { downloading: roundSeconds(Date.now() - downloadStartedAt) },
      });
    }
  } finally {
    clearDownloadTimers();
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  const downloadMs = Math.max(1, Date.now() - downloadStartedAt);
  throwIfAborted(externalSignal);

  // Phase 2: Checking file (size + SHA-256) with 60s watchdog
  options?.onPhaseChange?.('checking', { httpStatus, bytesReceived: bytes.byteLength });
  const checkStartedAt = Date.now();
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  let checkTimedOut = false;

  const checkPromise = (async () => {
    if (file.sizeBytes > 0 && bytes.byteLength !== file.sizeBytes) {
      throw new HostedFileError(
        `File size verification failed for ${file.label || file.id} (expected ${file.sizeBytes} bytes, got ${bytes.byteLength} bytes).`,
        'verification',
        {
          phase: 'checking',
          httpStatus,
          bytesReceived: bytes.byteLength,
          phaseSeconds: {
            downloading: roundSeconds(downloadMs),
            checking: roundSeconds(Date.now() - checkStartedAt),
          },
        }
      );
    }

    const actualSha256 = await computeSha256Hex(bytes);
    if (file.sha256 && actualSha256 !== file.sha256.toLowerCase()) {
      throw new HostedFileError(
        `Checksum verification failed for ${file.label || file.id}.`,
        'verification',
        {
          phase: 'checking',
          httpStatus,
          bytesReceived: bytes.byteLength,
          computedSha256: actualSha256,
          phaseSeconds: {
            downloading: roundSeconds(downloadMs),
            checking: roundSeconds(Date.now() - checkStartedAt),
          },
        }
      );
    }
    return actualSha256;
  })();

  const checkAbortPromise = new Promise<never>((_, reject) => {
    const onCancel = () => reject(new DOMException('Download cancelled', 'AbortError'));
    if (externalSignal) {
      if (externalSignal.aborted) {
        reject(new DOMException('Download cancelled', 'AbortError'));
        return;
      }
      externalSignal.addEventListener('abort', onCancel, { once: true });
    }
    checkTimer = setTimeout(() => {
      checkTimedOut = true;
      reject(
        new HostedFileError(
          formatStoppedPhaseMessage(langName, file, 'checking'),
          'verification',
          {
            phase: 'checking',
            isTimeout: true,
            httpStatus,
            bytesReceived: bytes.byteLength,
            phaseSeconds: {
              downloading: roundSeconds(downloadMs),
              checking: roundSeconds(Date.now() - checkStartedAt),
            },
          }
        )
      );
    }, checkTimeoutMs);
  });

  try {
    const actualSha256 = await Promise.race([checkPromise, checkAbortPromise]);
    const checkMs = Math.max(1, Date.now() - checkStartedAt);
    return { bytes, actualSha256, httpStatus: httpStatus ?? 200, downloadMs, checkMs };
  } catch (err) {
    if (checkTimedOut && err instanceof HostedFileError) {
      throw err;
    }
    throw err;
  } finally {
    if (checkTimer !== null) clearTimeout(checkTimer);
  }
}

/**
 * Downloads a hosted file and checks exact sizeBytes and sha256 BEFORE returning bytes.
 * Automatically retries ONCE on size or SHA-256 mismatch (never retries timeouts or aborts).
 */
export async function downloadAndVerifyHostedFile(
  file: HostedCatalogFile,
  manifestUrl: string,
  options?: {
    langName?: string;
    signal?: AbortSignal;
    timeouts?: HostedWatchdogTimeouts;
    onByteProgress?: (loadedBytes: number, totalBytes: number, httpStatus?: number) => void;
    onPhaseChange?: (
      phase: 'downloading' | 'checking',
      info?: { httpStatus?: number; bytesReceived?: number }
    ) => void;
    onRetrying?: () => void;
  }
): Promise<{
  bytes: Uint8Array;
  actualSha256: string;
  resolvedUrl: string;
  httpStatus: number;
  downloadMs: number;
  checkMs: number;
}> {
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
        err.kind === 'verification' &&
        !err.isTimeout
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
  const entryCount = await db.jmdictEntries
    .where('languageCode')
    .equals(languageCode)
    .filter((r) => !r.kinds?.includes('sentences'))
    .count();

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
  if (kind === 'kanji-levels') return 2;
  if (kind === 'forms') return 3;
  if (kind === 'frequency') return 4;
  return 5;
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
  const dictImports = imports.filter((i) => i.kind === 'dictionary');
  const manualDictImports = manualImports.filter((i) => i.kind === 'dictionary');
  const hasAnyDict = dictImports.length > 0;
  const dictionaryEntryCount = dictImports.reduce((sum, i) => sum + (i.entryCount || 0), 0);
  const hasQualifiedDictionary = dictImports.some(
    (i) => (i.entryCount || 0) >= MIN_DICTIONARY_ENTRIES_FOR_INSTALLED
  );
  const hasManualQualifiedDictionary = manualDictImports.some(
    (i) => (i.entryCount || 0) >= MIN_DICTIONARY_ENTRIES_FOR_INSTALLED
  );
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
  const hasCommonDictionary = Boolean(
    commonVariantFile &&
      hostedImports.some(
        (imp) =>
          imp.hostedFileId === commonVariantFile.id ||
          (imp.kind === 'dictionary' && imp.variant === 'common')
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
        // Default file wasn't installed yet (or another dictionary variant is intentionally active)
        const coveredByAltDict =
          file.kind === 'dictionary' &&
          ((file.variant === 'common' && hasFullDictionary) ||
            (file.variant === 'full' && hasCommonDictionary));
        if (!coveredByAltDict) {
          filesToUpdate.push(file);
        }
      }
    }
  }

  return {
    languageCode: lang.code,
    isInstalled,
    hasDictionary: hasAnyDict,
    hasQualifiedDictionary,
    hasManualQualifiedDictionary,
    dictionaryEntryCount,
    hasFullDictionary,
    fullVariantFile,
    commonVariantFile,
    hasCommonDictionary,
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
    timeouts?: HostedWatchdogTimeouts;
    onProgress?: (progress: HostedFileDownloadProgress) => void;
  }
): Promise<HostedLanguageInstallResult> {
  const signal = options?.signal;
  throwIfAborted(signal);

  const selectedFiles = (
    options?.filesToInstall ?? lang.files.filter((f) => f.installByDefault)
  )
    .slice()
    .sort((a, b) => fileInstallOrder(a.kind) - fileInstallOrder(b.kind));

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
  let lastProgressAt = 0;
  const emitProgress = (progress: HostedFileDownloadProgress, force = false) => {
    if (!options?.onProgress) return;
    const now = Date.now();
    if (!force && progress.filePercent < 100 && now - lastProgressAt < 200) {
      return;
    }
    lastProgressAt = now;
    options.onProgress(progress);
  };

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
      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'skipped',
        bytesReceived: existingMatch?.fileSize || file.sizeBytes,
        expectedBytes: file.sizeBytes,
        expectedSha256: file.sha256,
        computedSha256: existingMatch?.sha256,
        lastError: undefined,
      });
      emitProgress(
        {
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
        },
        true
      );
      continue;
    }

    updateHostedFileDiagnostic(lang.code, file, {
      lastStatus: 'downloading',
      httpStatus: undefined,
      bytesReceived: 0,
      expectedBytes: file.sizeBytes,
      expectedSha256: file.sha256,
      computedSha256: undefined,
      phaseSeconds: {},
      executionThread: undefined,
      rowsImported: undefined,
      lastError: undefined,
    });

    emitProgress(
      {
        languageCode: lang.code,
        fileId: file.id,
        fileLabel,
        fileKind: file.kind,
        fileIndex: idx + 1,
        totalFiles: selectedFiles.length,
        filePercent: 0,
        overallPercent: Math.round(baseSliceStart),
        loadedBytes: 0,
        totalBytes: file.sizeBytes,
        stage: formatDownloadStageText(0, file.sizeBytes),
      },
      true
    );

    const fileStartedAt = Date.now();
    const effectiveTimeouts = getHostedFileTimeoutDefaults(
      lang.code,
      file,
      options?.timeouts
    );
    const fileController = new AbortController();
    let currentFilePhase: HostedDiagnosticPhase = 'downloading';
    let fileTotalTimedOut = false;
    const onOuterAbort = () => fileController.abort();
    if (signal) {
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const isLargeDictFile =
      (lang.code === 'ja' && file.kind === 'dictionary') ||
      file.format === 'jmdict-simplified-zip';
    const fileTotalTimer =
      isLargeDictFile || options?.timeouts?.networkTotalTimeoutMs
        ? setTimeout(() => {
            fileTotalTimedOut = true;
            fileController.abort();
          }, effectiveTimeouts.networkTotalTimeoutMs)
        : null;

    let isRetrying = false;
    let downloaded: {
      bytes: Uint8Array;
      actualSha256: string;
      resolvedUrl: string;
      httpStatus: number;
      downloadMs: number;
      checkMs: number;
    };

    try {
      downloaded = await downloadAndVerifyHostedFile(file, manifestUrl, {
        langName: lang.name,
        signal: fileController.signal,
        timeouts: effectiveTimeouts,
        onRetrying: () => {
          isRetrying = true;
          currentFilePhase = 'checking';
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: 'checking',
            lastError: 'Verification mismatch, retrying once...',
          });
          emitProgress(
            {
              languageCode: lang.code,
              fileId: file.id,
              fileLabel,
              fileKind: file.kind,
              fileIndex: idx + 1,
              totalFiles: selectedFiles.length,
              filePercent: 45,
              overallPercent: Math.round(baseSliceStart + sliceSpan * 0.45),
              loadedBytes: 0,
              totalBytes: file.sizeBytes,
              stage: 'Checking file (retrying once)...',
            },
            true
          );
        },
        onPhaseChange: (phase, info) => {
          currentFilePhase = phase;
          if (phase === 'checking') {
            updateHostedFileDiagnostic(lang.code, file, {
              lastStatus: 'checking',
              httpStatus: info?.httpStatus,
              bytesReceived: info?.bytesReceived ?? 0,
            });
            emitProgress(
              {
                languageCode: lang.code,
                fileId: file.id,
                fileLabel,
                fileKind: file.kind,
                fileIndex: idx + 1,
                totalFiles: selectedFiles.length,
                filePercent: 45,
                overallPercent: Math.round(baseSliceStart + sliceSpan * 0.45),
                loadedBytes: info?.bytesReceived ?? file.sizeBytes,
                totalBytes: file.sizeBytes || info?.bytesReceived || 0,
                stage: isRetrying ? 'Checking file (retrying once)...' : 'Checking file',
              },
              true
            );
          }
        },
        onByteProgress: (loadedBytes, totalBytes, httpStatus) => {
          const ratio = totalBytes > 0 ? Math.min(1, loadedBytes / totalBytes) : 0;
          const filePct = totalBytes > 0 ? Math.round(ratio * 45) : 0;
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: 'downloading',
            httpStatus,
            bytesReceived: loadedBytes,
          });
          emitProgress({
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
            stage: formatDownloadStageText(loadedBytes, totalBytes),
          });
        },
      });
    } catch (err) {
      if (fileTotalTimer !== null) clearTimeout(fileTotalTimer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
      if (isAbortError(err)) {
        if (fileTotalTimedOut && !signal?.aborted) {
          const timedOutPhaseSnapshot = currentFilePhase as HostedDiagnosticPhase;
          const timeoutMsg = formatStoppedPhaseMessage(lang.name, file, timedOutPhaseSnapshot);
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: 'failed',
            lastError: timeoutMsg,
          });
          failedFiles.push({
            languageCode: lang.code,
            file,
            error: timeoutMsg,
            kind: timedOutPhaseSnapshot === 'checking' ? 'verification' : 'network',
          });
          continue;
        }
        updateHostedFileDiagnostic(lang.code, file, {
          lastStatus: 'cancelled',
          lastError: 'Cancelled',
        });
        throw err;
      }
      const errMsg = err instanceof Error ? err.message : FRIENDLY_SERVER_ERROR;
      const errKind = err instanceof HostedFileError ? err.kind : 'network';
      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'failed',
        httpStatus: err instanceof HostedFileError ? err.httpStatus : undefined,
        bytesReceived: err instanceof HostedFileError ? (err.bytesReceived ?? 0) : 0,
        computedSha256: err instanceof HostedFileError ? err.computedSha256 : undefined,
        phaseSecondsPatch: err instanceof HostedFileError ? err.phaseSeconds : undefined,
        lastError:
          err instanceof HostedFileError && err.httpStatus && errMsg === FRIENDLY_SERVER_ERROR
            ? `HTTP ${err.httpStatus}: ${errMsg}`
            : errMsg,
      });
      failedFiles.push({
        languageCode: lang.code,
        file,
        error: errMsg,
        kind: errKind,
      });
      continue;
    }

    if (signal?.aborted) {
      if (fileTotalTimer !== null) clearTimeout(fileTotalTimer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
      throw new DOMException('Download cancelled', 'AbortError');
    }

    currentFilePhase = 'importing';
    updateHostedFileDiagnostic(lang.code, file, {
      lastStatus: 'importing',
      httpStatus: downloaded.httpStatus,
      bytesReceived: downloaded.bytes.byteLength,
      computedSha256: downloaded.actualSha256,
      phaseSecondsPatch: {
        downloading: roundSeconds(downloaded.downloadMs),
        checking: roundSeconds(downloaded.checkMs),
      },
      lastError: undefined,
    });

    // Import verified bytes into IndexedDB
    const importStartedAt = Date.now();
    let savingStartedAt = 0;
    try {
      const fileName = extractFileNameFromUrl(
        downloaded.resolvedUrl,
        `${lang.code}-${file.kind}.csv`
      );
      const uniqueImportId = `hosted-${lang.code}-${file.id}-${Date.now()}-${idx}`;
      let createdImportId = uniqueImportId;
      let executionThread: 'worker' | 'main-thread' | undefined = undefined;
      let rowsImported = 0;

      if (
        file.kind === 'dictionary' ||
        file.kind === 'frequency' ||
        file.kind === 'forms' ||
        file.kind === 'kanji-levels'
      ) {
        emitProgress(
          {
            languageCode: lang.code,
            fileId: file.id,
            fileLabel,
            fileKind: file.kind,
            fileIndex: idx + 1,
            totalFiles: selectedFiles.length,
            filePercent: 45,
            overallPercent: Math.round(baseSliceStart + sliceSpan * 0.45),
            loadedBytes: downloaded.bytes.byteLength,
            totalBytes: downloaded.bytes.byteLength,
            stage: 'Importing entries...',
          },
          true
        );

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
            format: file.format,
            fileUrl: downloaded.resolvedUrl,
            description: fileLabel,
            version: manifest.version,
            signal: fileController.signal,
            skipInstalledPackUpdate: true,
            workerStartupTimeoutMs: effectiveTimeouts.workerStartupTimeoutMs,
            importNoProgressTimeoutMs: effectiveTimeouts.importNoProgressTimeoutMs,
            onProgress: (pct, stage, meta) => {
              const phase = meta?.phase || 'importing';
              currentFilePhase = phase;
              if (phase === 'saving' && savingStartedAt === 0) {
                savingStartedAt = Date.now();
                updateHostedFileDiagnostic(lang.code, file, {
                  lastStatus: 'saving',
                  phaseSecondsPatch: {
                    importing: roundSeconds(savingStartedAt - importStartedAt),
                  },
                });
              }
              const filePct =
                phase === 'saving'
                  ? Math.max(92, Math.min(99, 45 + Math.round((pct / 100) * 54)))
                  : Math.min(92, 45 + Math.round((pct / 100) * 47));
              emitProgress(
                {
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
                  stage: stage || (phase === 'saving' ? 'Saving' : 'Importing entries...'),
                },
                phase === 'saving'
              );
            },
          }
        );
        createdImportId = importRes.importId;
        executionThread = importRes.executionThread;
        rowsImported = importRes.importedCount;
      } else {
        // kind === 'credits'
        currentFilePhase = 'saving';
        savingStartedAt = Date.now();
        updateHostedFileDiagnostic(lang.code, file, { lastStatus: 'saving' });
        emitProgress(
          {
            languageCode: lang.code,
            fileId: file.id,
            fileLabel,
            fileKind: file.kind,
            fileIndex: idx + 1,
            totalFiles: selectedFiles.length,
            filePercent: 95,
            overallPercent: Math.round(baseSliceStart + sliceSpan * 0.95),
            loadedBytes: downloaded.bytes.byteLength,
            totalBytes: downloaded.bytes.byteLength,
            stage: 'Saving',
          },
          true
        );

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
          durationMs: Math.max(1, now - fileStartedAt),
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

      if (savingStartedAt === 0) {
        savingStartedAt = Date.now();
      }
      const importElapsedMs = Math.max(0, savingStartedAt - importStartedAt);

      // Safely remove superseded hosted imports (same hostedFileId or explicit replaces / variant switch)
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
          imp.kind === 'dictionary' &&
          ((file.variant === 'full' && imp.variant === 'common') ||
            (file.variant === 'common' && imp.variant === 'full'))
        ) {
          return true;
        }
        return false;
      });

      for (const oldImp of superseded) {
        await deleteImportInBatches(oldImp.importId);
        replacedImportIds.push(oldImp.importId);
      }

      const savingElapsedMs = Math.max(1, Date.now() - savingStartedAt);
      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'ok',
        executionThread,
        rowsImported,
        phaseSecondsPatch: {
          importing: roundSeconds(importElapsedMs),
          saving: roundSeconds(savingElapsedMs),
        },
        lastError: undefined,
      });

      installedFiles.push(file);
      totalBytesInstalled += downloaded.bytes.byteLength;

      emitProgress(
        {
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
          stage: 'Saving',
        },
        true
      );
    } catch (err) {
      if (isAbortError(err)) {
        if (fileTotalTimedOut && !signal?.aborted) {
          const timeoutMsg = formatStoppedPhaseMessage(lang.name, file, currentFilePhase);
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: 'failed',
            phaseSecondsPatch: {
              [currentFilePhase === 'saving' ? 'saving' : 'importing']: roundSeconds(
                Math.max(1, Date.now() - importStartedAt)
              ),
            },
            lastError: timeoutMsg,
          });
          failedFiles.push({
            languageCode: lang.code,
            file,
            error: timeoutMsg,
            kind: 'import',
          });
          continue;
        }
        updateHostedFileDiagnostic(lang.code, file, {
          lastStatus: 'cancelled',
          lastError: 'Cancelled',
        });
        throw err;
      }
      const isTimeout = err instanceof ImportPhaseTimeoutError;
      const errMsg = isTimeout
        ? formatStoppedPhaseMessage(lang.name, file, err.phase)
        : err instanceof Error
        ? err.message
        : `Failed to import ${fileLabel}.`;
      const failPhase: HostedDiagnosticPhase = isTimeout ? err.phase : 'importing';
      const elapsedSinceImport = Math.max(1, Date.now() - importStartedAt);
      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'failed',
        phaseSecondsPatch: {
          [failPhase]: roundSeconds(elapsedSinceImport),
        },
        lastError: errMsg,
      });
      failedFiles.push({
        languageCode: lang.code,
        file,
        error: errMsg,
        kind: 'import',
      });
    } finally {
      if (fileTotalTimer !== null) clearTimeout(fileTotalTimer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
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
    timeouts?: HostedWatchdogTimeouts;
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
    timeouts: options?.timeouts,
    onProgress: options?.onProgress,
  });
}

/**
 * Installs the smaller common-words dictionary variant for an already-installed language,
 * replacing the complete dictionary cleanly.
 */
export async function installCommonHostedDictionary(
  lang: HostedCatalogLanguage,
  manifest: HostedCatalogManifest,
  manifestUrl: string,
  options?: {
    signal?: AbortSignal;
    timeouts?: HostedWatchdogTimeouts;
    onProgress?: (progress: HostedFileDownloadProgress) => void;
  }
): Promise<HostedLanguageInstallResult> {
  const commonFile = lang.files.find(
    (f) => f.kind === 'dictionary' && f.variant === 'common'
  );
  if (!commonFile) {
    throw new Error(`No common-words dictionary found for ${lang.name}.`);
  }
  return downloadHostedLanguageFiles(lang, manifest, manifestUrl, {
    filesToInstall: [commonFile],
    signal: options?.signal,
    timeouts: options?.timeouts,
    onProgress: options?.onProgress,
  });
}

/**
 * Explicitly removes ONLY manually imported dictionary files for a language
 * (e.g. when the user confirms replacing own imports with the hosted dictionary).
 */
export async function removeManualDictionaryImports(
  languageCode: string
): Promise<number> {
  const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
  const manualDicts = imports.filter(
    (imp) => imp.sourceTag !== 'hosted' && imp.kind === 'dictionary'
  );
  for (const imp of manualDicts) {
    await deleteImportInBatches(imp.importId);
  }
  await syncInstalledPackRecordFromImports(languageCode);
  return manualDicts.length;
}

/**
 * Developer utility: downloads and verifies all files for a single language WITHOUT importing
 * into IndexedDB dictionary/frequency/forms tables, updating per-file diagnostics and returning results.
 */
export async function testHostedLanguageFiles(
  lang: HostedCatalogLanguage,
  manifestUrl: string,
  options?: {
    filesToTest?: HostedCatalogFile[];
    signal?: AbortSignal;
    timeouts?: HostedWatchdogTimeouts;
    onFileChecked?: (index: number, total: number, row: HostedFileCheckResult) => void;
  }
): Promise<HostedFileCheckResult[]> {
  const targets = (options?.filesToTest ?? lang.files)
    .slice()
    .sort((a, b) => fileInstallOrder(a.kind) - fileInstallOrder(b.kind));
  const results: HostedFileCheckResult[] = [];

  for (let i = 0; i < targets.length; i++) {
    throwIfAborted(options?.signal);
    const file = targets[i];
    const resolvedUrl = resolveHostedFileUrl(file.url, manifestUrl);
    const label = file.label || `${lang.name} (${file.kind})`;
    const effectiveTimeouts = getHostedFileTimeoutDefaults(
      lang.code,
      file,
      options?.timeouts
    );

    updateHostedFileDiagnostic(lang.code, file, {
      lastStatus: 'downloading',
      httpStatus: undefined,
      bytesReceived: 0,
      expectedBytes: file.sizeBytes,
      expectedSha256: file.sha256,
      computedSha256: undefined,
      phaseSeconds: {},
      rowsImported: undefined,
      lastError: undefined,
    });

    let row: HostedFileCheckResult;
    try {
      const downloaded = await downloadAndVerifyHostedFile(file, manifestUrl, {
        langName: lang.name,
        signal: options?.signal,
        timeouts: effectiveTimeouts,
        onPhaseChange: (phase, info) => {
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: phase,
            httpStatus: info?.httpStatus,
            bytesReceived: info?.bytesReceived ?? 0,
          });
        },
        onByteProgress: (loadedBytes, _totalBytes, httpStatus) => {
          updateHostedFileDiagnostic(lang.code, file, {
            lastStatus: 'downloading',
            httpStatus,
            bytesReceived: loadedBytes,
          });
        },
      });

      const phaseSeconds: Partial<Record<HostedDiagnosticPhase, number>> = {
        downloading: roundSeconds(downloaded.downloadMs),
        checking: roundSeconds(downloaded.checkMs),
      };
      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'ok',
        httpStatus: downloaded.httpStatus,
        bytesReceived: downloaded.bytes.byteLength,
        computedSha256: downloaded.actualSha256,
        phaseSeconds,
        lastError: undefined,
      });

      row = {
        languageCode: lang.code,
        languageName: lang.name,
        fileId: file.id,
        kind: file.kind,
        variant: file.variant,
        label,
        url: downloaded.resolvedUrl,
        expectedBytes: file.sizeBytes,
        actualBytes: downloaded.bytes.byteLength,
        expectedSha256: file.sha256,
        actualSha256: downloaded.actualSha256,
        httpStatus: downloaded.httpStatus,
        ok: true,
        phaseSeconds,
      };
    } catch (err) {
      if (isAbortError(err)) {
        updateHostedFileDiagnostic(lang.code, file, {
          lastStatus: 'cancelled',
          lastError: 'Cancelled',
        });
        throw err;
      }
      const errMsg = err instanceof Error ? err.message : FRIENDLY_SERVER_ERROR;
      const httpStatus = err instanceof HostedFileError ? err.httpStatus : undefined;
      const bytesReceived = err instanceof HostedFileError ? err.bytesReceived : undefined;
      const computedSha256 = err instanceof HostedFileError ? err.computedSha256 : undefined;
      const phaseSeconds = err instanceof HostedFileError ? err.phaseSeconds : undefined;

      updateHostedFileDiagnostic(lang.code, file, {
        lastStatus: 'failed',
        httpStatus,
        bytesReceived: bytesReceived ?? 0,
        computedSha256,
        phaseSecondsPatch: phaseSeconds,
        lastError:
          httpStatus && errMsg === FRIENDLY_SERVER_ERROR
            ? `HTTP ${httpStatus}: ${errMsg}`
            : errMsg,
      });

      row = {
        languageCode: lang.code,
        languageName: lang.name,
        fileId: file.id,
        kind: file.kind,
        variant: file.variant,
        label,
        url: resolvedUrl,
        expectedBytes: file.sizeBytes,
        actualBytes: bytesReceived,
        expectedSha256: file.sha256,
        actualSha256: computedSha256,
        httpStatus,
        ok: false,
        error:
          httpStatus && errMsg === FRIENDLY_SERVER_ERROR
            ? `HTTP ${httpStatus}: ${errMsg}`
            : errMsg,
        phaseSeconds,
      };
    }

    results.push(row);
    options?.onFileChecked?.(i + 1, targets.length, row);
  }

  return results;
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
    timeouts?: HostedWatchdogTimeouts;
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
      overallPercent: Math.round(basePct),
      stage: `Downloading ${lang.name} (${i + 1} of ${languages.length})...`,
    });

    const res = await downloadHostedLanguageFiles(lang, manifest, manifestUrl, {
      signal,
      timeouts: options?.timeouts,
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
