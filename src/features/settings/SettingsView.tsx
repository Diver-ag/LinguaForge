import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  clearLastDbError,
  db,
  getDatabaseStatus,
  getImports,
  type DatabaseStatusReport,
  type DeckItem,
  type ImportRecord,
} from '../../db/db';
import {
  getDbOptimizationProgress,
  loadSavedDbOptimizationCheckpoint,
  runDbOptimizationJob,
  subscribeDbOptimizationProgress,
  type DbOptimizationProgress,
} from '../../core/dbOptimizer';
import { ensureDefaultDeck } from '../../db/cards';
import {
  DEFAULT_DEVELOPER_SETTINGS,
  DEFAULT_HOSTED_MANIFEST_URL,
  DEFAULT_STUDY_SETTINGS,
  getDeveloperSettings,
  getEffectiveDeckLimits,
  getStudySettings,
  saveDeckStudySettings,
  saveDeveloperSettings,
  saveStudySettings,
  type ClozeHintMode,
  type DeveloperSettings,
  type NewCardMix,
  type NewCardOrder,
  type StudySettings,
} from '../../core/studySettings';
import {
  deleteAllDemoData,
  generateDemoHistory,
  getDemoDataStatus,
} from '../../core/demoData';
import {
  useAppStore,
  type AppTheme,
  type FuriganaMode,
  type FontSize,
  type ZhPinyinMode,
  type KoRomanizationMode,
} from '../../store/useAppStore';
import {
  getStoredApiKey,
  setStoredApiKey,
  getStoredModel,
  setStoredModel,
  fetchAvailableModels,
  DEFAULT_GEMINI_MODEL,
} from '../../ai/gemini';
import { downloadBackupFile, restoreFromBackup } from '../../core/backup';
import { getRecentEvents, clearEventLogs } from '../../core/eventLogger';
import { runTokenizerDiagnostics, type TokenizerDiagnosticsInfo } from '../../packs/japanese/tokenizer';
import { packSupportsRuby } from '../../core/languagePack';
import {
  FREQUENCY_LEVEL_DISCLAIMER,
  getLanguageLevelState,
  getLevelBadgePresentation,
  type LanguageLevelState,
} from '../../core/levelSystems';
import { getAllLanguagePacks, getLanguagePack } from '../../packs/registry';
import { LanguagePackManagerGrid } from '../packs/LanguagePackManagerGrid';
import {
  getImportWorkerStatus,
  subscribeImportWorkerStatus,
  type ImportWorkerStatus,
} from '../../core/packManager';
import {
  getBrowserOnlineStatus,
  getVoicesForLanguage,
  isSpeechSynthesisSupported,
  loadAvailableVoices,
  selectVoiceForSpeech,
  speakWithReliability,
  stopActiveSpeech,
  VOICE_INSTALL_GUIDES,
  type SpeechVoiceOption,
} from '../../core/speech';
import {
  Settings,
  Key,
  Download,
  Upload,
  Sun,
  Moon,
  Monitor,
  Eye,
  Type,
  Palette,
  Activity,
  CheckCircle,
  AlertCircle,
  Trash2,
  RefreshCw,
  ShieldCheck,
  FileJson,
  Loader2,
  Cpu,
  Info,
  GraduationCap,
  Wrench,
  FileArchive,
  Volume2,
  Play,
  Square as StopIcon,
  WifiOff,
  Globe,
  Database,
} from 'lucide-react';

export const SettingsView: React.FC = () => {
  const {
    activeLanguageId,
    installedLanguageIds,
    setActiveLanguage,
    theme,
    setTheme,
    furiganaMode,
    setFuriganaMode,
    zhPinyinMode,
    setZhPinyinMode,
    zhToneColors,
    setZhToneColors,
    koRomanizationMode,
    setKoRomanizationMode,
    colorCodingEnabled,
    setColorCodingEnabled,
    showLevelsByLang,
    setShowLevelsForLanguage,
    colorByLevelByLang,
    setColorByLevelForLanguage,
    fontSize,
    setFontSize,
    geminiModel,
    setGeminiModel,
  } = useAppStore();

  const allPacks = getAllLanguagePacks();
  const activePack = getLanguagePack(activeLanguageId);
  const supportsRuby = packSupportsRuby(activePack);
  const installedPacks = allPacks.filter(
    (p) => installedLanguageIds.includes(p.id) || p.id === activeLanguageId
  );

  // Study / FSRS settings state
  const [studySettings, setStudySettings] = useState<StudySettings>(DEFAULT_STUDY_SETTINGS);
  const [studyDecks, setStudyDecks] = useState<DeckItem[]>([]);
  const [studyScopeDeckId, setStudyScopeDeckId] = useState<string>('global');
  const [studySavedToast, setStudySavedToast] = useState(false);
  const [levelSettingsLangId, setLevelSettingsLangId] = useState<string>(activeLanguageId);
  const [levelLangState, setLevelLangState] = useState<LanguageLevelState | null>(null);

  // Developer tools / demo data state
  const [devSettings, setDevSettings] = useState<DeveloperSettings>(DEFAULT_DEVELOPER_SETTINGS);
  const [demoDays, setDemoDays] = useState<number>(90);
  const [demoCardsCount, setDemoCardsCount] = useState<number>(60);
  const [demoStatus, setDemoStatus] = useState<{
    hasDemoData: boolean;
    logCount: number;
    cardCount: number;
    days: number;
  }>({ hasDemoData: false, logCount: 0, cardCount: 0, days: 0 });
  const [isGeneratingDemo, setIsGeneratingDemo] = useState(false);
  const [demoMessage, setDemoMessage] = useState<string | null>(null);
  const [manifestUrlInput, setManifestUrlInput] = useState<string>(DEFAULT_HOSTED_MANIFEST_URL);
  const [manifestSavedToast, setManifestSavedToast] = useState<string | null>(null);
  const [dbStatus, setDbStatus] = useState<DatabaseStatusReport | null>(null);
  const [importTimings, setImportTimings] = useState<ImportRecord[]>([]);
  const [isLoadingDbStatus, setIsLoadingDbStatus] = useState(false);
  const [optProgress, setOptProgress] = useState<DbOptimizationProgress>(() =>
    getDbOptimizationProgress()
  );

  const [apiKey, setApiKey] = useState('');
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [keySavedToast, setKeySavedToast] = useState(false);

  // Gemini Model state
  const [availableModels, setAvailableModels] = useState<string[]>([
    DEFAULT_GEMINI_MODEL,
    'gemini-3.5-flash',
    'gemini-3.7-flash',
    'gemini-3.1-flash-lite',
  ]);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [modelsFetchError, setModelsFetchError] = useState<string | null>(null);
  const [isCustomModel, setIsCustomModel] = useState(false);
  const [customModelInput, setCustomModelInput] = useState('');
  const [modelSavedToast, setModelSavedToast] = useState(false);

  // Backup & Restore
  const [restoreMessage, setRestoreMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  // Events log state
  const [eventLogs, setEventLogs] = useState<any[]>([]);
  const [showEventInspector, setShowEventInspector] = useState(false);

  // Tokenizer diagnostics state
  const [diagnostics, setDiagnostics] = useState<TokenizerDiagnosticsInfo | null>(null);
  const [isRunningDiagnostics, setIsRunningDiagnostics] = useState(false);

  // Speech & TTS state
  const ttsSupported = isSpeechSynthesisSupported();
  const [availableVoices, setAvailableVoices] = useState<SpeechVoiceOption[]>([]);
  const [isLoadingVoices, setIsLoadingVoices] = useState(ttsSupported);
  const [isOnline, setIsOnline] = useState<boolean>(getBrowserOnlineStatus());
  const [isTestingSpeech, setIsTestingSpeech] = useState(false);
  const [speechTestError, setSpeechTestError] = useState<string | null>(null);
  const [importWorkerStatus, setImportWorkerStatus] = useState<ImportWorkerStatus>(() =>
    getImportWorkerStatus()
  );

  const loadDiagnostics = async () => {
    setIsRunningDiagnostics(true);
    try {
      const diag = await runTokenizerDiagnostics();
      setDiagnostics(diag);
    } catch (e) {
      console.error('Failed to run diagnostics:', e);
    } finally {
      setIsRunningDiagnostics(false);
    }
  };

  const refreshDatabaseStatus = async () => {
    setIsLoadingDbStatus(true);
    try {
      const [status, savedCp, allImports] = await Promise.all([
        getDatabaseStatus(),
        loadSavedDbOptimizationCheckpoint(),
        getImports(),
      ]);
      setDbStatus(status);
      setImportTimings(
        allImports
          .slice()
          .sort((a, b) => (b.date || 0) - (a.date || 0))
      );
      if (savedCp && getDbOptimizationProgress().status === 'idle') {
        const pct =
          savedCp.status === 'completed'
            ? 100
            : savedCp.totalRows > 0
            ? Math.min(99, Math.round((savedCp.processedRows / savedCp.totalRows) * 100))
            : 0;
        setOptProgress({
          status: savedCp.status,
          phase: savedCp.phase,
          percent: pct,
          processedRows: savedCp.processedRows,
          totalRows: savedCp.totalRows,
          updatedRows: savedCp.updatedRows,
          lastError: savedCp.lastError ?? null,
        });
      }
    } catch (e) {
      console.error('Failed to load database status:', e);
    } finally {
      setIsLoadingDbStatus(false);
    }
  };

  useEffect(() => {
    const unsubOpt = subscribeDbOptimizationProgress(setOptProgress);
    const unsubWorker = subscribeImportWorkerStatus(setImportWorkerStatus);

    async function loadData() {
      const key = await getStoredApiKey();
      setApiKey(key);

      const stored = await getStoredModel();
      if (stored) {
        setCustomModelInput(stored);
      }

      if (key) {
        loadModelList(key, stored);
      } else {
        const standardList = [DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash', 'gemini-3.7-flash', 'gemini-3.1-flash-lite'];
        setAvailableModels(standardList);
        setIsCustomModel(!standardList.includes(stored));
      }

      const events = await getRecentEvents(50);
      setEventLogs(events);

      const loadedStudy = await getStudySettings();
      setStudySettings(loadedStudy);

      const [loadedDev, loadedDemoStatus] = await Promise.all([
        getDeveloperSettings(),
        getDemoDataStatus(),
      ]);
      setDevSettings(loadedDev);
      setManifestUrlInput(loadedDev.hostedManifestUrl || DEFAULT_HOSTED_MANIFEST_URL);
      setDemoStatus(loadedDemoStatus);

      loadDiagnostics();
      refreshDatabaseStatus();
    }
    loadData();

    return () => {
      unsubOpt();
      unsubWorker();
    };
  }, []);

  useEffect(() => {
    setLevelSettingsLangId(activeLanguageId);
  }, [activeLanguageId]);

  useEffect(() => {
    let cancelled = false;
    getLanguageLevelState(levelSettingsLangId)
      .then((state) => {
        if (!cancelled) setLevelLangState(state);
      })
      .catch(() => {
        if (!cancelled) setLevelLangState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [levelSettingsLangId]);

  useEffect(() => {
    let cancelled = false;
    async function loadStudyDecks() {
      await ensureDefaultDeck(activeLanguageId);
      const list = await db.decks.where('languageId').equals(activeLanguageId).toArray();
      if (!cancelled) {
        setStudyDecks(list);
        setStudyScopeDeckId((prev) =>
          prev === 'global' || list.some((d) => d.id === prev) ? prev : 'global'
        );
      }
    }
    loadStudyDecks().catch(console.error);
    return () => {
      cancelled = true;
    };
  }, [activeLanguageId]);

  const refreshSpeechVoices = async () => {
    if (!ttsSupported) {
      setIsLoadingVoices(false);
      return;
    }
    setIsLoadingVoices(true);
    try {
      const list = await loadAvailableVoices(1500);
      setAvailableVoices(list);
    } finally {
      setIsLoadingVoices(false);
    }
  };

  useEffect(() => {
    if (!ttsSupported) return;
    let cancelled = false;
    loadAvailableVoices(1500).then((list) => {
      if (!cancelled) {
        setAvailableVoices(list);
        setIsLoadingVoices(false);
      }
    });

    const synth = window.speechSynthesis;
    const handleVoicesChanged = () => {
      const list = synth.getVoices() || [];
      setAvailableVoices(
        list.map((v) => ({
          voiceURI: v.voiceURI || v.name,
          name: v.name,
          lang: v.lang || '',
          localService: Boolean(v.localService),
          isDefault: Boolean(v.default),
          voice: v,
        }))
      );
    };
    synth.addEventListener?.('voiceschanged', handleVoicesChanged);

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      cancelled = true;
      stopActiveSpeech();
      synth.removeEventListener?.('voiceschanged', handleVoicesChanged);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [ttsSupported]);

  const flashStudyToast = () => {
    setStudySavedToast(true);
    setTimeout(() => setStudySavedToast(false), 1800);
  };

  const handleUpdateGlobalStudy = async (patch: Partial<StudySettings>) => {
    const next = await saveStudySettings(patch);
    setStudySettings(next);
    flashStudyToast();
  };

  const selectedDeckForStudy =
    studyScopeDeckId !== 'global'
      ? studyDecks.find((d) => d.id === studyScopeDeckId)
      : undefined;

  const effectiveDeckLimits = getEffectiveDeckLimits(selectedDeckForStudy, studySettings);

  const handleUpdateDeckLimits = async (patch: {
    newCardsPerDay?: number;
    maxReviewsPerDay?: number;
    newCardOrder?: NewCardOrder;
  }) => {
    if (!selectedDeckForStudy) return;
    const nextDeckSettings = {
      ...(selectedDeckForStudy.studySettings || {}),
      ...patch,
    };
    await saveDeckStudySettings(selectedDeckForStudy.id, nextDeckSettings);
    setStudyDecks((prev) =>
      prev.map((d) =>
        d.id === selectedDeckForStudy.id ? { ...d, studySettings: nextDeckSettings } : d
      )
    );
    flashStudyToast();
  };

  const handleResetDeckLimitsToGlobal = async () => {
    if (!selectedDeckForStudy) return;
    await saveDeckStudySettings(selectedDeckForStudy.id, undefined);
    setStudyDecks((prev) =>
      prev.map((d) =>
        d.id === selectedDeckForStudy.id ? { ...d, studySettings: undefined } : d
      )
    );
    flashStudyToast();
  };

  const handleUpdateDeveloperSettings = async (patch: Partial<DeveloperSettings>) => {
    const next = await saveDeveloperSettings(patch);
    setDevSettings(next);
    setManifestUrlInput(next.hostedManifestUrl);
  };

  const handleSaveHostedManifestUrl = async () => {
    const next = await saveDeveloperSettings({
      hostedManifestUrl: manifestUrlInput.trim() || DEFAULT_HOSTED_MANIFEST_URL,
    });
    setDevSettings(next);
    setManifestUrlInput(next.hostedManifestUrl);
    setManifestSavedToast('Catalog URL saved. Packs screen will use this manifest.');
    setTimeout(() => setManifestSavedToast(null), 2500);
  };

  const handleResetHostedManifestUrl = async () => {
    const next = await saveDeveloperSettings({
      hostedManifestUrl: DEFAULT_HOSTED_MANIFEST_URL,
    });
    setDevSettings(next);
    setManifestUrlInput(next.hostedManifestUrl);
    setManifestSavedToast('Reset to default catalog manifest URL.');
    setTimeout(() => setManifestSavedToast(null), 2500);
  };

  const handleGenerateDemoData = async () => {
    setIsGeneratingDemo(true);
    setDemoMessage(null);
    try {
      const res = await generateDemoHistory({
        days: demoDays,
        cardCount: demoCardsCount,
        languageId: activeLanguageId,
        resetHour: studySettings.dayResetHour,
      });
      const updated = await getDemoDataStatus();
      setDemoStatus(updated);
      setDemoMessage(
        `Generated ${res.logCount.toLocaleString()} synthetic review logs across ${res.days} days (${res.cardCount} demo cards). Toggle "Include demo data" below to preview them in Stats.`
      );
    } catch (err: any) {
      setDemoMessage(`Failed to generate demo data: ${err?.message || String(err)}`);
    } finally {
      setIsGeneratingDemo(false);
    }
  };

  const handleDeleteDemoData = async () => {
    const deleted = await deleteAllDemoData();
    const nextDev = await saveDeveloperSettings({ includeDemoData: false });
    setDevSettings(nextDev);
    const updated = await getDemoDataStatus();
    setDemoStatus(updated);
    setDemoMessage(
      `Deleted ${deleted.toLocaleString()} demo review logs and all synthetic demo data. Real statistics and card schedules are untouched.`
    );
  };

  const loadModelList = async (keyToUse: string, currentSelectedModel?: string) => {
    if (!keyToUse) return;
    setIsLoadingModels(true);
    setModelsFetchError(null);
    try {
      const models = await fetchAvailableModels(keyToUse);
      setAvailableModels(models);
      const active = currentSelectedModel || geminiModel || DEFAULT_GEMINI_MODEL;
      setIsCustomModel(!models.includes(active));
      setIsLoadingModels(false);
    } catch (err: any) {
      setIsLoadingModels(false);
      setModelsFetchError(err.message || 'Could not load models from Gemini API.');
    }
  };

  const handleSaveApiKey = async () => {
    setIsSavingKey(true);
    await setStoredApiKey(apiKey);
    setIsSavingKey(false);
    setKeySavedToast(true);
    setTimeout(() => setKeySavedToast(false), 2500);

    if (apiKey.trim()) {
      await loadModelList(apiKey.trim(), geminiModel);
    }
  };

  const handleSelectModel = async (selected: string) => {
    if (selected === '__custom__') {
      setIsCustomModel(true);
    } else {
      setIsCustomModel(false);
      await setGeminiModel(selected);
      setModelSavedToast(true);
      setTimeout(() => setModelSavedToast(false), 2000);
    }
  };

  const handleSaveCustomModel = async () => {
    if (!customModelInput.trim()) return;
    await setGeminiModel(customModelInput.trim());
    setModelSavedToast(true);
    setTimeout(() => setModelSavedToast(false), 2000);
  };

  const handleRefreshModels = async () => {
    const key = apiKey || (await getStoredApiKey());
    if (!key) {
      setModelsFetchError('Please save an API key first to query live models.');
      return;
    }
    await loadModelList(key, geminiModel);
  };

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsRestoring(true);
    setRestoreMessage(null);

    try {
      const jsonText = await file.text();
      const result = await restoreFromBackup(jsonText);
      setIsRestoring(false);
      if (result.success) {
        await useAppStore.getState().loadInitialSettings();
        const [loadedDev, loadedStudy] = await Promise.all([
          getDeveloperSettings(),
          getStudySettings(),
        ]);
        setDevSettings(loadedDev);
        setStudySettings(loadedStudy);
        setRestoreMessage({ type: 'success', text: result.message });
      } else {
        setRestoreMessage({ type: 'error', text: result.message });
      }
    } catch (err: any) {
      setIsRestoring(false);
      setRestoreMessage({ type: 'error', text: `Failed to read file: ${err.message}` });
    }
  };

  const handleClearAllData = async () => {
    if (confirm('Warning: This will clear all documents, cards, decks, lookups, and statuses in your local IndexedDB. Are you sure?')) {
      await db.documents.clear();
      await db.lookups.clear();
      await db.wordStatuses.clear();
      await db.flashcards.clear();
      await db.cards.clear();
      await db.decks.clear();
      await db.reviewLogs.clear();
      await db.eventLogs.clear();
      alert('All local database tables cleared.');
      window.location.reload();
    }
  };

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--text)] flex flex-col pb-24 md:pb-12">
      {/* Header */}
      <header className="bg-[var(--surface)] border-b border-[var(--border)] px-4 py-6">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center gap-2">
            <Settings className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
            <h1 className="text-2xl font-black tracking-tight">Settings & Local Storage</h1>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Configure appearance, AI enhancement, and full on-device JSON backups
          </p>
        </div>
      </header>

      {/* Main settings container */}
      <main className="max-w-4xl w-full mx-auto p-4 sm:p-6 space-y-6 flex-1">
        {/* Language Packs Section */}
        <section
          aria-label="Language Packs"
          className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
                <Globe className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>Language Packs</span>
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Switch active study language or download offline language packs.
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
              <span>Active Language</span>
              <select
                value={activeLanguageId}
                onChange={(e) => setActiveLanguage(e.target.value)}
                aria-label="Settings active language"
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-bold text-[var(--text)]"
              >
                {installedPacks.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.flagEmoji} {p.name} ({p.nativeName})
                  </option>
                ))}
              </select>
            </label>
          </div>

          <LanguagePackManagerGrid developerMode={devSettings.showDeveloperTools} compact />
        </section>

        {/* Gemini API Key */}
        <div className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Key className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h2 className="font-bold text-base text-[var(--text)]">Gemini API Key (Optional)</h2>
              </div>
              <p className="text-xs text-[var(--text-muted)] max-w-xl leading-relaxed">
                Empowers AI tutor features, contextual quizzes, and grammar explanations.
                Key is stored exclusively in your browser's private IndexedDB.
              </p>
            </div>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--surface-muted)] text-[var(--text-muted)]">
              Client-Side Only
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="password"
              placeholder="Paste AI Studio API key (AIzaSy...)"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="flex-1 px-4 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
            />
            <button
              onClick={handleSaveApiKey}
              disabled={isSavingKey}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition shadow-sm shrink-0"
            >
              {isSavingKey ? 'Saving...' : 'Save API Key'}
            </button>
          </div>

          {keySavedToast && (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-semibold animate-in fade-in">
              <CheckCircle className="w-4 h-4" />
              <span>API key securely stored in IndexedDB!</span>
            </div>
          )}

          <hr className="border-[var(--border)] my-1" />

          {/* Gemini Model Selector */}
          <div className="pt-1 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <label className="text-xs font-bold text-[var(--text)] flex items-center gap-1.5">
                  <Cpu className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>Gemini Model</span>
                </label>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Model used for AI quizzes, vocabulary exercises, and explanations. Default is <code className="font-mono text-indigo-600 dark:text-indigo-400 font-bold">{DEFAULT_GEMINI_MODEL}</code>.
                </p>
              </div>

              <button
                type="button"
                onClick={handleRefreshModels}
                disabled={isLoadingModels}
                className="flex items-center gap-1 text-[11px] font-bold px-3 py-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] transition shrink-0"
                title="Refresh model list from Gemini API"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingModels ? 'animate-spin text-indigo-500' : ''}`} />
                <span>{isLoadingModels ? 'Refreshing...' : 'Refresh model list'}</span>
              </button>
            </div>

            {/* Dropdown & Custom Model Fallback */}
            <div className="space-y-2">
              <div className="relative">
                <select
                  value={isCustomModel ? '__custom__' : geminiModel}
                  onChange={(e) => handleSelectModel(e.target.value)}
                  className="w-full appearance-none px-3.5 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-medium text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer font-mono"
                >
                  {availableModels.map((m) => (
                    <option key={m} value={m} className="bg-[var(--surface)] text-[var(--text)]">
                      {m} {m === DEFAULT_GEMINI_MODEL ? '(Default)' : ''}
                    </option>
                  ))}
                  <option value="__custom__" className="bg-[var(--surface)] text-[var(--text)]">Custom model name...</option>
                </select>
                <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-[var(--text-muted)]">
                  ▼
                </div>
              </div>

              {isCustomModel && (
                <div className="flex gap-2 pt-1 animate-in fade-in">
                  <input
                    type="text"
                    placeholder="Type custom model name (e.g. gemini-3.8-flash)"
                    value={customModelInput}
                    onChange={(e) => setCustomModelInput(e.target.value)}
                    className="flex-1 px-3.5 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-mono text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={handleSaveCustomModel}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition shadow-xs shrink-0"
                  >
                    Apply Model
                  </button>
                </div>
              )}

              {modelsFetchError && (
                <div className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 font-medium">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{modelsFetchError}</span>
                </div>
              )}

              {modelSavedToast && (
                <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-semibold animate-in fade-in">
                  <CheckCircle className="w-4 h-4" />
                  <span>Model preference saved: <span className="font-mono">{geminiModel}</span></span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Tokenizer Diagnostics Section (Developer Options + Japanese only) */}
        {devSettings.showDeveloperTools && activeLanguageId === 'ja' && (
          <div className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Cpu className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <h2 className="font-bold text-base text-[var(--text)]">Tokenizer Diagnostics</h2>
                </div>
              <p className="text-xs text-[var(--text-muted)] max-w-xl leading-relaxed">
                Health status of the Japanese morphological tokenizer web worker and binary dictionary files.
              </p>
            </div>
            <button
              onClick={loadDiagnostics}
              disabled={isRunningDiagnostics}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border)] hover:bg-[var(--surface-muted)] text-xs font-bold text-[var(--text-secondary)] transition"
              title="Re-run tokenizer tests"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRunningDiagnostics ? 'animate-spin text-indigo-500' : ''}`} />
              <span>{isRunningDiagnostics ? 'Testing...' : 'Test Diagnostics'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {/* Worker Created */}
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
              <span className="text-[11px] font-semibold text-slate-400 block">Worker Created</span>
              <div className="flex items-center gap-1.5 font-bold">
                <span
                  className={`w-2 h-2 rounded-full ${
                    diagnostics?.workerCreated ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                />
                <span className={diagnostics?.workerCreated ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                  {diagnostics?.workerCreated ? 'Yes (Web Worker Active)' : 'No'}
                </span>
              </div>
            </div>

            {/* Engine Status */}
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
              <span className="text-[11px] font-semibold text-slate-400 block">Kuromoji State</span>
              <div className="flex items-center gap-1.5 font-bold">
                <span
                  className={`w-2 h-2 rounded-full ${
                    diagnostics?.isReady
                      ? 'bg-emerald-500'
                      : diagnostics?.isLoading
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-rose-500'
                  }`}
                />
                <span
                  className={
                    diagnostics?.isReady
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : diagnostics?.isLoading
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }
                >
                  {diagnostics?.isReady ? 'Ready (Active)' : diagnostics?.isLoading ? 'Loading dictionary...' : 'Fallback Mode'}
                </span>
              </div>
            </div>

            {/* Dictionary Base URL */}
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 space-y-1">
              <span className="text-[11px] font-semibold text-slate-400 block">Dictionary Base URL</span>
              <code className="text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-400 truncate block">
                {diagnostics?.dictionaryBaseUrl || '/dict/'}
              </code>
            </div>
          </div>

          {/* Dictionary File Fetch Checks */}
          <div className="space-y-1.5 pt-1">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
              Dictionary File HTTP Checks
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {['base.dat.gz', 'check.dat.gz', 'tid.dat.gz'].map((filename) => {
                const f = diagnostics?.files?.[filename];
                const isSuccess = f?.ok || f?.status === 200;
                return (
                  <div
                    key={filename}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between text-xs"
                  >
                    <div>
                      <span className="font-mono font-semibold block text-[11px] text-slate-900 dark:text-white">
                        {filename}
                      </span>
                      {f?.size && (
                        <span className="text-[10px] text-slate-400">
                          {(f.size / (1024 * 1024)).toFixed(2)} MB
                        </span>
                      )}
                    </div>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-bold font-mono ${
                        isSuccess
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                      }`}
                    >
                      HTTP {f?.status ?? '...'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Exact Error and Stack Trace (if failed) */}
          {diagnostics?.initError && (
            <div className="p-3.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/60 rounded-2xl space-y-2 text-xs">
              <div className="flex items-center gap-1.5 text-rose-800 dark:text-rose-300 font-bold">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>Init Failure: {diagnostics.initError.message}</span>
              </div>
              {diagnostics.initError.stack && (
                <pre className="p-2.5 bg-white dark:bg-slate-950 rounded-xl border border-rose-100 dark:border-rose-900/40 text-[10px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto max-h-32">
                  {diagnostics.initError.stack}
                </pre>
              )}
            </div>
          )}
        </div>
        )}

        {/* Display & Reader Preferences */}
        <div className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-6">
          <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
            <Palette className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            Reader & Theme Preferences
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {/* Theme switcher */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                Color Theme
              </label>
              <div className="grid grid-cols-3 gap-2">
                {(['dark', 'light', 'system'] as AppTheme[]).map((t) => (
                  <button
                    key={t}
                    onClick={() => setTheme(t)}
                    className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                      theme === t
                        ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                        : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
                    }`}
                  >
                    {t === 'dark' && <Moon className="w-3.5 h-3.5" />}
                    {t === 'light' && <Sun className="w-3.5 h-3.5" />}
                    {t === 'system' && <Monitor className="w-3.5 h-3.5" />}
                    <span className="capitalize">{t}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Reading aids (per-language: Japanese Furigana, Mandarin Pinyin, Korean Romanization) */}
            {activeLanguageId === 'ja' && supportsRuby && (
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Reading aids · Default Furigana Display
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['always', 'hover', 'never'] as FuriganaMode[]).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setFuriganaMode(mode)}
                      className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                        furiganaMode === mode
                          ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                          : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span className="capitalize">{mode}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeLanguageId === 'zh' && (
              <div className="space-y-3 sm:col-span-2 pt-2 border-t border-[var(--border)]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-bold text-[var(--text)] block">
                    Reading aids (Mandarin)
                  </label>
                  <span className="text-[11px] font-medium text-[var(--text-muted)]">
                    Level system: {activePack.levelSystem.name}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                      Pinyin Display
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'off', label: 'Off' },
                          { id: 'marks', label: 'Tone marks (nǐ hǎo)' },
                          { id: 'numbers', label: 'Tone numbers (ni3 hao3)' },
                        ] as { id: ZhPinyinMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setZhPinyinMode(opt.id)}
                          className={`py-2 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center text-center transition ${
                            zhPinyinMode === opt.id
                              ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                              : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                      Tone Colours
                    </span>
                    <button
                      type="button"
                      onClick={() => setZhToneColors(!zhToneColors)}
                      className={`w-full py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-between transition ${
                        zhToneColors
                          ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                          : 'border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span>Colour characters & pinyin by tone</span>
                        <span className="font-bold tracking-wide">
                          <span className="text-rose-600 dark:text-rose-400">mā</span>{' '}
                          <span className="text-emerald-600 dark:text-emerald-400">má</span>{' '}
                          <span className="text-blue-600 dark:text-blue-400">mǎ</span>{' '}
                          <span className="text-purple-600 dark:text-purple-400">mà</span>
                        </span>
                      </span>
                      <span className="font-bold">{zhToneColors ? 'ON' : 'OFF'}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {activeLanguageId === 'ko' && (
              <div className="space-y-2 sm:col-span-2 pt-2 border-t border-[var(--border)]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-bold text-[var(--text)] block">
                    Reading aids (Korean)
                  </label>
                  <span className="text-[11px] font-medium text-[var(--text-muted)]">
                    Level system: {activePack.levelSystem.name}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 max-w-md">
                  {(
                    [
                      { id: 'off', label: 'Off' },
                      { id: 'rr', label: 'Revised Romanization (hangugeo)' },
                    ] as { id: KoRomanizationMode; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setKoRomanizationMode(opt.id)}
                      className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center text-center transition ${
                        koRomanizationMode === opt.id
                          ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                          : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Romanization of sound changes is approximate.
                </p>
              </div>
            )}

            {/* Font Size */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                Reader Text Size
              </label>
              <div className="grid grid-cols-4 gap-2">
                {(['sm', 'md', 'lg', 'xl'] as FontSize[]).map((sz) => (
                  <button
                    key={sz}
                    onClick={() => setFontSize(sz)}
                    className={`py-2 px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1 transition ${
                      fontSize === sz
                        ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                        : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
                    }`}
                  >
                    <Type className="w-3.5 h-3.5" />
                    <span className="uppercase">{sz}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Color coding toggle */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                Vocabulary Status Highlighting
              </label>
              <button
                onClick={() => setColorCodingEnabled(!colorCodingEnabled)}
                className={`w-full py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-between transition ${
                  colorCodingEnabled
                    ? 'border-emerald-500 bg-emerald-50/70 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'border-[var(--border)] text-[var(--text-muted)]'
                }`}
              >
                <span>{colorCodingEnabled ? 'Enabled (Known / Learning colors)' : 'Disabled (Plain text)'}</span>
                <span className="font-bold">{colorCodingEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Study & Spaced Repetition (FSRS) */}
        <section
          aria-label="Study Settings"
          className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>Study & Spaced Repetition (FSRS)</span>
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Daily study limits, queue order, FSRS retention, and leech thresholds.
              </p>
            </div>

            {studySavedToast && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                <CheckCircle className="w-4 h-4" />
                <span>Saved</span>
              </div>
            )}
          </div>

          {/* Scope selector for daily limits (Global Default vs Per-Deck override) */}
          <div className="p-4 rounded-2xl bg-[var(--surface-muted)]/60 border border-[var(--border)] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <label className="text-xs font-bold text-[var(--text)] block">
                  Daily Limits Scope
                </label>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Configure global defaults or override limits per deck.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={studyScopeDeckId}
                  onChange={(e) => setStudyScopeDeckId(e.target.value)}
                  aria-label="Daily limits scope"
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs font-semibold text-[var(--text)]"
                >
                  <option value="global">Global Default (All Decks)</option>
                  {studyDecks.map((d) => (
                    <option key={d.id} value={d.id}>
                      Deck: {d.name} {d.studySettings ? '(Custom)' : ''}
                    </option>
                  ))}
                </select>
                {selectedDeckForStudy && effectiveDeckLimits.hasOverrides && (
                  <button
                    type="button"
                    onClick={handleResetDeckLimitsToGlobal}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-xs font-semibold text-[var(--text-secondary)] whitespace-nowrap"
                  >
                    Use Global
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  New cards / day
                </span>
                <input
                  type="number"
                  min={0}
                  max={9999}
                  value={
                    selectedDeckForStudy
                      ? effectiveDeckLimits.newCardsPerDay
                      : studySettings.newCardsPerDay
                  }
                  onChange={(e) => {
                    const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                    if (selectedDeckForStudy) {
                      handleUpdateDeckLimits({ newCardsPerDay: val });
                    } else {
                      handleUpdateGlobalStudy({ newCardsPerDay: val });
                    }
                  }}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Max reviews / day
                </span>
                <input
                  type="number"
                  min={0}
                  max={99999}
                  value={
                    selectedDeckForStudy
                      ? effectiveDeckLimits.maxReviewsPerDay
                      : studySettings.maxReviewsPerDay
                  }
                  onChange={(e) => {
                    const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                    if (selectedDeckForStudy) {
                      handleUpdateDeckLimits({ maxReviewsPerDay: val });
                    } else {
                      handleUpdateGlobalStudy({ maxReviewsPerDay: val });
                    }
                  }}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  New card order
                </span>
                <select
                  value={
                    selectedDeckForStudy
                      ? effectiveDeckLimits.newCardOrder
                      : studySettings.newCardOrder
                  }
                  onChange={(e) => {
                    const val = e.target.value as NewCardOrder;
                    if (selectedDeckForStudy) {
                      handleUpdateDeckLimits({ newCardOrder: val });
                    } else {
                      handleUpdateGlobalStudy({ newCardOrder: val });
                    }
                  }}
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                >
                  <option value="added">As added (oldest first)</option>
                  <option value="random">Random</option>
                </select>
              </label>
            </div>
          </div>

          {/* Queue Mix, Reset Hour, Leech Threshold, Cloze Hint */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <label className="space-y-1">
              <span className="font-semibold text-[var(--text-secondary)] block">
                New cards vs reviews
              </span>
              <select
                value={studySettings.newCardMix}
                onChange={(e) =>
                  handleUpdateGlobalStudy({ newCardMix: e.target.value as NewCardMix })
                }
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)]"
              >
                <option value="first">Show new cards first</option>
                <option value="mixed">Mix evenly with reviews</option>
                <option value="after">Show after reviews</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-[var(--text-secondary)] block">
                Next day starts at (local)
              </span>
              <select
                value={studySettings.dayResetHour}
                onChange={(e) =>
                  handleUpdateGlobalStudy({ dayResetHour: Number(e.target.value) })
                }
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
              >
                {Array.from({ length: 24 }, (_, h) => {
                  const label = new Date(2026, 0, 1, h, 0).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  });
                  return (
                    <option key={h} value={h}>
                      {label}
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-[var(--text-secondary)] block">
                Leech lapse threshold
              </span>
              <input
                type="number"
                min={1}
                max={100}
                value={studySettings.leechThreshold}
                onChange={(e) =>
                  handleUpdateGlobalStudy({
                    leechThreshold: Math.max(1, Math.round(Number(e.target.value) || 8)),
                  })
                }
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
              />
            </label>

            <label className="space-y-1">
              <span className="font-semibold text-[var(--text-secondary)] block">
                Cloze blank hint
              </span>
              <select
                value={studySettings.clozeHintMode}
                onChange={(e) =>
                  handleUpdateGlobalStudy({ clozeHintMode: e.target.value as ClozeHintMode })
                }
                className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)]"
              >
                <option value="meaning">Meaning (default)</option>
                <option value="reading">Reading</option>
                <option value="both">Meaning + Reading</option>
                <option value="none">No hint</option>
              </select>
            </label>
          </div>

          {/* FSRS Retention Slider, Max Interval, Fuzz */}
          <div className="pt-4 border-t border-[var(--border)] space-y-4 text-xs">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="desired-retention-slider"
                  className="font-semibold text-[var(--text)]"
                >
                  Desired retention
                </label>
                <span className="font-mono font-bold text-sm text-indigo-600 dark:text-indigo-400 tabular-nums">
                  {studySettings.desiredRetention.toFixed(2)} ({Math.round(studySettings.desiredRetention * 100)}%)
                </span>
              </div>
              <input
                id="desired-retention-slider"
                type="range"
                min={0.7}
                max={0.97}
                step={0.01}
                value={studySettings.desiredRetention}
                onChange={(e) =>
                  handleUpdateGlobalStudy({ desiredRetention: Number(e.target.value) })
                }
                className="w-full accent-indigo-600 cursor-pointer"
              />
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                Target recall probability when a card becomes due (default 0.90). Higher values schedule shorter intervals and more daily reviews. Changes only affect future scheduling.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Maximum interval (days)
                </span>
                <input
                  type="number"
                  min={1}
                  max={36500}
                  value={studySettings.maximumInterval}
                  onChange={(e) =>
                    handleUpdateGlobalStudy({
                      maximumInterval: Math.max(1, Math.round(Number(e.target.value) || 36500)),
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
                />
              </label>

              <div className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Interval fuzzing
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateGlobalStudy({ enableFuzz: !studySettings.enableFuzz })
                  }
                  className={`w-full min-h-[40px] px-3 py-1.5 rounded-xl border font-semibold flex items-center justify-between transition ${
                    studySettings.enableFuzz
                      ? 'border-emerald-500 bg-emerald-50/70 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-[var(--border)] text-[var(--text-muted)]'
                  }`}
                >
                  <span>
                    {studySettings.enableFuzz
                      ? 'Enabled (slight random jitter prevents clumping)'
                      : 'Disabled (exact intervals)'}
                  </span>
                  <span className="font-bold">{studySettings.enableFuzz ? 'ON' : 'OFF'}</span>
                </button>
              </div>
            </div>

            {/* Daily Goal & Streak Settings */}
            <div className="pt-4 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Daily goal (reviews)
                </span>
                <input
                  type="number"
                  min={1}
                  max={9999}
                  value={studySettings.dailyGoalReviews}
                  onChange={(e) =>
                    handleUpdateGlobalStudy({
                      dailyGoalReviews: Math.max(1, Math.round(Number(e.target.value) || 30)),
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
                />
              </label>

              <label className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Streak min reviews / day
                </span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={studySettings.streakMinReviews}
                  onChange={(e) =>
                    handleUpdateGlobalStudy({
                      streakMinReviews: Math.max(1, Math.round(Number(e.target.value) || 1)),
                    })
                  }
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
                />
              </label>

              <div className="space-y-1">
                <span className="font-semibold text-[var(--text-secondary)] block">
                  Streak freeze (1 skipped day / week)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateGlobalStudy({
                      streakFreezeEnabled: !studySettings.streakFreezeEnabled,
                    })
                  }
                  className={`w-full min-h-[40px] px-3 py-1.5 rounded-xl border font-semibold flex items-center justify-between transition ${
                    studySettings.streakFreezeEnabled
                      ? 'border-emerald-500 bg-emerald-50/70 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-[var(--border)] text-[var(--text-muted)]'
                  }`}
                >
                  <span>{studySettings.streakFreezeEnabled ? 'Enabled (1/week)' : 'Disabled'}</span>
                  <span className="font-bold">
                    {studySettings.streakFreezeEnabled ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>
            </div>

            {/* Per-language Level display & word coloring toggles */}
            {(() => {
              const targetPack = getLanguagePack(levelSettingsLangId);
              const showLevels = showLevelsByLang[levelSettingsLangId] !== false;
              const colorByLevel = colorByLevelByLang[levelSettingsLangId] === true;
              const systemInfo = levelLangState?.systemInfo;
              const systemName = systemInfo?.systemName || targetPack.levelSystem.name;
              const levelsList = systemInfo?.system.levels || targetPack.levelSystem.levels;
              const isApprox =
                systemInfo?.isApproximateFrequency ??
                (targetPack.id !== 'ja' && targetPack.id !== 'zh');

              return (
                <div className="pt-4 border-t border-[var(--border)] space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <span className="text-xs font-bold text-[var(--text)] block">
                        Levels & Word Colouring (Per Language)
                      </span>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        Active system for {targetPack.name}: <span className="font-semibold text-[var(--text-secondary)]">{systemName}</span>
                        {isApprox ? ` — ${FREQUENCY_LEVEL_DISCLAIMER}` : ''}
                      </p>
                    </div>
                    <select
                      aria-label="Language for level settings"
                      value={levelSettingsLangId}
                      onChange={(e) => setLevelSettingsLangId(e.target.value)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-semibold text-[var(--text)] shrink-0"
                    >
                      {allPacks.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.flagEmoji} {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-3.5 rounded-2xl bg-[var(--surface-muted)]/60 border border-[var(--border)] flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <span className="text-xs font-semibold text-[var(--text)] block">
                          Show levels
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] block">
                          Display {systemName} badges on {targetPack.name} popups, cards, reviews, and text stats.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowLevelsForLanguage(levelSettingsLangId, !showLevels);
                          setStudySavedToast(true);
                          setTimeout(() => setStudySavedToast(false), 1800);
                        }}
                        className={`px-4 py-1.5 rounded-xl border text-xs font-bold transition shrink-0 ${
                          showLevels
                            ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                            : 'border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)]'
                        }`}
                      >
                        {showLevels ? 'ON' : 'OFF'}
                      </button>
                    </div>

                    <div className="p-3.5 rounded-2xl bg-[var(--surface-muted)]/60 border border-[var(--border)] flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <span className="text-xs font-semibold text-[var(--text)] block">
                          Colour words by level
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] block">
                          Underline {targetPack.name} words in the Reader using {systemName} colours (off by default).
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setColorByLevelForLanguage(levelSettingsLangId, !colorByLevel);
                          setStudySavedToast(true);
                          setTimeout(() => setStudySavedToast(false), 1800);
                        }}
                        className={`px-4 py-1.5 rounded-xl border text-xs font-bold transition shrink-0 ${
                          colorByLevel
                            ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)] dark:border-indigo-500 shadow-xs'
                            : 'border-[var(--border)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)]'
                        }`}
                      >
                        {colorByLevel ? 'ON' : 'OFF'}
                      </button>
                    </div>
                  </div>

                  {/* Level color legend preview for the selected language */}
                  <div className="flex items-center gap-2 flex-wrap text-[11px]">
                    <span className="text-[var(--text-muted)] text-[10px] font-semibold uppercase">
                      {systemName} preview:
                    </span>
                    {levelsList.map((lvl) => {
                      const pres = getLevelBadgePresentation(levelSettingsLangId, lvl.code);
                      return (
                        <span
                          key={lvl.code}
                          className={`px-2 py-0.5 rounded-md font-bold ${
                            pres?.pillClass || 'bg-slate-100 text-slate-700'
                          } ${pres?.underlineClass || ''}`}
                        >
                          {lvl.label}
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
          </div>
        </section>

        {/* Speech & Listening Cards (Web Speech API) */}
        {(() => {
          const activePack = getLanguagePack(activeLanguageId);
          const ttsCode = activePack.ttsCode || 'ja-JP';
          const compatibleVoices = getVoicesForLanguage(availableVoices, ttsCode);
          const savedVoiceId =
            studySettings.speechVoiceByLang[activePack.id] ||
            studySettings.speechVoiceByLang[ttsCode] ||
            '';
          const voiceSelection = selectVoiceForSpeech({
            voices: availableVoices,
            ttsCode,
            preferredVoiceId: savedVoiceId,
            isOnline,
          });
          const samplePhrase =
            activePack.sampleTestPhrase || 'Hello, this is a speech synthesis test.';

          const handleTestSpeech = () => {
            if (isTestingSpeech) {
              stopActiveSpeech();
              setIsTestingSpeech(false);
              return;
            }
            setSpeechTestError(null);
            setIsTestingSpeech(true);
            speakWithReliability({
              text: samplePhrase,
              ttsCode,
              preferredVoiceId: savedVoiceId || undefined,
              rate: studySettings.speechRate,
              isOnline,
              onEnd: () => setIsTestingSpeech(false),
              onError: (msg) => {
                setIsTestingSpeech(false);
                setSpeechTestError(msg);
              },
            });
          };

          return (
            <section
              aria-label="Speech Settings"
              className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
                    <Volume2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                    <span>Speech</span>
                  </h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Text-to-speech voice, playback speed, and listening card audio for {activePack.flagEmoji}{' '}
                    {activePack.name} ({ttsCode}).
                  </p>
                </div>

                {ttsSupported && (
                  <button
                    type="button"
                    onClick={refreshSpeechVoices}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--border)] text-xs font-semibold text-[var(--text)] inline-flex items-center gap-1.5 self-start sm:self-auto"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingVoices ? 'animate-spin' : ''}`} />
                    <span>Refresh voices</span>
                  </button>
                )}
              </div>

              {!ttsSupported ? (
                <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Text-to-speech is not supported in this browser</span>
                  </div>
                  <p className="leading-relaxed opacity-90">
                    The browser Web Speech API (speechSynthesis) is unavailable in this environment, so listening card creation is hidden and audio playback is disabled. Use a modern Chromium, Safari, or Firefox browser with system TTS enabled to study listening cards.
                  </p>
                </div>
              ) : (
                <div className="space-y-5 text-xs">
                  {/* Offline / Local voice notice */}
                  {!isOnline && voiceSelection.offlineBlocked && (
                    <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 space-y-1">
                      <div className="font-bold flex items-center gap-1.5">
                        <WifiOff className="w-4 h-4 shrink-0" />
                        <span>Offline: only network voices are available</span>
                      </div>
                      <p className="leading-relaxed">
                        The installed voices for {activePack.name} ({ttsCode}) require an internet connection, so listening card audio cannot play offline. Connect to the internet or download an offline device voice using the instructions below.
                      </p>
                    </div>
                  )}

                  {!isOnline && !voiceSelection.offlineBlocked && voiceSelection.usedLocalFallback && (
                    <div className="p-3.5 rounded-2xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200 flex items-start gap-2">
                      <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Offline mode: your preferred voice is network-only, so playback will automatically use local offline voice <strong>{voiceSelection.voice?.name}</strong>.
                      </span>
                    </div>
                  )}

                  {/* Missing voice warning + Android / Windows instructions */}
                  {!isLoadingVoices && compatibleVoices.length === 0 && (
                    <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-200 space-y-3">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>
                          No TTS voice installed for {activePack.name} ({ttsCode})
                        </span>
                      </div>
                      <p className="leading-relaxed">
                        Your browser did not report any voice matching {ttsCode}. Install a system voice for this language, then click Refresh voices:
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {[VOICE_INSTALL_GUIDES.android, VOICE_INSTALL_GUIDES.windows].map((guide) => (
                          <div
                            key={guide.title}
                            className="p-3 rounded-xl bg-[var(--surface)]/80 border border-amber-200/80 dark:border-amber-800/60 space-y-1.5"
                          >
                            <div className="font-bold text-[var(--text)]">{guide.title}</div>
                            <ol className="list-decimal list-inside space-y-1 text-[11px] text-[var(--text-secondary)]">
                              {guide.steps.map((step, i) => (
                                <li key={i}>{step}</li>
                              ))}
                            </ol>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Voice picker */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <label className="space-y-1.5">
                      <span className="font-semibold text-[var(--text-secondary)] block">
                        Voice for {activePack.name} ({ttsCode})
                      </span>
                      <select
                        value={savedVoiceId}
                        onChange={(e) => {
                          const voiceId = e.target.value;
                          const nextMap = { ...studySettings.speechVoiceByLang };
                          if (voiceId) {
                            nextMap[activePack.id] = voiceId;
                            nextMap[ttsCode] = voiceId;
                          } else {
                            delete nextMap[activePack.id];
                            delete nextMap[ttsCode];
                          }
                          handleUpdateGlobalStudy({ speechVoiceByLang: nextMap });
                        }}
                        aria-label={`Voice for ${activePack.name}`}
                        className="w-full min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)]"
                      >
                        <option value="">
                          Auto (Prefer local offline voice when available)
                        </option>
                        {compatibleVoices.map((v) => (
                          <option key={v.voiceURI} value={v.voiceURI}>
                            {v.name} · {v.lang} · {v.localService ? 'Local' : 'Network'}
                          </option>
                        ))}
                      </select>
                      {compatibleVoices.length > 0 && (
                        <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {compatibleVoices.length} voice{compatibleVoices.length === 1 ? '' : 's'} available (
                          {voiceSelection.localVoices.length} local offline)
                        </p>
                      )}
                    </label>

                    {/* Auto-play toggle */}
                    <div className="space-y-1.5">
                      <span className="font-semibold text-[var(--text-secondary)] block">
                        Auto-play on listening cards
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateGlobalStudy({
                            listeningAutoPlay: !studySettings.listeningAutoPlay,
                          })
                        }
                        className={`w-full min-h-[42px] px-3 py-1.5 rounded-xl border font-semibold flex items-center justify-between transition ${
                          studySettings.listeningAutoPlay
                            ? 'border-emerald-500 bg-emerald-50/70 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : 'border-[var(--border)] text-[var(--text-muted)]'
                        }`}
                      >
                        <span>
                          {studySettings.listeningAutoPlay
                            ? 'Speak automatically when card appears'
                            : 'Manual play only'}
                        </span>
                        <span className="font-bold">
                          {studySettings.listeningAutoPlay ? 'ON' : 'OFF'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Speech speed slider & Test button */}
                  <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-4 items-end pt-1">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor="speech-rate-slider"
                          className="font-semibold text-[var(--text-secondary)]"
                        >
                          Default playback speed
                        </label>
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                          {studySettings.speechRate.toFixed(2)}x
                        </span>
                      </div>
                      <input
                        id="speech-rate-slider"
                        type="range"
                        min={0.5}
                        max={1.5}
                        step={0.05}
                        value={studySettings.speechRate}
                        onChange={(e) =>
                          handleUpdateGlobalStudy({ speechRate: Number(e.target.value) })
                        }
                        className="w-full accent-indigo-600 cursor-pointer"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={handleTestSpeech}
                      className="min-h-[44px] px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold inline-flex items-center justify-center gap-2 transition shrink-0"
                    >
                      {isTestingSpeech ? (
                        <>
                          <StopIcon className="w-4 h-4 fill-current" />
                          <span>Stop Test</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-4 h-4 fill-current" />
                          <span>Test Voice</span>
                        </>
                      )}
                    </button>
                  </div>

                  {speechTestError && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-center justify-between gap-3 text-rose-800 dark:text-rose-200">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
                        <span>{speechTestError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={handleTestSpeech}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold shrink-0"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })()}

        {/* Local-First JSON Backup & Restore */}
        <div className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-4">
          <div className="space-y-1">
            <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
              <FileJson className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              Full JSON Backup & Restore
            </h2>
            <p className="text-xs text-[var(--text-muted)] max-w-xl leading-relaxed">
              LinguaForge operates 100% locally on your machine. You own your data.
              Export complete snapshots of your library, word statuses, flashcards, and history at any time.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <button
              onClick={downloadBackupFile}
              className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-600/20 transition active:scale-95"
            >
              <Download className="w-4 h-4" />
              Download JSON Backup File
            </button>

            <label className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[var(--text)] font-bold text-xs cursor-pointer transition">
              <Upload className="w-4 h-4 text-indigo-500" />
              {isRestoring ? 'Restoring...' : 'Restore from JSON Backup'}
              <input
                type="file"
                accept=".json"
                onChange={handleRestoreFile}
                disabled={isRestoring}
                className="hidden"
              />
            </label>
          </div>

          <div className="pt-2 border-t border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5 text-xs">
              <div className="font-bold text-[var(--text)]">Anki &amp; Spreadsheet Flashcard Export</div>
              <div className="text-[var(--text-muted)]">
                Export your vocabulary decks as Anki 2.1 `.apkg` packages or CSV/TSV files.
              </div>
            </div>
            <Link
              to="/export"
              className="inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--surface)] text-[var(--text)] font-bold text-xs transition shrink-0"
            >
              <FileArchive className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Export Cards (.apkg / CSV)</span>
            </Link>
          </div>

          {restoreMessage && (
            <div
              className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 ${
                restoreMessage.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
              }`}
            >
              {restoreMessage.type === 'success' ? (
                <CheckCircle className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{restoreMessage.text}</span>
            </div>
          )}
        </div>

        {/* Analytics Event Log Inspector */}
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <h2 className="font-bold text-base text-slate-900 dark:text-white flex items-center gap-2">
                <Activity className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                Local Analytics Event Log
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tracking user interactions locally for learning analytics ({eventLogs.length} events stored)
              </p>
            </div>

            <button
              onClick={() => setShowEventInspector(!showEventInspector)}
              className="text-xs font-semibold px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              {showEventInspector ? 'Hide Events' : 'View Events'}
            </button>
          </div>

          {showEventInspector && (
            <div className="space-y-3 pt-2">
              <div className="flex justify-between items-center text-xs">
                <span className="font-semibold text-slate-400">Recent 50 Events</span>
                <button
                  onClick={async () => {
                    await clearEventLogs();
                    setEventLogs([]);
                  }}
                  className="text-rose-600 hover:underline"
                >
                  Clear Event Log
                </button>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1.5 font-mono text-[11px] bg-slate-50 dark:bg-slate-950 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                {eventLogs.length === 0 ? (
                  <div className="text-slate-400 text-center py-4">No events logged yet.</div>
                ) : (
                  eventLogs.map((e, idx) => (
                    <div key={idx} className="flex items-center justify-between py-1 border-b border-slate-200/50 dark:border-slate-800/50">
                      <span className="text-indigo-600 dark:text-indigo-400 font-bold">{e.type}</span>
                      <span className="text-slate-400">{new Date(e.timestamp).toLocaleTimeString()}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* Danger Zone */}
        <div className="p-6 rounded-3xl bg-rose-50/50 dark:bg-rose-950/20 border border-rose-200/60 dark:border-rose-900/40 space-y-3">
          <h2 className="font-bold text-sm text-rose-800 dark:text-rose-300 flex items-center gap-2">
            <Trash2 className="w-4 h-4" />
            Reset Local Application Data
          </h2>
          <p className="text-xs text-rose-700/80 dark:text-rose-400">
            Permanently purges all IndexedDB data in your browser.
          </p>
          <button
            onClick={handleClearAllData}
            className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl transition shadow-sm"
          >
            Clear All IndexedDB Tables
          </button>
        </div>

        {/* Developer Options Toggle & Section */}
        <section
          aria-label="Developer Options"
          className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-4"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
                <Wrench className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <span>Developer Options</span>
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Reveals tokenizer diagnostics, pack sub-pack/source details, and synthetic chart preview tools.
              </p>
            </div>

            <button
              type="button"
              onClick={() =>
                handleUpdateDeveloperSettings({
                  showDeveloperTools: !devSettings.showDeveloperTools,
                })
              }
              className={`min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-bold transition shrink-0 ${
                devSettings.showDeveloperTools
                  ? 'border-indigo-600 bg-[var(--accent-subtle)] text-[var(--accent-text)]'
                  : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)]'
              }`}
            >
              {devSettings.showDeveloperTools ? 'Developer Options: ON' : 'Developer Options: OFF'}
            </button>
          </div>

          {devSettings.showDeveloperTools && (
            <div className="pt-4 border-t border-[var(--border)] space-y-4 text-xs">
              {/* Hosted Catalog Manifest URL */}
              <div className="p-3.5 rounded-2xl bg-[var(--surface-muted)]/70 border border-[var(--border)] space-y-2.5">
                <div className="space-y-0.5">
                  <label
                    htmlFor="hosted-manifest-url-input"
                    className="font-bold text-[var(--text)] block"
                  >
                    Hosted Catalog Manifest URL
                  </label>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Configurable address for downloading language dictionaries, frequency lists, and credits.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="hosted-manifest-url-input"
                    type="url"
                    value={manifestUrlInput}
                    onChange={(e) => setManifestUrlInput(e.target.value)}
                    placeholder={DEFAULT_HOSTED_MANIFEST_URL}
                    className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleSaveHostedManifestUrl}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition whitespace-nowrap"
                    >
                      Save URL
                    </button>
                    <button
                      type="button"
                      onClick={handleResetHostedManifestUrl}
                      className="min-h-[40px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[var(--text-secondary)] font-semibold transition whitespace-nowrap"
                    >
                      Reset Default
                    </button>
                  </div>
                </div>
                {manifestSavedToast && (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                    <CheckCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{manifestSavedToast}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl bg-[var(--surface-muted)]/70 border border-[var(--border)]">
                <div className="space-y-0.5">
                  <div className="font-bold text-[var(--text)]">Include demo data in Statistics</div>
                  <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    {demoStatus.hasDemoData
                      ? `${demoStatus.logCount.toLocaleString()} demo logs (${demoStatus.days} days, ${demoStatus.cardCount} synthetic cards) stored`
                      : 'No synthetic demo data generated yet.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleUpdateDeveloperSettings({
                      includeDemoData: !devSettings.includeDemoData,
                    })
                  }
                  className={`min-h-[38px] px-4 py-1.5 rounded-xl border font-bold transition shrink-0 ${
                    devSettings.includeDemoData
                      ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]'
                  }`}
                >
                  Include demo data: {devSettings.includeDemoData ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-semibold text-[var(--text-secondary)] block">
                    History span (days)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={730}
                    value={demoDays}
                    onChange={(e) =>
                      setDemoDays(Math.min(730, Math.max(1, Math.round(Number(e.target.value) || 90))))
                    }
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-[var(--text-secondary)] block">
                    Synthetic cards count
                  </span>
                  <input
                    type="number"
                    min={5}
                    max={500}
                    value={demoCardsCount}
                    onChange={(e) =>
                      setDemoCardsCount(
                        Math.min(500, Math.max(5, Math.round(Number(e.target.value) || 60)))
                      )
                    }
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] tabular-nums"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleGenerateDemoData}
                  disabled={isGeneratingDemo}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5"
                >
                  {isGeneratingDemo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Generate demo review history</span>
                </button>

                <button
                  type="button"
                  onClick={handleDeleteDemoData}
                  disabled={!demoStatus.hasDemoData || isGeneratingDemo}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-40 text-rose-700 dark:text-rose-300 font-bold"
                >
                  Delete all demo data
                </button>
              </div>

              {demoMessage && (
                <div className="p-3 rounded-xl bg-[var(--accent-subtle)] border border-indigo-500/30 text-[var(--accent-text)] font-medium">
                  {demoMessage}
                </div>
              )}

              {importWorkerStatus.unavailable && (
                <div
                  data-testid="settings-worker-unavailable-note"
                  className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importWorkerStatus.reason || 'Worker unavailable, using the main thread'}</span>
                </div>
              )}

              {/* Database Status Panel */}
              <div className="p-4 rounded-2xl bg-[var(--surface-muted)]/70 border border-[var(--border)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <h3 className="font-bold text-sm text-[var(--text)]">Database status</h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        runDbOptimizationJob({ force: true })
                          .then(() => refreshDatabaseStatus())
                          .catch(console.error);
                      }}
                      disabled={optProgress.status === 'running'}
                      className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] disabled:opacity-50 text-[11px] font-semibold text-[var(--text)] transition"
                    >
                      Re-run optimization
                    </button>
                    <button
                      type="button"
                      onClick={() => refreshDatabaseStatus()}
                      disabled={isLoadingDbStatus}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] disabled:opacity-50 text-[11px] font-semibold text-[var(--text)] transition"
                    >
                      <RefreshCw className={`w-3 h-3 ${isLoadingDbStatus ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="p-2.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                      Schema version
                    </div>
                    <div className="font-mono font-bold text-sm text-[var(--text)] mt-0.5">
                      v{dbStatus?.schemaVersion ?? db.verno ?? 16}{' '}
                      <span className="text-[11px] font-normal text-[var(--text-muted)]">
                        ({dbStatus?.isOpen ? 'open' : 'closed'})
                      </span>
                    </div>
                  </div>

                  <div className="p-2.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                      Background optimization
                    </div>
                    <div className="font-mono font-bold text-sm text-[var(--text)] mt-0.5">
                      {optProgress.status === 'running'
                        ? `Optimizing: ${optProgress.percent}%`
                        : optProgress.status === 'completed'
                        ? 'Completed (100%)'
                        : optProgress.status === 'error'
                        ? 'Error'
                        : 'Idle'}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                      Phase: {optProgress.phase} · {optProgress.processedRows.toLocaleString()} /{' '}
                      {optProgress.totalRows.toLocaleString()} rows
                    </div>
                  </div>

                  <div className="p-2.5 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                      Last error
                    </div>
                    {dbStatus?.lastError ? (
                      <div className="space-y-0.5 mt-0.5">
                        <div className="text-[11px] font-mono text-rose-700 dark:text-rose-300 break-words">
                          {dbStatus.lastError.message}
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                          <span>{new Date(dbStatus.lastError.timestamp).toLocaleString()}</span>
                          <button
                            type="button"
                            onClick={() => {
                              clearLastDbError();
                              refreshDatabaseStatus();
                            }}
                            className="text-indigo-600 dark:text-indigo-400 hover:underline font-semibold"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs font-medium text-emerald-700 dark:text-emerald-300 mt-0.5">
                        None
                      </div>
                    )}
                  </div>
                </div>

                {dbStatus && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      Table row counts ({dbStatus.totalRows.toLocaleString()} total rows)
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                      {Object.entries(dbStatus.tableCounts).map(([tableName, count]) => (
                        <div
                          key={tableName}
                          className="px-2.5 py-1.5 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-between gap-2"
                        >
                          <span className="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                            {tableName}
                          </span>
                          <span className="font-mono font-bold text-[11px] text-[var(--text)] tabular-nums">
                            {count.toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {importTimings.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      Import timings ({importTimings.length} recorded imports)
                    </div>
                    <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                      {importTimings.map((imp) => {
                        const durationText =
                          typeof imp.durationMs === 'number'
                            ? imp.durationMs < 1000
                              ? `${imp.durationMs}ms`
                              : `${(imp.durationMs / 1000).toFixed(2)}s`
                            : '—';
                        return (
                          <div
                            key={imp.importId}
                            className="px-2.5 py-1.5 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="font-mono font-bold uppercase text-indigo-600 dark:text-indigo-400 shrink-0">
                                {imp.languageCode}
                              </span>
                              <span className="truncate font-medium text-[var(--text)]">
                                {imp.fileName}
                              </span>
                              <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                                ({imp.kind})
                              </span>
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums">
                              <span className="text-[10px] text-[var(--text-muted)]">
                                {imp.entryCount.toLocaleString()} rows
                              </span>
                              <span className="font-bold text-[var(--text)]">{durationText}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* About */}
        <div className="p-6 rounded-3xl bg-[var(--surface)] border border-[var(--border)] shadow-xs space-y-4">
          <div className="space-y-1">
            <h2 className="font-bold text-base text-[var(--text)] flex items-center gap-2">
              <Info className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              About
            </h2>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Running build details for LinguaForge PWA. App updates download in the background and wait for you to click Reload without clearing stored data.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-2xl bg-[var(--surface-muted)] border border-[var(--border)] space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-muted)] block">
                App Version
              </span>
              <span className="font-mono font-bold text-sm text-[var(--text)]">
                v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'}
              </span>
            </div>

            <div className="p-3.5 rounded-2xl bg-[var(--surface-muted)] border border-[var(--border)] space-y-1">
              <span className="text-[11px] font-semibold text-[var(--text-muted)] block">
                Build Date
              </span>
              <span className="font-mono font-bold text-sm text-[var(--text)] block">
                {typeof __BUILD_DATE__ !== 'undefined'
                  ? new Date(__BUILD_DATE__).toLocaleString()
                  : 'Unknown'}
              </span>
              {typeof __BUILD_DATE__ !== 'undefined' && (
                <span className="font-mono text-[10px] text-[var(--text-muted)] block">
                  {__BUILD_DATE__}
                </span>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
