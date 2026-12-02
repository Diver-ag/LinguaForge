import React, { useState, useEffect, useCallback, useRef } from 'react';
import { getAllLanguagePacks, getLanguagePack } from '../../packs/registry';
import { formatPackBytes } from '../../core/languagePack';
import {
  db,
  type ImportRecord,
  type InstalledLanguagePackRecord,
} from '../../db/db';
import { useAppStore } from '../../store/useAppStore';
import {
  DEFAULT_PACK_MANIFEST_URL,
  checkPackUpdateAvailable,
  clearLanguagePackCache,
  fetchCloudPackManifest,
  getImportWorkerStatus,
  getInstalledPacksMap,
  importCustomLanguageFile,
  installLanguagePack,
  isAbortError,
  removeLanguagePack,
  subscribeImportWorkerStatus,
  type CloudPackManifest,
  type ImportWorkerStatus,
  type PackInstallProgress,
} from '../../core/packManager';
import {
  BUNDLED_PACK_CATEGORY_LABELS,
  findManualDuplicateForPack,
  getEffectiveBundledPacks,
  getInstalledBundledPacksMap,
  installAllIncludedPacksForLanguage,
  isFullDictionaryInstalledForLanguage,
  retryFailedBundledPacks,
  type BundledPackDefinition,
  type BundledPackFailure,
  type BundledPackSkipped,
  type InstalledBundledPackStatus,
  type LanguageBundleInstallProgress,
} from '../../core/bundledPacks';
import {
  DEFAULT_HOSTED_MANIFEST_URL,
  MIN_DICTIONARY_ENTRIES_FOR_INSTALLED,
  checkAllHostedManifestFiles,
  computeHostedLanguageStatus,
  downloadHostedLanguageFiles,
  fetchHostedCatalogManifest,
  getCachedHostedManifest,
  getHostedFileDiagnostics,
  installCompleteHostedDictionary,
  removeHostedLanguagePack,
  resolveHostedFileUrl,
  subscribeHostedFileDiagnostics,
  testHostedLanguageFiles,
  type HostedCatalogFile,
  type HostedCatalogLanguage,
  type HostedCatalogManifest,
  type HostedFileCheckResult,
  type HostedFileDiagnostic,
  type HostedFileDownloadProgress,
  type HostedFileFailure,
  type HostedLanguageDeviceStatus,
} from '../../core/hostedCatalog';
import { DeveloperPackRegistryPanel } from './DeveloperPackRegistryPanel';
import {
  CheckCircle2,
  DownloadCloud,
  Trash2,
  X,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  Upload,
  AlertCircle,
  Loader2,
  ArrowLeftRight,
  MoreVertical,
  ShieldCheck,
  ExternalLink,
  HardDrive,
} from 'lucide-react';

export interface LanguagePackManagerGridProps {
  developerMode: boolean;
  onPacksChanged?: () => void;
  compact?: boolean;
}

const SHORT_CATEGORY_NAMES: Record<string, string> = {
  'core-dict': 'Core Dict',
  'common-dict': 'Common Dict',
  'kanji-levels': 'Kanji Levels',
  examples: 'Examples',
  frequency: 'Frequency',
};

export const LanguagePackManagerGrid: React.FC<LanguagePackManagerGridProps> = ({
  developerMode,
  onPacksChanged,
  compact = false,
}) => {
  const { activeLanguageId, setActiveLanguage, refreshInstalledLanguages } = useAppStore();
  const allPacks = getAllLanguagePacks();
  const japanesePack = getLanguagePack('ja');

  // Japanese & legacy pack states
  const [installedMap, setInstalledMap] = useState<Record<string, InstalledLanguagePackRecord>>({});
  const [importsByLang, setImportsByLang] = useState<Record<string, ImportRecord[]>>({});
  const [bundledPacks, setBundledPacks] = useState<BundledPackDefinition[]>([]);
  const [removedDefaultIds, setRemovedDefaultIds] = useState<string[]>([]);
  const [installedBundlesMap, setInstalledBundlesMap] = useState<
    Record<string, InstalledBundledPackStatus>
  >({});
  const [coveredPackIds, setCoveredPackIds] = useState<Set<string>>(new Set());
  const [manifestData, setManifestData] = useState<CloudPackManifest | null>(null);

  // Hosted catalog state
  const [hostedManifest, setHostedManifest] = useState<HostedCatalogManifest | null>(null);
  const [hostedManifestUrl, setHostedManifestUrl] = useState<string>(DEFAULT_HOSTED_MANIFEST_URL);
  const [hostedFromCache, setHostedFromCache] = useState<boolean>(false);
  const [hostedManifestError, setHostedManifestError] = useState<string | null>(null);
  const [hostedStatusByCode, setHostedStatusByCode] = useState<
    Record<string, HostedLanguageDeviceStatus>
  >({});
  const [selectedHostedCodes, setSelectedHostedCodes] = useState<Set<string>>(new Set());
  const [storageEstimate, setStorageEstimate] = useState<{
    usage: number;
    quota: number;
    free: number;
  } | null>(null);

  const [isLoading, setIsLoading] = useState(true);

  // Japanese single / bundle progress & errors
  const [progressByLang, setProgressByLang] = useState<Record<string, PackInstallProgress | null>>({});
  const [bundleProgressByLang, setBundleProgressByLang] = useState<
    Record<string, LanguageBundleInstallProgress | null>
  >({});
  const [errorByLang, setErrorByLang] = useState<Record<string, string | null>>({});
  const [failedPacksByLang, setFailedPacksByLang] = useState<Record<string, BundledPackFailure[]>>({});
  const [langNoticesByLang, setLangNoticesByLang] = useState<
    Record<string, { skipped: BundledPackSkipped[]; warnings: string[] }>
  >({});
  const [confirmRemoveLang, setConfirmRemoveLang] = useState<string | null>(null);
  const [removingLang, setRemovingLang] = useState<string | null>(null);
  const abortControllersRef = useRef<Record<string, AbortController>>({});

  // Hosted download progress, independent queue, per-file failures, menu & remove confirmation
  interface HostedJobRequest {
    code: string;
    lang: HostedCatalogLanguage;
    filesOverride?: HostedCatalogFile[];
    mode: 'default' | 'complete' | 'retry';
  }

  const [hostedProgressByCode, setHostedProgressByCode] = useState<
    Record<string, HostedFileDownloadProgress | null>
  >({});
  const [queuedHostedJobs, setQueuedHostedJobs] = useState<HostedJobRequest[]>([]);
  const [hostedFailuresByCode, setHostedFailuresByCode] = useState<
    Record<string, HostedFileFailure[]>
  >({});
  const [hostedBatchNotice, setHostedBatchNotice] = useState<string | null>(null);
  const [openMenuCode, setOpenMenuCode] = useState<string | null>(null);
  const [confirmRemoveHostedCode, setConfirmRemoveHostedCode] = useState<string | null>(null);
  const [includeManualOnRemove, setIncludeManualOnRemove] = useState<boolean>(false);
  const [removingHostedCode, setRemovingHostedCode] = useState<string | null>(null);
  const hostedAbortRef = useRef<Record<string, AbortController>>({});
  const activeHostedJobRef = useRef<{ code: string; token: number } | null>(null);
  const queuedHostedJobsRef = useRef<HostedJobRequest[]>([]);
  const jobTokenCounterRef = useRef<number>(0);
  const hostedManifestRef = useRef<HostedCatalogManifest | null>(null);
  const hostedManifestUrlRef = useRef<string>(DEFAULT_HOSTED_MANIFEST_URL);

  // Worker health & per-file diagnostics (Developer Options)
  const [importWorkerStatus, setImportWorkerStatus] = useState<ImportWorkerStatus>(() =>
    getImportWorkerStatus()
  );
  const [hostedFileDiagnostics, setHostedFileDiagnostics] = useState<
    Record<string, HostedFileDiagnostic>
  >(() => getHostedFileDiagnostics());
  const [testingLangCode, setTestingLangCode] = useState<string | null>(null);
  const [langTestResultsByCode, setLangTestResultsByCode] = useState<
    Record<string, HostedFileCheckResult[]>
  >({});
  const testLangAbortRef = useRef<Record<string, AbortController>>({});

  // Developer drawer & verification panel state
  const [expandedDevLang, setExpandedDevLang] = useState<Record<string, boolean>>({});
  const [devEntryCounts, setDevEntryCounts] = useState<Record<string, number>>({});
  const [devStatusMsg, setDevStatusMsg] = useState<Record<string, string | null>>({});
  const [overwriteManualImports, setOverwriteManualImports] = useState(false);

  const [isCheckingHostedFiles, setIsCheckingHostedFiles] = useState(false);
  const [checkHostedProgress, setCheckHostedProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [hostedFileChecks, setHostedFileChecks] = useState<HostedFileCheckResult[] | null>(null);
  const checkHostedAbortRef = useRef<AbortController | null>(null);

  const refreshStorageEstimate = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      try {
        const est = await navigator.storage.estimate();
        const quota = typeof est.quota === 'number' ? est.quota : 0;
        const usage = typeof est.usage === 'number' ? est.usage : 0;
        if (quota > 0) {
          setStorageEstimate({
            usage,
            quota,
            free: Math.max(0, quota - usage),
          });
        }
      } catch {
        // Ignore storage estimate unavailability
      }
    }
  }, []);

  const refreshHostedStatuses = useCallback(async (manifest: HostedCatalogManifest | null) => {
    if (!manifest) {
      setHostedStatusByCode({});
      return;
    }
    const allImports = await db.imports.toArray().catch(() => [] as ImportRecord[]);
    const byLang: Record<string, ImportRecord[]> = {};
    for (const imp of allImports) {
      if (!byLang[imp.languageCode]) byLang[imp.languageCode] = [];
      byLang[imp.languageCode].push(imp);
    }

    const statuses: Record<string, HostedLanguageDeviceStatus> = {};
    await Promise.all(
      manifest.languages
        .filter((l) => l.code !== 'ja')
        .map(async (lang) => {
          statuses[lang.code] = await computeHostedLanguageStatus(
            lang,
            byLang[lang.code] || []
          );
        })
    );
    setHostedStatusByCode(statuses);
  }, []);

  const loadPackStates = useCallback(
    async (fetchRemoteManifest = false) => {
      try {
        const [map, allImports, effectiveBundle, installedBundles, cachedHosted] =
          await Promise.all([
            getInstalledPacksMap(),
            db.imports.toArray().catch(() => [] as ImportRecord[]),
            getEffectiveBundledPacks({ skipRemoteManifest: !fetchRemoteManifest }),
            getInstalledBundledPacksMap(),
            getCachedHostedManifest(),
          ]);

        setInstalledMap(map);
        setBundledPacks(effectiveBundle.packs);
        setRemovedDefaultIds(effectiveBundle.removedDefaultIds);
        setInstalledBundlesMap(installedBundles);

        const groupedImports: Record<string, ImportRecord[]> = {};
        for (const imp of allImports) {
          if (!groupedImports[imp.languageCode]) groupedImports[imp.languageCode] = [];
          groupedImports[imp.languageCode].push(imp);
        }
        setImportsByLang(groupedImports);

        if (cachedHosted?.manifest && !fetchRemoteManifest) {
          setHostedManifest(cachedHosted.manifest);
          setHostedManifestUrl(cachedHosted.manifestUrl);
          await refreshHostedStatuses(cachedHosted.manifest);
        }

        // Compute Japanese bundled pack coverage
        const covered = new Set<string>();
        const fullDictByLang: Record<string, boolean> = {};
        const bundleLangIds = Array.from(
          new Set(effectiveBundle.packs.map((bp) => bp.languageId))
        );
        await Promise.all(
          bundleLangIds.map(async (langId) => {
            const res = await isFullDictionaryInstalledForLanguage(langId).catch(() => ({
              installed: false,
            }));
            fullDictByLang[langId] = res.installed;
          })
        );
        await Promise.all(
          effectiveBundle.packs.map(async (bp) => {
            if (installedBundles[bp.id]) {
              covered.add(bp.id);
              return;
            }
            if (bp.category === 'common-dict' && fullDictByLang[bp.languageId]) {
              covered.add(bp.id);
              return;
            }
            const manualDup = await findManualDuplicateForPack(bp).catch(() => null);
            if (manualDup) {
              covered.add(bp.id);
            }
          })
        );
        setCoveredPackIds(covered);

        if (developerMode) {
          const counts: Record<string, number> = {};
          for (const p of getAllLanguagePacks()) {
            counts[p.id] = await db.jmdictEntries
              .where('languageCode')
              .equals(p.id)
              .filter((r) => !r.kinds?.includes('sentences'))
              .count()
              .catch(() => 0);
          }
          setDevEntryCounts(counts);
        }

        if (fetchRemoteManifest) {
          const [jaRemote, hostedRes] = await Promise.all([
            fetchCloudPackManifest(DEFAULT_PACK_MANIFEST_URL).catch(() => null),
            fetchHostedCatalogManifest().catch(() => null),
          ]);
          if (jaRemote) {
            setManifestData(jaRemote);
          }
          if (hostedRes) {
            setHostedManifest(hostedRes.manifest);
            hostedManifestRef.current = hostedRes.manifest;
            setHostedManifestUrl(hostedRes.manifestUrl);
            hostedManifestUrlRef.current = hostedRes.manifestUrl;
            setHostedFromCache(hostedRes.fromCache);
            setHostedManifestError(hostedRes.error || null);
            await refreshHostedStatuses(hostedRes.manifest);
            if (hostedRes.manifest && !hostedRes.fromCache) {
              onPacksChanged?.();
            }
          }
        } else if (hostedManifestRef.current) {
          await refreshHostedStatuses(hostedManifestRef.current);
        }

        await refreshStorageEstimate();
      } catch (err) {
        console.warn('Failed to load language pack states:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [developerMode, onPacksChanged, refreshHostedStatuses, refreshStorageEstimate]
  );

  useEffect(() => {
    hostedManifestRef.current = hostedManifest;
  }, [hostedManifest]);

  useEffect(() => {
    hostedManifestUrlRef.current = hostedManifestUrl;
  }, [hostedManifestUrl]);

  useEffect(() => {
    const unsubWorker = subscribeImportWorkerStatus(setImportWorkerStatus);
    const unsubDiag = subscribeHostedFileDiagnostics(setHostedFileDiagnostics);
    loadPackStates(!compact);
    return () => {
      unsubWorker();
      unsubDiag();
      Object.values(abortControllersRef.current).forEach((ctrl) => ctrl.abort());
      Object.values(hostedAbortRef.current).forEach((ctrl) => ctrl.abort());
      Object.values(testLangAbortRef.current).forEach((ctrl) => ctrl.abort());
      checkHostedAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh entry counts when developerMode toggles on
  useEffect(() => {
    if (developerMode) {
      loadPackStates(false);
    }
  }, [developerMode, loadPackStates]);

  // Close dropdown menu on outside click
  useEffect(() => {
    if (!openMenuCode) return;
    const handleClick = () => setOpenMenuCode(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [openMenuCode]);

  // =========================================================================
  // Japanese Handlers (preserved unchanged)
  // =========================================================================

  const handleDownloadOrUpdateJa = async (
    mode: 'cloud-strict' | 'starter' = 'cloud-strict'
  ) => {
    const langId = 'ja';
    const existingCtrl = abortControllersRef.current[langId];
    if (existingCtrl) existingCtrl.abort();

    const controller = new AbortController();
    abortControllersRef.current[langId] = controller;

    setErrorByLang((prev) => ({ ...prev, [langId]: null }));
    setProgressByLang((prev) => ({
      ...prev,
      [langId]: {
        percent: 4,
        stage: mode === 'starter' ? 'Installing offline starter...' : 'Starting cloud download...',
      },
    }));

    try {
      await installLanguagePack(langId, {
        signal: controller.signal,
        mode,
        onProgress: (prog) => {
          setProgressByLang((prev) => ({ ...prev, [langId]: prog }));
        },
      });

      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
      setProgressByLang((prev) => ({ ...prev, [langId]: null }));
    } catch (err: any) {
      setProgressByLang((prev) => ({ ...prev, [langId]: null }));
      if (!isAbortError(err)) {
        setErrorByLang((prev) => ({
          ...prev,
          [langId]: err?.message || 'Download failed. Please retry.',
        }));
      }
    } finally {
      delete abortControllersRef.current[langId];
    }
  };

  const handleInstallJapaneseBundle = async (
    mode: 'auto' | 'cloud-strict' | 'starter' = 'auto',
    overwriteOverride?: boolean
  ) => {
    const langId = 'ja';
    const existingCtrl = abortControllersRef.current[langId];
    if (existingCtrl) existingCtrl.abort();

    const controller = new AbortController();
    abortControllersRef.current[langId] = controller;

    const langBundles = bundledPacks.filter((p) => p.languageId === langId);
    const firstPack = langBundles[0];
    setErrorByLang((prev) => ({ ...prev, [langId]: null }));
    setFailedPacksByLang((prev) => ({ ...prev, [langId]: [] }));
    if (firstPack) {
      setBundleProgressByLang((prev) => ({
        ...prev,
        [langId]: {
          languageId: langId,
          currentIndex: 1,
          totalCount: langBundles.length,
          currentPack: firstPack,
          percent: 4,
          stage: `Installing 1 of ${langBundles.length}: ${firstPack.title}...`,
        },
      }));
    }

    try {
      const res = await installAllIncludedPacksForLanguage(langId, {
        signal: controller.signal,
        mode,
        overwriteManualImports: overwriteOverride ?? overwriteManualImports,
        onProgress: (prog) => {
          setBundleProgressByLang((prev) => ({ ...prev, [langId]: prog }));
        },
      });

      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
      setBundleProgressByLang((prev) => ({ ...prev, [langId]: null }));

      setFailedPacksByLang((prev) => ({ ...prev, [langId]: res.failedPacks }));
      setLangNoticesByLang((prev) => ({
        ...prev,
        [langId]: { skipped: res.skippedPacks, warnings: res.warnings },
      }));

      if (res.failedPacks.length > 0) {
        const okCount = res.installedCount + res.skippedPacks.length;
        setErrorByLang((prev) => ({
          ...prev,
          [langId]: `${okCount} of ${res.totalPacks} installed. ${res.failedPacks.length} failed: ${res.failedPacks
            .map((f) => f.error)
            .join(' • ')}`,
        }));
      }
    } catch (err: any) {
      setBundleProgressByLang((prev) => ({ ...prev, [langId]: null }));
      if (!isAbortError(err)) {
        setErrorByLang((prev) => ({
          ...prev,
          [langId]: err?.message || 'Bundle installation failed. Please retry.',
        }));
      }
    } finally {
      delete abortControllersRef.current[langId];
    }
  };

  const handleRetryJapaneseFailed = async () => {
    const langId = 'ja';
    const failures = failedPacksByLang[langId] || [];
    if (failures.length === 0) {
      await handleInstallJapaneseBundle('auto');
      return;
    }

    const existingCtrl = abortControllersRef.current[langId];
    if (existingCtrl) existingCtrl.abort();
    const controller = new AbortController();
    abortControllersRef.current[langId] = controller;

    setErrorByLang((prev) => ({ ...prev, [langId]: null }));
    setBundleProgressByLang((prev) => ({
      ...prev,
      [langId]: {
        languageId: langId,
        currentIndex: 1,
        totalCount: failures.length,
        currentPack: failures[0].pack,
        percent: 5,
        stage: `Retrying 1 of ${failures.length}: ${failures[0].pack.title}...`,
      },
    }));

    try {
      const res = await retryFailedBundledPacks(failures, {
        signal: controller.signal,
        mode: 'auto',
        overwriteManualImports,
        onProgress: ({ completed, total, currentTitle }) => {
          setBundleProgressByLang((prev) => ({
            ...prev,
            [langId]: {
              languageId: langId,
              currentIndex: Math.min(total, completed + 1),
              totalCount: total,
              currentPack: failures[Math.min(failures.length - 1, completed)].pack,
              percent: Math.max(5, Math.round((completed / Math.max(1, total)) * 100)),
              stage: `Retrying ${Math.min(total, completed + 1)} of ${total}: ${currentTitle}...`,
            },
          }));
        },
      });

      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
      setBundleProgressByLang((prev) => ({ ...prev, [langId]: null }));
      setFailedPacksByLang((prev) => ({ ...prev, [langId]: res.failedPacks }));

      if (res.failedPacks.length > 0) {
        setErrorByLang((prev) => ({
          ...prev,
          [langId]: `${res.summaryText} (${res.failedPacks.map((f) => f.error).join(' • ')})`,
        }));
      }
    } catch (err: any) {
      setBundleProgressByLang((prev) => ({ ...prev, [langId]: null }));
      if (!isAbortError(err)) {
        setErrorByLang((prev) => ({
          ...prev,
          [langId]: err?.message || 'Retry failed.',
        }));
      }
    } finally {
      delete abortControllersRef.current[langId];
    }
  };

  const handleCancelJapaneseDownload = () => {
    const ctrl = abortControllersRef.current['ja'];
    if (ctrl) {
      ctrl.abort();
      delete abortControllersRef.current['ja'];
    }
    setProgressByLang((prev) => ({ ...prev, ja: null }));
    setBundleProgressByLang((prev) => ({ ...prev, ja: null }));
  };

  const handleRemoveJapanesePack = async () => {
    const langId = 'ja';
    setRemovingLang(langId);
    setConfirmRemoveLang(null);
    setErrorByLang((prev) => ({ ...prev, [langId]: null }));
    setFailedPacksByLang((prev) => ({ ...prev, [langId]: [] }));
    setLangNoticesByLang((prev) => {
      const next = { ...prev };
      delete next[langId];
      return next;
    });
    try {
      await removeLanguagePack(langId);
      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
    } catch (err: any) {
      setErrorByLang((prev) => ({
        ...prev,
        [langId]: err?.message || 'Failed to remove language pack.',
      }));
    } finally {
      setRemovingLang(null);
    }
  };

  // =========================================================================
  // Hosted Catalog Handlers (Independent Per-Language Queue)
  // =========================================================================

  const formatInitialDownloadStage = (sizeBytes: number): string => {
    if (sizeBytes >= 100 * 1024) {
      return `Downloading 0.0 / ${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (sizeBytes > 0) {
      return `Downloading 0 B / ${formatPackBytes(sizeBytes)}`;
    }
    return 'Downloading...';
  };

  const pumpHostedQueue = useCallback(() => {
    if (activeHostedJobRef.current) return;
    const nextJob = queuedHostedJobsRef.current.shift();
    if (!nextJob) return;
    setQueuedHostedJobs([...queuedHostedJobsRef.current]);
    void startHostedJobNow(nextJob);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startHostedJobNow = async (job: HostedJobRequest) => {
    const manifest = hostedManifestRef.current;
    const manifestUrl = hostedManifestUrlRef.current;
    if (!manifest) return;

    const { lang, filesOverride, mode } = job;
    const token = ++jobTokenCounterRef.current;
    activeHostedJobRef.current = { code: lang.code, token };

    const controller = new AbortController();
    hostedAbortRef.current[lang.code] = controller;

    // Clear either all failures or just the retried file's failure
    setHostedFailuresByCode((prev) => {
      const existing = prev[lang.code] || [];
      if (!filesOverride) {
        return { ...prev, [lang.code]: [] };
      }
      const retryingIds = new Set(filesOverride.map((f) => f.id));
      return {
        ...prev,
        [lang.code]: existing.filter((f) => !retryingIds.has(f.file.id)),
      };
    });

    const targetFiles =
      filesOverride ||
      (mode === 'complete'
        ? lang.files.filter((f) => f.kind === 'dictionary' && f.variant === 'full')
        : lang.files.filter((f) => f.installByDefault));
    const firstFile = targetFiles[0];
    const initialTotalBytes = firstFile?.sizeBytes || lang.defaultDownloadBytes || 0;

    setHostedProgressByCode((prev) => ({
      ...prev,
      [lang.code]: {
        languageCode: lang.code,
        fileId: firstFile?.id || 'init',
        fileLabel: firstFile?.label || lang.name,
        fileKind: firstFile?.kind || 'dictionary',
        fileIndex: 1,
        totalFiles: Math.max(1, targetFiles.length),
        filePercent: 0,
        overallPercent: 0,
        loadedBytes: 0,
        totalBytes: initialTotalBytes,
        stage: formatInitialDownloadStage(initialTotalBytes),
      },
    }));

    try {
      const res =
        mode === 'complete'
          ? await installCompleteHostedDictionary(lang, manifest, manifestUrl, {
              signal: controller.signal,
              onProgress: (prog) => {
                if (activeHostedJobRef.current?.token !== token) return;
                setHostedProgressByCode((prev) => ({ ...prev, [lang.code]: prog }));
              },
            })
          : await downloadHostedLanguageFiles(lang, manifest, manifestUrl, {
              filesToInstall: filesOverride,
              signal: controller.signal,
              onProgress: (prog) => {
                if (activeHostedJobRef.current?.token !== token) return;
                setHostedProgressByCode((prev) => ({ ...prev, [lang.code]: prog }));
              },
            });

      if (activeHostedJobRef.current?.token !== token) return;

      setHostedProgressByCode((prev) => ({ ...prev, [lang.code]: null }));

      if (res.failedFiles.length > 0) {
        setHostedFailuresByCode((prev) => {
          const prevList = filesOverride ? prev[lang.code] || [] : [];
          const newIds = new Set(res.failedFiles.map((f) => f.file.id));
          return {
            ...prev,
            [lang.code]: [
              ...prevList.filter((f) => !newIds.has(f.file.id)),
              ...res.failedFiles,
            ],
          };
        });
      }

      setSelectedHostedCodes((prev) => {
        if (!prev.has(lang.code)) return prev;
        const next = new Set(prev);
        next.delete(lang.code);
        return next;
      });

      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
    } catch (err) {
      if (activeHostedJobRef.current?.token !== token) return;
      setHostedProgressByCode((prev) => ({ ...prev, [lang.code]: null }));
      if (!isAbortError(err)) {
        const msg =
          err instanceof Error
            ? err.message
            : "Couldn't reach the download server. Check your connection and retry.";
        if (firstFile) {
          setHostedFailuresByCode((prev) => ({
            ...prev,
            [lang.code]: [
              { languageCode: lang.code, file: firstFile, error: msg, kind: 'network' },
            ],
          }));
        }
      }
    } finally {
      if (activeHostedJobRef.current?.token === token) {
        delete hostedAbortRef.current[lang.code];
        activeHostedJobRef.current = null;
        setHostedProgressByCode((prev) => ({ ...prev, [lang.code]: null }));
        pumpHostedQueue();
      }
    }
  };

  const enqueueHostedJobs = (jobs: HostedJobRequest[]) => {
    if (!hostedManifestRef.current || jobs.length === 0) return;
    setHostedBatchNotice(null);

    for (const job of jobs) {
      // Clear errors immediately for queued/started language
      setHostedFailuresByCode((prev) => {
        const existing = prev[job.code] || [];
        if (!job.filesOverride) {
          return { ...prev, [job.code]: [] };
        }
        const retryingIds = new Set(job.filesOverride.map((f) => f.id));
        return {
          ...prev,
          [job.code]: existing.filter((f) => !retryingIds.has(f.file.id)),
        };
      });

      // Ignore if already active with same language
      if (activeHostedJobRef.current?.code === job.code) {
        continue;
      }

      const existingIdx = queuedHostedJobsRef.current.findIndex((q) => q.code === job.code);
      if (existingIdx >= 0) {
        queuedHostedJobsRef.current[existingIdx] = job;
      } else {
        queuedHostedJobsRef.current.push(job);
      }
    }

    setQueuedHostedJobs([...queuedHostedJobsRef.current]);
    pumpHostedQueue();
  };

  const handleDownloadHostedLanguage = (
    lang: HostedCatalogLanguage,
    filesOverride?: HostedCatalogFile[]
  ) => {
    enqueueHostedJobs([
      {
        code: lang.code,
        lang,
        filesOverride,
        mode: filesOverride ? 'retry' : 'default',
      },
    ]);
  };

  const handleInstallCompleteDictionary = (lang: HostedCatalogLanguage) => {
    const fullFile = lang.files.find(
      (f) => f.kind === 'dictionary' && f.variant === 'full'
    );
    if (!fullFile) return;
    enqueueHostedJobs([
      {
        code: lang.code,
        lang,
        mode: 'complete',
      },
    ]);
  };

  const handleUpdateHostedLanguage = (lang: HostedCatalogLanguage) => {
    const status = hostedStatusByCode[lang.code];
    if (!status || status.filesToUpdate.length === 0) return;
    handleDownloadHostedLanguage(lang, status.filesToUpdate);
  };

  const handleDownloadSelected = () => {
    if (!hostedManifest || selectedHostedCodes.size === 0) return;

    const targetLangs = hostedManifest.languages.filter(
      (l) => l.code !== 'ja' && selectedHostedCodes.has(l.code)
    );
    if (targetLangs.length === 0) return;

    enqueueHostedJobs(
      targetLangs.map((lang) => ({
        code: lang.code,
        lang,
        mode: 'default' as const,
      }))
    );
  };

  const handleCancelHostedLanguage = (code: string) => {
    // 1. Remove from queue if pending
    const wasQueued = queuedHostedJobsRef.current.some((q) => q.code === code);
    if (wasQueued) {
      queuedHostedJobsRef.current = queuedHostedJobsRef.current.filter((q) => q.code !== code);
      setQueuedHostedJobs([...queuedHostedJobsRef.current]);
    }

    // 2. Abort if currently active, clear state immediately, and advance queue
    if (activeHostedJobRef.current?.code === code) {
      const ctrl = hostedAbortRef.current[code];
      delete hostedAbortRef.current[code];
      activeHostedJobRef.current = null;
      ctrl?.abort();
      setHostedProgressByCode((prev) => ({ ...prev, [code]: null }));
      pumpHostedQueue();
      return;
    }

    const ctrl = hostedAbortRef.current[code];
    if (ctrl) {
      ctrl.abort();
      delete hostedAbortRef.current[code];
    }
    setHostedProgressByCode((prev) => ({ ...prev, [code]: null }));
  };

  const handleConfirmRemoveHosted = async (langCode: string) => {
    setRemovingHostedCode(langCode);
    try {
      await removeHostedLanguagePack(langCode, {
        includeManual: includeManualOnRemove,
      });

      if (activeLanguageId === langCode) {
        const remaining = await getInstalledPacksMap();
        const fallbackId =
          Object.keys(remaining).find((id) => id !== langCode) || 'ja';
        if (remaining[fallbackId] || fallbackId === 'ja') {
          await setActiveLanguage(fallbackId);
        }
      }

      setConfirmRemoveHostedCode(null);
      setIncludeManualOnRemove(false);
      await refreshInstalledLanguages();
      await loadPackStates(false);
      onPacksChanged?.();
    } finally {
      setRemovingHostedCode(null);
    }
  };

  const handleTestHostedLanguage = async (lang: HostedCatalogLanguage) => {
    const existingCtrl = testLangAbortRef.current[lang.code];
    if (existingCtrl) existingCtrl.abort();

    const controller = new AbortController();
    testLangAbortRef.current[lang.code] = controller;
    setTestingLangCode(lang.code);
    setDevStatusMsg((prev) => ({
      ...prev,
      [lang.code]: `Testing ${lang.name} files (download & SHA-256 without importing)...`,
    }));

    try {
      const results = await testHostedLanguageFiles(lang, hostedManifestUrl, {
        signal: controller.signal,
      });
      setLangTestResultsByCode((prev) => ({ ...prev, [lang.code]: results }));
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) {
        setDevStatusMsg((prev) => ({
          ...prev,
          [lang.code]: `Test passed: all ${results.length} files downloaded and verified.`,
        }));
      } else {
        setDevStatusMsg((prev) => ({
          ...prev,
          [lang.code]: `Test failed (${failed.length}/${results.length}): ${failed
            .map((f) => `${f.label}: ${f.error || 'Failed'}`)
            .join(' • ')}`,
        }));
      }
    } catch (err) {
      if (!isAbortError(err)) {
        setDevStatusMsg((prev) => ({
          ...prev,
          [lang.code]: `Test error: ${err instanceof Error ? err.message : 'Failed'}`,
        }));
      }
    } finally {
      delete testLangAbortRef.current[lang.code];
      setTestingLangCode((prev) => (prev === lang.code ? null : prev));
    }
  };

  const handleCheckHostedFiles = async () => {
    if (!hostedManifest) return;
    if (checkHostedAbortRef.current) checkHostedAbortRef.current.abort();
    const controller = new AbortController();
    checkHostedAbortRef.current = controller;

    const total = hostedManifest.languages.reduce((sum, l) => sum + l.files.length, 0);
    setIsCheckingHostedFiles(true);
    setCheckHostedProgress({ done: 0, total });
    setHostedFileChecks([]);

    try {
      const results = await checkAllHostedManifestFiles(
        hostedManifest,
        hostedManifestUrl,
        {
          signal: controller.signal,
          onFileChecked: (done, t, row) => {
            setCheckHostedProgress({ done, total: t });
            setHostedFileChecks((prev) => [...(prev || []), row]);
          },
        }
      );
      setHostedFileChecks(results);
    } catch (err) {
      if (!isAbortError(err)) {
        // Ignore unexpected abort errors cleanly
      }
    } finally {
      setIsCheckingHostedFiles(false);
      setCheckHostedProgress(null);
      checkHostedAbortRef.current = null;
    }
  };

  // Shared helpers
  const handleSwitchLanguage = async (langId: string) => {
    await setActiveLanguage(langId);
  };

  const handleCustomImport = async (
    langId: string,
    kind: 'dictionary' | 'frequency',
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDevStatusMsg((prev) => ({ ...prev, [langId]: `Importing ${file.name}...` }));
    try {
      const res = await importCustomLanguageFile(langId, file, kind);
      await loadPackStates(false);
      await refreshInstalledLanguages();
      onPacksChanged?.();
      const msg =
        kind === 'frequency'
          ? res.hasDictionary
            ? `${res.importedCount.toLocaleString()} words saved from ${file.name} (${(res.matchedCount ?? 0).toLocaleString()} match installed dictionary).`
            : `${res.importedCount.toLocaleString()} words saved from ${file.name}. Saved. These will match once a dictionary is installed.`
          : `Imported ${res.importedCount.toLocaleString()} ${kind} entries from ${file.name}.`;
      setDevStatusMsg((prev) => ({
        ...prev,
        [langId]: msg,
      }));
    } catch (err: any) {
      setDevStatusMsg((prev) => ({
        ...prev,
        [langId]: `Error: ${err?.message || 'Failed to parse file'}`,
      }));
    }
  };

  const handleClearCache = async (langId: string) => {
    await clearLanguagePackCache(langId);
    await loadPackStates(false);
    setDevStatusMsg((prev) => ({
      ...prev,
      [langId]: 'Pack asset cache cleared.',
    }));
  };

  const toggleSelectHostedCode = (code: string) => {
    setSelectedHostedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  // Compute Japanese card status ("Installed" requires a dictionary-kind import with >= 10,000 entries)
  const jaInstalled = installedMap['ja'];
  const jaImports = importsByLang['ja'] || [];
  const jaHasQualifiedDictionary = jaImports.some(
    (imp) =>
      imp.kind === 'dictionary' &&
      (imp.entryCount || 0) >= MIN_DICTIONARY_ENTRIES_FOR_INSTALLED
  );
  const jaBundledPacks = bundledPacks.filter((bp) => bp.languageId === 'ja');
  const jaInstalledSubCount = jaBundledPacks.filter(
    (bp) => Boolean(installedBundlesMap[bp.id]) || coveredPackIds.has(bp.id)
  ).length;
  const jaIsInstalled = jaHasQualifiedDictionary;
  const jaHasAnyData = jaImports.length > 0 || Boolean(jaInstalled) || jaInstalledSubCount > 0;
  const jaIsPartial = !jaIsInstalled && jaHasAnyData;
  const jaManifestItem = manifestData?.packs?.['ja'];
  const jaUpdateAvailable =
    jaIsInstalled && checkPackUpdateAvailable(jaInstalled, jaManifestItem?.version);

  const hostedLanguages = (hostedManifest?.languages || []).filter((l) => l.code !== 'ja');

  // Selected combined size & low storage check
  const selectedTotalBytes = hostedLanguages.reduce((sum, lang) => {
    if (!selectedHostedCodes.has(lang.code)) return sum;
    const st = hostedStatusByCode[lang.code];
    if (st?.isInstalled && st.filesToUpdate.length > 0) {
      return sum + st.filesToUpdate.reduce((s, f) => s + f.sizeBytes, 0);
    }
    return sum + lang.defaultDownloadBytes;
  }, 0);

  const lowStorageWarning =
    storageEstimate && selectedHostedCodes.size > 0 && storageEstimate.free < selectedTotalBytes
      ? `Low storage: ~${formatPackBytes(storageEstimate.free)} free, ${formatPackBytes(
          selectedTotalBytes
        )} required for selected languages.`
      : null;

  const installedHostedCount = hostedLanguages.filter((l) =>
    Boolean(hostedStatusByCode[l.code]?.hasQualifiedDictionary)
  ).length;
  const totalDisplayedLangs = 1 + (hostedLanguages.length > 0 ? hostedLanguages.length : allPacks.length - 1);
  const totalInstalledDisplayCount =
    (jaIsInstalled ? 1 : 0) + installedHostedCount;

  const queuedCodesSet = new Set(queuedHostedJobs.map((j) => j.code));
  const anyJaBusy = Boolean(progressByLang['ja']) || Boolean(bundleProgressByLang['ja']);

  return (
    <div className="space-y-4">
      {/* Top Action Bar for Hosted Selection & Status */}
      {!isLoading && (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-muted)]/45 p-3.5 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[var(--text-secondary)] tabular-nums flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-[var(--text)]">
                {totalInstalledDisplayCount} / {totalDisplayedLangs} languages installed
              </span>
              {hostedManifest && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Catalog v{hostedManifest.version}
                    {hostedFromCache ? ' (offline cache)' : ''}
                  </span>
                </>
              )}
              {storageEstimate && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1">
                    <HardDrive className="w-3 h-3" />
                    {formatPackBytes(storageEstimate.free)} free
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedHostedCodes.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedHostedCodes(new Set())}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-semibold text-[var(--text-secondary)] transition whitespace-nowrap"
                >
                  Clear ({selectedHostedCodes.size})
                </button>
              )}
              <button
                type="button"
                onClick={handleDownloadSelected}
                disabled={selectedHostedCodes.size === 0 || !hostedManifest}
                data-testid="download-selected-btn"
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs shrink-0 transition tabular-nums whitespace-nowrap"
              >
                <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {selectedHostedCodes.size > 0
                    ? `Download selected (${formatPackBytes(selectedTotalBytes)})`
                    : 'Download selected'}
                </span>
              </button>
            </div>
          </div>

          {lowStorageWarning && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300 font-semibold"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{lowStorageWarning}</span>
            </div>
          )}

          {hostedBatchNotice && (
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-secondary)] font-medium">
              <span>{hostedBatchNotice}</span>
              <button
                type="button"
                onClick={() => setHostedBatchNotice(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text)]"
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {hostedManifestError && !hostedManifest && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rose-700 dark:text-rose-300">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{hostedManifestError}</span>
              </span>
              <button
                type="button"
                onClick={() => loadPackStates(true)}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Language Cards Grid */}
      {isLoading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>Loading language packs...</span>
        </div>
      ) : (
        <div
          className={`grid items-start gap-3.5 ${
            compact ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
          }`}
        >
          {/* 1. Japanese Card (preserved unchanged) */}
          {(() => {
            const pack = japanesePack;
            const isActive = activeLanguageId === 'ja';
            const singleProgress = progressByLang['ja'];
            const bundleProgress = bundleProgressByLang['ja'];
            const activeProgress = bundleProgress
              ? { percent: bundleProgress.percent, stage: bundleProgress.stage }
              : singleProgress;
            const errorMsg = errorByLang['ja'];
            const langFailures = failedPacksByLang['ja'] || [];
            const langNotice = langNoticesByLang['ja'];
            const isConfirmingRemove = confirmRemoveLang === 'ja';
            const isRemoving = removingLang === 'ja';
            const devOpen = Boolean(expandedDevLang['ja']);

            const uninstalledSubCount = jaBundledPacks.length - jaInstalledSubCount;
            const categorySummary = jaBundledPacks
              .map(
                (bp) =>
                  SHORT_CATEGORY_NAMES[bp.category] ||
                  BUNDLED_PACK_CATEGORY_LABELS[bp.category]
              )
              .filter((v, idx, arr) => arr.indexOf(v) === idx)
              .join(', ');

            const byteSize =
              jaManifestItem?.sizeBytes ?? jaInstalled?.sizeBytes ?? pack.packSizeBytes;
            const displaySize =
              byteSize && byteSize > 0
                ? formatPackBytes(byteSize)
                : pack.packSizeFormatted || '15.0 MB';

            const statusText = activeProgress
              ? `Installing · ${activeProgress.percent}%`
              : jaUpdateAvailable
              ? 'Update Available'
              : jaIsPartial
              ? 'Partially installed'
              : jaIsInstalled
              ? 'Installed'
              : 'Not Installed';

            const skippedForLang = langNotice?.skipped || [];
            const manualSkippedForLang = skippedForLang.filter(
              (s) => s.reason === 'manual-duplicate'
            );

            return (
              <div
                key="ja"
                data-testid="pack-card-ja"
                className={`rounded-2xl border p-4 bg-[var(--surface)] flex flex-col justify-between gap-4 transition ${
                  isActive
                    ? 'border-indigo-500 ring-1 ring-indigo-500/25'
                    : 'border-[var(--border)]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-2xl leading-none shrink-0" aria-hidden="true">
                        {pack.flagEmoji}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-[var(--text)] truncate">
                          {pack.nativeName}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] truncate">
                          {pack.name}
                        </div>
                      </div>
                    </div>

                    {isActive && (
                      <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                        Active
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        activeProgress
                          ? 'text-indigo-600 dark:text-indigo-400'
                          : jaUpdateAvailable || jaIsPartial
                          ? 'text-amber-600 dark:text-amber-400'
                          : jaIsInstalled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {jaIsPartial && !activeProgress && !jaUpdateAvailable && (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {jaIsInstalled &&
                        !jaIsPartial &&
                        !activeProgress &&
                        !jaUpdateAvailable && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                      <span>{statusText}</span>
                    </span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">
                      ·
                    </span>
                    <span className="text-[var(--text-muted)]">{displaySize}</span>
                  </div>

                  {jaBundledPacks.length > 0 && (
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums leading-snug">
                      <span className="font-semibold text-[var(--text-secondary)]">
                        {jaBundledPacks.length} included{' '}
                        {jaBundledPacks.length === 1 ? 'pack' : 'packs'}:
                      </span>{' '}
                      {categorySummary}
                    </div>
                  )}

                  {activeProgress && (
                    <div className="space-y-1 pt-1">
                      <div className="w-full h-1.5 rounded-full bg-[var(--surface-muted)] overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 transition-all duration-150"
                          style={{
                            width: `${Math.max(4, Math.min(100, activeProgress.percent))}%`,
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] gap-2">
                        <span className="truncate">{activeProgress.stage}</span>
                        <span className="font-mono tabular-nums shrink-0">
                          {activeProgress.percent}%
                        </span>
                      </div>
                    </div>
                  )}

                  {(skippedForLang.length > 0 || (langNotice?.warnings.length || 0) > 0) && (
                    <div className="space-y-1 text-[10px]">
                      {skippedForLang.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium leading-snug">
                            Japanese is ready. Your imported data already covers the included packs.
                          </div>
                          {developerMode && (
                            <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 space-y-1">
                              <ul className="space-y-0.5 list-disc pl-3.5">
                                {skippedForLang.map((s) => (
                                  <li key={s.pack.id}>{s.details}</li>
                                ))}
                              </ul>
                              {manualSkippedForLang.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleInstallJapaneseBundle('auto', true)}
                                  className="font-bold underline"
                                >
                                  Install anyway (overwrite manual)
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      {langNotice?.warnings.map((w, idx) => (
                        <div key={idx} className="text-amber-700 dark:text-amber-300">
                          {w}
                        </div>
                      ))}
                    </div>
                  )}

                  {errorMsg && (
                    <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-700 dark:text-rose-300 space-y-2">
                      <div className="flex items-start gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="leading-snug break-words">{errorMsg}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 font-bold">
                        {langFailures.length > 0 ? (
                          <button
                            type="button"
                            onClick={handleRetryJapaneseFailed}
                            className="underline"
                          >
                            Retry Failed ({langFailures.length})
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            jaBundledPacks.length > 0
                              ? handleInstallJapaneseBundle('auto')
                              : handleDownloadOrUpdateJa('cloud-strict')
                          }
                          className="underline"
                        >
                          {langFailures.length > 0 ? 'Retry All' : 'Retry'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            jaBundledPacks.length > 0
                              ? handleInstallJapaneseBundle('starter')
                              : handleDownloadOrUpdateJa('starter')
                          }
                          className="underline text-rose-800 dark:text-rose-200"
                        >
                          Use Offline Starter
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {activeProgress ? (
                    <button
                      type="button"
                      onClick={handleCancelJapaneseDownload}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--border)] text-xs font-bold text-[var(--text)] inline-flex items-center justify-center gap-1.5 transition"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                  ) : isConfirmingRemove ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleRemoveJapanesePack}
                        disabled={isRemoving}
                        className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition"
                      >
                        Confirm Remove
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveLang(null)}
                        className="min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] text-xs font-semibold text-[var(--text-secondary)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : !jaHasAnyData ? (
                    jaBundledPacks.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => handleInstallJapaneseBundle('auto')}
                        disabled={anyJaBusy}
                        data-testid="install-all-included-ja"
                        className="w-full min-h-[40px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition active:scale-[0.99] tabular-nums"
                      >
                        <DownloadCloud className="w-4 h-4 shrink-0" />
                        <span>Install All Included Packs ({jaBundledPacks.length})</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDownloadOrUpdateJa('cloud-strict')}
                        disabled={anyJaBusy}
                        className="w-full min-h-[40px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition active:scale-[0.99]"
                      >
                        <DownloadCloud className="w-4 h-4" />
                        <span>Download Pack</span>
                      </button>
                    )
                  ) : (
                    <>
                      <div className="flex items-center gap-2">
                        {jaUpdateAvailable ? (
                          <button
                            type="button"
                            onClick={() => handleDownloadOrUpdateJa('cloud-strict')}
                            className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>Update Pack</span>
                          </button>
                        ) : isActive ? (
                          <div className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl bg-[var(--accent-subtle)] text-[var(--accent-text)] border border-indigo-500/30 text-xs font-bold inline-flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Active</span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSwitchLanguage('ja')}
                            className="flex-1 min-h-[40px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                            <span>Use this language</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setConfirmRemoveLang('ja')}
                          disabled={isRemoving}
                          aria-label="Remove Japanese pack"
                          title="Remove Japanese pack (keeps flashcards & history)"
                          className="min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] text-xs font-semibold text-[var(--text-secondary)] hover:text-rose-600 hover:border-rose-300 dark:hover:border-rose-800 inline-flex items-center justify-center gap-1 transition"
                        >
                          {isRemoving ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <>
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove</span>
                            </>
                          )}
                        </button>
                      </div>

                      {uninstalledSubCount > 0 && jaBundledPacks.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleInstallJapaneseBundle('auto')}
                          disabled={anyJaBusy}
                          data-testid="install-all-included-ja"
                          className="w-full min-h-[36px] px-3 py-1.5 rounded-xl border border-indigo-300 dark:border-indigo-700/70 bg-[var(--accent-subtle)] hover:bg-indigo-100 dark:hover:bg-indigo-950/50 text-[var(--accent-text)] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition tabular-nums"
                        >
                          <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {jaIsPartial
                              ? `Finish Installing Packs (${uninstalledSubCount} left)`
                              : `Install All Included Packs (${jaBundledPacks.length})`}
                          </span>
                        </button>
                      )}
                    </>
                  )}

                  {developerMode && (
                    <div className="pt-2 border-t border-[var(--border)]/70">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDevLang((prev) => ({ ...prev, ja: !prev.ja }))
                        }
                        className="w-full py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center justify-between"
                      >
                        <span>Advanced / Sub-packs &amp; Sources</span>
                        {devOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      {devOpen && (
                        <div className="mt-2 p-3 rounded-xl bg-[var(--surface-muted)]/70 border border-[var(--border)] space-y-2.5 text-[11px] max-h-[320px] overflow-y-auto">
                          <div className="space-y-1 text-[var(--text-secondary)]">
                            <div>
                              <span className="font-semibold text-[var(--text)]">
                                Tokenizer engine:
                              </span>{' '}
                              {pack.packTokenizerLabel || 'Kuromoji IPADIC'}
                            </div>
                            <div>
                              <span className="font-semibold text-[var(--text)]">
                                Dictionary source:
                              </span>{' '}
                              {pack.packSourceLabel || 'Bundled'}
                            </div>
                            <div className="tabular-nums">
                              <span className="font-semibold text-[var(--text)]">
                                Entry count:
                              </span>{' '}
                              {(devEntryCounts['ja'] ?? jaInstalled?.entryCount ?? 0).toLocaleString()}{' '}
                              indexed
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="font-semibold text-[var(--text)]">Installed datasets:</div>
                            {jaImports.length === 0 ? (
                              <div className="text-[10px] text-[var(--text-muted)]">
                                No datasets imported yet.
                              </div>
                            ) : (
                              jaImports.map((imp) => (
                                <div
                                  key={imp.importId}
                                  className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]"
                                >
                                  <span className="truncate">
                                    {imp.fileName} ({imp.kind})
                                  </span>
                                  <span className="font-mono shrink-0">
                                    {imp.entryCount.toLocaleString()}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>

                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <label className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--border)] text-[var(--text)] font-semibold inline-flex items-center gap-1 cursor-pointer">
                              <Upload className="w-3 h-3" />
                              <span>Import Dictionary</span>
                              <input
                                type="file"
                                accept=".json,.json.gz,.gz,.csv,.tsv,.zip,.txt"
                                onChange={(e) => handleCustomImport('ja', 'dictionary', e)}
                                className="hidden"
                              />
                            </label>
                            <label className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--border)] text-[var(--text)] font-semibold inline-flex items-center gap-1 cursor-pointer">
                              <Upload className="w-3 h-3" />
                              <span>Import Freq</span>
                              <input
                                type="file"
                                accept=".json,.json.gz,.gz,.csv,.tsv,.zip,.txt"
                                onChange={(e) => handleCustomImport('ja', 'frequency', e)}
                                className="hidden"
                              />
                            </label>
                            <button
                              type="button"
                              onClick={() => handleClearCache('ja')}
                              className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--border)] text-[var(--text-secondary)] font-semibold"
                            >
                              Clear Cache
                            </button>
                          </div>

                          {devStatusMsg['ja'] && (
                            <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium">
                              {devStatusMsg['ja']}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 2. Hosted Catalog Language Cards */}
          {hostedLanguages.map((lang) => {
            const st = hostedStatusByCode[lang.code];
            const isInstalled = Boolean(st?.hasQualifiedDictionary);
            const hasHostedInstalled = Boolean(st?.isInstalled) || (st?.hostedImports.length || 0) > 0;
            const updateAvailable = Boolean(st?.updateAvailable);
            const isActive = activeLanguageId === lang.code;
            const isChecked = selectedHostedCodes.has(lang.code);
            const langProgress = hostedProgressByCode[lang.code];
            const isQueued = queuedCodesSet.has(lang.code) && !langProgress;
            const langFailures = hostedFailuresByCode[lang.code] || [];
            const isConfirmingRemove = confirmRemoveHostedCode === lang.code;
            const isRemoving = removingHostedCode === lang.code;
            const menuOpen = openMenuCode === lang.code;
            const devOpen = Boolean(expandedDevLang[lang.code]);
            const isTestingLang = testingLangCode === lang.code;
            const langTestResults = langTestResultsByCode[lang.code];

            const badgeDisplay =
              lang.badge || getLanguagePack(lang.code).flagEmoji || lang.code.toUpperCase();
            const sizeBytesToDisplay =
              isInstalled || hasHostedInstalled
                ? st?.onDeviceBytes || lang.defaultDownloadBytes
                : lang.defaultDownloadBytes;
            const formattedSize =
              sizeBytesToDisplay > 0 ? formatPackBytes(sizeBytesToDisplay) : '—';

            return (
              <div
                key={lang.code}
                data-testid={`pack-card-${lang.code}`}
                className={`rounded-2xl border p-4 bg-[var(--surface)] flex flex-col justify-between gap-4 transition ${
                  isActive
                    ? 'border-indigo-500 ring-1 ring-indigo-500/25'
                    : 'border-[var(--border)]'
                }`}
              >
                {/* Clean Default Header: Checkbox, Badge/Flag, Native & English Name, Active */}
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelectHostedCode(lang.code)}
                        aria-label={`Select ${lang.name}`}
                        className="w-4 h-4 rounded border-[var(--border)] text-indigo-600 focus:ring-indigo-500 cursor-pointer shrink-0"
                      />
                      <span className="text-2xl leading-none shrink-0" aria-hidden="true">
                        {badgeDisplay}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-[var(--text)] truncate">
                          {lang.nativeName}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] truncate">
                          {lang.name}
                        </div>
                      </div>
                    </div>

                    {isActive && (
                      <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                        Active
                      </span>
                    )}
                  </div>

                  {/* Clean Metadata Row */}
                  <div className="flex items-center gap-1.5 text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        langProgress || isQueued
                          ? 'text-indigo-600 dark:text-indigo-400'
                          : updateAvailable || (!isInstalled && hasHostedInstalled)
                          ? 'text-amber-600 dark:text-amber-400'
                          : isInstalled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {isInstalled && !langProgress && !isQueued && !updateAvailable && (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {langProgress
                          ? langProgress.stage
                          : isQueued
                          ? 'Queued'
                          : updateAvailable
                          ? 'Update available'
                          : isInstalled
                          ? 'Installed'
                          : hasHostedInstalled
                          ? 'Partially installed'
                          : 'Not installed'}
                      </span>
                    </span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">
                      ·
                    </span>
                    <span className="text-[var(--text-muted)]">{formattedSize}</span>
                  </div>

                  {/* Honest Overall & Per-File Progress (0% until real bytes arrive) */}
                  {langProgress && (
                    <div className="space-y-1.5 pt-1">
                      <div className="w-full h-1.5 rounded-full bg-[var(--surface-muted)] overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 transition-all duration-150"
                          style={{
                            width: `${Math.max(0, Math.min(100, langProgress.overallPercent))}%`,
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] gap-2">
                        <span className="truncate">{langProgress.stage}</span>
                        <span className="font-mono tabular-nums shrink-0">
                          {langProgress.overallPercent}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] gap-2 tabular-nums">
                        <span className="truncate">
                          Step {langProgress.fileIndex} of {langProgress.totalFiles}:{' '}
                          {langProgress.fileLabel}
                        </span>
                        <span className="font-mono shrink-0">
                          {langProgress.filePercent}%
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Per-file Errors with Retry button for just the failed file */}
                  {langFailures.length > 0 && (
                    <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 space-y-2 text-[11px] text-rose-700 dark:text-rose-300">
                      {langFailures.map((failure) => (
                        <div
                          key={failure.file.id}
                          className="flex items-start justify-between gap-2"
                        >
                          <div className="flex items-start gap-1.5 min-w-0">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span className="leading-snug break-words">
                              {failure.error}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              handleDownloadHostedLanguage(lang, [failure.file])
                            }
                            data-testid={`retry-file-${lang.code}-${failure.file.id}`}
                            className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold shrink-0 whitespace-nowrap"
                          >
                            Retry
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Card Actions */}
                <div className="space-y-2">
                  {langProgress || isQueued ? (
                    <button
                      type="button"
                      onClick={() => handleCancelHostedLanguage(lang.code)}
                      data-testid={`cancel-hosted-${lang.code}`}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--border)] text-xs font-bold text-[var(--text)] inline-flex items-center justify-center gap-1.5 transition"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>{isQueued ? 'Queued · Cancel' : 'Cancel'}</span>
                    </button>
                  ) : isConfirmingRemove ? (
                    <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-900/60 space-y-2.5 text-xs">
                      <p className="text-[var(--text)] font-medium leading-snug">
                        Remove {lang.name} downloaded data (
                        {st?.hostedImports.length || 0}{' '}
                        {st?.hostedImports.length === 1 ? 'file' : 'files'},{' '}
                        {formatPackBytes(st?.hostedOnDeviceBytes || 0)})?
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                        Flashcards, reading history, saved texts, and settings will not be deleted.
                      </p>
                      {(st?.manualImports.length || 0) > 0 && (
                        <label className="flex items-start gap-2 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={includeManualOnRemove}
                            onChange={(e) => setIncludeManualOnRemove(e.target.checked)}
                            className="mt-0.5 rounded border-[var(--border)] text-rose-600"
                          />
                          <span>
                            Also delete {st?.manualImports.length} manually imported file
                            {(st?.manualImports.length || 0) === 1 ? '' : 's'} (
                            {formatPackBytes(st?.manualOnDeviceBytes || 0)})
                          </span>
                        </label>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleConfirmRemoveHosted(lang.code)}
                          disabled={isRemoving}
                          data-testid={`confirm-remove-${lang.code}`}
                          className="flex-1 min-h-[38px] px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold transition"
                        >
                          {isRemoving ? 'Removing...' : 'Confirm Remove'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmRemoveHostedCode(null);
                            setIncludeManualOnRemove(false);
                          }}
                          className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-semibold text-[var(--text-secondary)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : !isInstalled && !hasHostedInstalled ? (
                    <button
                      type="button"
                      onClick={() => handleDownloadHostedLanguage(lang)}
                      data-testid={`download-hosted-${lang.code}`}
                      className="w-full min-h-[40px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs transition active:scale-[0.99]"
                    >
                      <DownloadCloud className="w-4 h-4 shrink-0" />
                      <span>Download</span>
                    </button>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 relative">
                        {updateAvailable && (
                          <button
                            type="button"
                            onClick={() => handleUpdateHostedLanguage(lang)}
                            data-testid={`update-hosted-${lang.code}`}
                            className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition whitespace-nowrap"
                          >
                            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                            <span>Update</span>
                          </button>
                        )}

                        {isActive ? (
                          <div className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[var(--accent-subtle)] text-[var(--accent-text)] border border-indigo-500/30 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Active</span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleSwitchLanguage(lang.code)}
                            data-testid={`use-language-${lang.code}`}
                            className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition whitespace-nowrap"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                            <span>Use this language</span>
                          </button>
                        )}

                        <div className="relative">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenMenuCode((prev) =>
                                prev === lang.code ? null : lang.code
                              );
                            }}
                            aria-label={`More options for ${lang.name}`}
                            data-testid={`menu-hosted-${lang.code}`}
                            className="min-h-[40px] min-w-[40px] px-2 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] inline-flex items-center justify-center transition"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>

                          {menuOpen && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 bottom-full mb-1.5 z-20 min-w-[140px] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-lg py-1"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuCode(null);
                                  setIncludeManualOnRemove(false);
                                  setConfirmRemoveHostedCode(lang.code);
                                }}
                                data-testid={`remove-hosted-${lang.code}`}
                                className="w-full px-3 py-2 text-left text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-2"
                              >
                                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                <span>Remove</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {st?.fullVariantFile && !st.hasFullDictionary && (
                        <button
                          type="button"
                          onClick={() => handleInstallCompleteDictionary(lang)}
                          data-testid={`complete-dict-${lang.code}`}
                          className="w-full py-1.5 text-center text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline tabular-nums"
                        >
                          Get the complete dictionary (+{formatPackBytes(st.fullExtraBytes)})
                        </button>
                      )}
                    </>
                  )}

                  {/* Strictly gated Developer Options drawer for Hosted Language */}
                  {developerMode && (
                    <div className="pt-2 border-t border-[var(--border)]/70">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDevLang((prev) => ({
                            ...prev,
                            [lang.code]: !prev[lang.code],
                          }))
                        }
                        className="w-full py-1.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text)] flex items-center justify-between"
                      >
                        <span>Developer: Files &amp; Manual Import</span>
                        {devOpen ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>

                      {devOpen && (
                        <div className="mt-2 p-3 rounded-xl bg-[var(--surface-muted)]/70 border border-[var(--border)] space-y-2.5 text-[11px] max-h-[320px] overflow-y-auto">
                          {importWorkerStatus.unavailable && (
                            <div
                              data-testid="worker-unavailable-note"
                              className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                            >
                              {importWorkerStatus.reason || 'Worker unavailable, using the main thread'}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2">
                            <div className="tabular-nums text-[var(--text-secondary)]">
                              <span className="font-semibold text-[var(--text)]">
                                Indexed entries:
                              </span>{' '}
                              {(devEntryCounts[lang.code] ?? 0).toLocaleString()}
                            </div>

                            <button
                              type="button"
                              onClick={() => handleTestHostedLanguage(lang)}
                              disabled={isTestingLang}
                              data-testid={`test-language-${lang.code}`}
                              className="px-2.5 py-1 rounded-lg border border-indigo-400/50 bg-[var(--surface)] hover:bg-[var(--accent-subtle)] disabled:opacity-50 text-[10px] font-bold text-indigo-600 dark:text-indigo-400 inline-flex items-center gap-1 shrink-0"
                            >
                              {isTestingLang ? (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  <span>Testing...</span>
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="w-3 h-3" />
                                  <span>Test this language</span>
                                </>
                              )}
                            </button>
                          </div>

                          <div className="space-y-1.5">
                            <div className="font-semibold text-[var(--text)]">
                              Catalog files ({lang.files.length}):
                            </div>
                            {lang.files.map((f) => {
                              const installedImp = st?.installedFileById[f.id];
                              const needsUpd = st?.filesToUpdate.some((u) => u.id === f.id);
                              const diag = hostedFileDiagnostics[`${lang.code}:${f.id}`];
                              const testRow = langTestResults?.find((r) => r.fileId === f.id);
                              const fileStatus = diag
                                ? diag.lastStatus
                                : needsUpd
                                ? 'Update available'
                                : installedImp
                                ? 'Installed'
                                : 'Not installed';
                              const fullUrl = resolveHostedFileUrl(f.url, hostedManifestUrl);
                              const receivedBytes =
                                diag?.bytesReceived ?? testRow?.actualBytes ?? installedImp?.fileSize;
                              const computedHash =
                                diag?.computedSha256 ?? testRow?.actualSha256 ?? installedImp?.sha256;
                              const phaseTimingParts: string[] = [];
                              if (diag?.phaseSeconds.downloading !== undefined) {
                                phaseTimingParts.push(`dl ${diag.phaseSeconds.downloading}s`);
                              }
                              if (diag?.phaseSeconds.checking !== undefined) {
                                phaseTimingParts.push(`chk ${diag.phaseSeconds.checking}s`);
                              }
                              if (diag?.phaseSeconds.importing !== undefined) {
                                phaseTimingParts.push(`imp ${diag.phaseSeconds.importing}s`);
                              }
                              if (diag?.phaseSeconds.saving !== undefined) {
                                phaseTimingParts.push(`save ${diag.phaseSeconds.saving}s`);
                              }

                              return (
                                <div
                                  key={f.id}
                                  className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] space-y-1 text-[10px]"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-[var(--text)] truncate">
                                      {f.label || f.id} ({f.kind}
                                      {f.variant ? `/${f.variant}` : ''})
                                    </span>
                                    <span
                                      className={`font-semibold shrink-0 tabular-nums ${
                                        diag?.lastStatus === 'failed' || testRow?.ok === false
                                          ? 'text-rose-600 dark:text-rose-400'
                                          : needsUpd
                                          ? 'text-amber-600 dark:text-amber-400'
                                          : diag?.lastStatus === 'ok' || installedImp
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {fileStatus} · {formatPackBytes(f.sizeBytes)}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[var(--text-muted)] truncate">
                                    {fullUrl}
                                  </div>
                                  <div className="text-[var(--text-secondary)] flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums font-mono">
                                    {diag?.httpStatus !== undefined && (
                                      <span>HTTP {diag.httpStatus}</span>
                                    )}
                                    <span>
                                      bytes:{' '}
                                      {receivedBytes !== undefined
                                        ? `${receivedBytes.toLocaleString()} / ${f.sizeBytes.toLocaleString()}`
                                        : `0 / ${f.sizeBytes.toLocaleString()}`}
                                    </span>
                                    {diag?.executionThread && (
                                      <span>thread: {diag.executionThread}</span>
                                    )}
                                    {phaseTimingParts.length > 0 && (
                                      <span>{phaseTimingParts.join(' · ')}</span>
                                    )}
                                  </div>
                                  <div className="font-mono text-[9px] text-[var(--text-muted)] space-y-0.5 break-all">
                                    <div>exp sha256: {f.sha256 || '—'}</div>
                                    {computedHash && <div>got sha256: {computedHash}</div>}
                                  </div>
                                  {(diag?.lastError || testRow?.error) && (
                                    <div className="text-rose-600 dark:text-rose-400 font-medium break-words">
                                      Error: {diag?.lastError || testRow?.error}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap gap-1.5 pt-1">
                            <label className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--border)] text-[var(--text)] font-semibold inline-flex items-center gap-1 cursor-pointer">
                              <Upload className="w-3 h-3" />
                              <span>Import Dictionary</span>
                              <input
                                type="file"
                                accept=".json,.json.gz,.gz,.csv,.tsv,.zip,.txt"
                                onChange={(e) => handleCustomImport(lang.code, 'dictionary', e)}
                                className="hidden"
                              />
                            </label>
                            <label className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--border)] text-[var(--text)] font-semibold inline-flex items-center gap-1 cursor-pointer">
                              <Upload className="w-3 h-3" />
                              <span>Import Frequency</span>
                              <input
                                type="file"
                                accept=".json,.json.gz,.gz,.csv,.tsv,.zip,.txt"
                                onChange={(e) => handleCustomImport(lang.code, 'frequency', e)}
                                className="hidden"
                              />
                            </label>
                          </div>

                          {devStatusMsg[lang.code] && (
                            <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium break-words">
                              {devStatusMsg[lang.code]}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Developer Options: Hosted Files Check + Japanese Bundled Registry */}
      {!isLoading && developerMode && (
        <div className="space-y-4">
          {importWorkerStatus.unavailable && (
            <div
              data-testid="developer-worker-unavailable-banner"
              className="p-3 rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{importWorkerStatus.reason || 'Worker unavailable, using the main thread'}</span>
            </div>
          )}

          {hostedManifest && (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <h3 className="font-bold text-sm text-[var(--text)]">
                      Hosted Catalog Verification
                    </h3>
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    Manifest:{' '}
                    <a
                      href={hostedManifestUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono underline inline-flex items-center gap-1"
                    >
                      <span>{hostedManifestUrl}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {isCheckingHostedFiles ? (
                    <button
                      type="button"
                      onClick={() => checkHostedAbortRef.current?.abort()}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-bold text-[var(--text)] inline-flex items-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>
                        Stop ({checkHostedProgress?.done ?? 0}/
                        {checkHostedProgress?.total ?? 0})
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCheckHostedFiles}
                      data-testid="check-hosted-files-btn"
                      className="min-h-[38px] px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Check hosted files</span>
                    </button>
                  )}
                </div>
              </div>

              {hostedFileChecks && hostedFileChecks.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                  <table className="w-full text-left text-[11px] tabular-nums">
                    <thead className="bg-[var(--surface-muted)] text-[var(--text-secondary)]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">Language</th>
                        <th className="px-3 py-2 font-semibold">File</th>
                        <th className="px-3 py-2 font-semibold">Size</th>
                        <th className="px-3 py-2 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {hostedFileChecks.map((row) => (
                        <tr key={`${row.languageCode}:${row.fileId}`}>
                          <td className="px-3 py-2 font-semibold text-[var(--text)]">
                            {row.languageName}
                          </td>
                          <td className="px-3 py-2 text-[var(--text-secondary)]">
                            <div className="font-medium">{row.label}</div>
                            <div className="font-mono text-[10px] text-[var(--text-muted)] truncate max-w-xs">
                              {row.url}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-[var(--text-secondary)] whitespace-nowrap">
                            {formatPackBytes(row.actualBytes ?? row.expectedBytes)}
                          </td>
                          <td className="px-3 py-2">
                            {row.ok ? (
                              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                OK (SHA-256 verified)
                              </span>
                            ) : (
                              <span className="font-semibold text-rose-600 dark:text-rose-400">
                                {row.error || 'Failed'}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <DeveloperPackRegistryPanel
            packs={bundledPacks}
            removedDefaultIds={removedDefaultIds}
            installedBundlesMap={installedBundlesMap}
            onRegistryChanged={() => loadPackStates(false)}
          />
        </div>
      )}
    </div>
  );
};
