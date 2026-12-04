import { create } from 'zustand';
import { db, type DocumentItem, type WordStatusType } from '../db/db';
import { ensureDefaultDeck } from '../db/cards';
import { getInstalledLanguageIds } from '../core/packManager';
import { logEvent } from '../core/eventLogger';
import { DEFAULT_GEMINI_MODEL, getStoredModel, setStoredModel } from '../ai/gemini';

import type { ZhPinyinMode } from '../core/pinyinUtils';
import { getStudySettings, saveStudySettings } from '../core/studySettings';
export type { ZhPinyinMode };

export type FuriganaMode = 'always' | 'hover' | 'never';
export type KoRomanizationMode = 'rr' | 'off';
export type FontSize = 'sm' | 'md' | 'lg' | 'xl';
export type AppTheme = 'dark' | 'light' | 'system';

interface AppState {
  activeLanguageId: string;
  installedLanguageIds: string[];
  theme: AppTheme;
  furiganaMode: FuriganaMode;
  zhPinyinMode: ZhPinyinMode;
  zhToneColors: boolean;
  koRomanizationMode: KoRomanizationMode;
  colorCodingEnabled: boolean;
  jlptUnderlineEnabled: boolean;
  showLevelsByLang: Record<string, boolean>;
  colorByLevelByLang: Record<string, boolean>;
  fontSize: FontSize;
  activeDocumentId: number | null;
  activeDocument: DocumentItem | null;
  wordStatuses: Record<string, WordStatusType>;
  isLoadingStatuses: boolean;

  geminiModel: string;

  // Actions
  setActiveLanguage: (langId: string) => Promise<void>;
  refreshInstalledLanguages: () => Promise<void>;
  setTheme: (theme: AppTheme) => Promise<void>;
  setFuriganaMode: (mode: FuriganaMode) => Promise<void>;
  setZhPinyinMode: (mode: ZhPinyinMode) => Promise<void>;
  setZhToneColors: (enabled: boolean) => Promise<void>;
  setKoRomanizationMode: (mode: KoRomanizationMode) => Promise<void>;
  setColorCodingEnabled: (enabled: boolean) => Promise<void>;
  setJlptUnderlineEnabled: (enabled: boolean) => Promise<void>;
  setShowLevelsForLanguage: (langId: string, enabled: boolean) => Promise<void>;
  setColorByLevelForLanguage: (langId: string, enabled: boolean) => Promise<void>;
  setFontSize: (size: FontSize) => Promise<void>;
  setGeminiModel: (model: string) => Promise<void>;
  setActiveDocument: (doc: DocumentItem | null) => void;
  loadInitialSettings: () => Promise<void>;
  loadWordStatuses: (langId?: string) => Promise<void>;
  setWordStatus: (word: string, status: WordStatusType) => Promise<void>;
  recordLookup: (word: string, reading?: string, meaning?: string, docId?: number, docTitle?: string, sentence?: string) => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  activeLanguageId: 'ja',
  installedLanguageIds: ['ja'],
  theme: (typeof localStorage !== 'undefined' && (localStorage.getItem('linguaforge_theme') as AppTheme)) || 'system',
  furiganaMode: 'always',
  zhPinyinMode: 'marks',
  zhToneColors: false,
  koRomanizationMode: 'off',
  colorCodingEnabled: true,
  jlptUnderlineEnabled: false,
  showLevelsByLang: {},
  colorByLevelByLang: {},
  fontSize: 'md',
  activeDocumentId: null,
  activeDocument: null,
  wordStatuses: {},
  isLoadingStatuses: false,
  geminiModel: DEFAULT_GEMINI_MODEL,

  setActiveLanguage: async (langId: string) => {
    const currentDoc = get().activeDocument;
    if (currentDoc && currentDoc.languageId !== langId) {
      set({ activeLanguageId: langId, activeDocument: null, activeDocumentId: null });
    } else {
      set({ activeLanguageId: langId });
    }
    await db.settings.put({ key: 'activeLanguageId', value: langId });
    await ensureDefaultDeck(langId).catch(() => {});
    await get().loadWordStatuses(langId);
    await logEvent('language_changed', { langId });
  },

  refreshInstalledLanguages: async () => {
    try {
      const ids = await getInstalledLanguageIds();
      set({ installedLanguageIds: ids });
    } catch {
      // Keep existing state on error
    }
  },

  setTheme: async (theme: AppTheme) => {
    set({ theme });
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('linguaforge_theme', theme);
      }
    } catch (e) {}
    await db.settings.put({ key: 'theme', value: theme });
    applyThemeToDocument(theme);
    await logEvent('theme_changed', { theme });
  },

  setFuriganaMode: async (mode: FuriganaMode) => {
    set({ furiganaMode: mode });
    await db.settings.put({ key: 'furiganaMode', value: mode });
    await logEvent('furigana_mode_changed', { mode });
  },

  setZhPinyinMode: async (mode: ZhPinyinMode) => {
    set({ zhPinyinMode: mode });
    await db.settings.put({ key: 'zhPinyinMode', value: mode });
    await logEvent('zh_pinyin_mode_changed', { mode });
  },

  setZhToneColors: async (enabled: boolean) => {
    set({ zhToneColors: enabled });
    await db.settings.put({ key: 'zhToneColors', value: enabled });
    await logEvent('zh_tone_colors_changed', { enabled });
  },

  setKoRomanizationMode: async (mode: KoRomanizationMode) => {
    set({ koRomanizationMode: mode });
    await db.settings.put({ key: 'koRomanizationMode', value: mode });
    await logEvent('ko_romanization_mode_changed', { mode });
  },

  setColorCodingEnabled: async (enabled: boolean) => {
    set({ colorCodingEnabled: enabled });
    await db.settings.put({ key: 'colorCodingEnabled', value: enabled });
  },

  setJlptUnderlineEnabled: async (enabled: boolean) => {
    await get().setColorByLevelForLanguage('ja', enabled);
  },

  setShowLevelsForLanguage: async (langId: string, enabled: boolean) => {
    const nextMap = { ...get().showLevelsByLang, [langId]: enabled };
    set({ showLevelsByLang: nextMap });
    const saved = await saveStudySettings({ showLevelsByLang: nextMap });
    set({ showLevelsByLang: saved.showLevelsByLang });
    await logEvent('show_levels_changed', { langId, enabled });
  },

  setColorByLevelForLanguage: async (langId: string, enabled: boolean) => {
    const nextMap = { ...get().colorByLevelByLang, [langId]: enabled };
    set({
      colorByLevelByLang: nextMap,
      ...(langId === 'ja' ? { jlptUnderlineEnabled: enabled } : {}),
    });
    const saved = await saveStudySettings({ colorByLevelByLang: nextMap });
    set({
      colorByLevelByLang: saved.colorByLevelByLang,
      ...(langId === 'ja' ? { jlptUnderlineEnabled: saved.colorByLevelByLang.ja === true } : {}),
    });
    if (langId === 'ja') {
      await db.settings.put({ key: 'jlptUnderlineEnabled', value: enabled });
    }
    await logEvent('color_by_level_changed', { langId, enabled });
  },

  setFontSize: async (fontSize: FontSize) => {
    set({ fontSize });
    await db.settings.put({ key: 'fontSize', value: fontSize });
  },

  setGeminiModel: async (model: string) => {
    const cleanModel = model.trim() || DEFAULT_GEMINI_MODEL;
    set({ geminiModel: cleanModel });
    await setStoredModel(cleanModel);
  },

  setActiveDocument: (doc: DocumentItem | null) => {
    set({
      activeDocument: doc,
      activeDocumentId: doc?.id ?? null,
    });
  },

  loadInitialSettings: async () => {
    try {
      const langSetting = await db.settings.get('activeLanguageId');
      const themeSetting = await db.settings.get('theme');
      const furiganaSetting = await db.settings.get('furiganaMode');
      const zhPinyinSetting = await db.settings.get('zhPinyinMode');
      const zhToneColorsSetting = await db.settings.get('zhToneColors');
      const koRomanizationSetting = await db.settings.get('koRomanizationMode');
      const colorSetting = await db.settings.get('colorCodingEnabled');
      const jlptUnderlineSetting = await db.settings.get('jlptUnderlineEnabled');
      const fontSetting = await db.settings.get('fontSize');
      const storedModel = await getStoredModel();

      const localTheme = typeof localStorage !== 'undefined' ? (localStorage.getItem('linguaforge_theme') as AppTheme) : null;
      const activeLang = langSetting?.value || 'ja';
      const activeTheme: AppTheme = (themeSetting?.value || localTheme || 'system') as AppTheme;
      const activeFurigana = furiganaSetting?.value || 'always';
      const activeZhPinyin: ZhPinyinMode =
        zhPinyinSetting?.value === 'numbers' || zhPinyinSetting?.value === 'off'
          ? zhPinyinSetting.value
          : 'marks';
      const activeZhToneColors = Boolean(zhToneColorsSetting?.value);
      const activeKoRomanization: KoRomanizationMode =
        koRomanizationSetting?.value === 'rr' ? 'rr' : 'off';
      const activeColor = colorSetting?.value !== undefined ? colorSetting.value : true;
      const activeJlptUnderline = jlptUnderlineSetting?.value !== undefined ? Boolean(jlptUnderlineSetting.value) : false;
      const activeFont = fontSetting?.value || 'md';
      const study = await getStudySettings();
      const showLevelsByLang = { ...(study.showLevelsByLang || {}) };
      const colorByLevelByLang = { ...(study.colorByLevelByLang || {}) };
      if (colorByLevelByLang.ja === undefined && activeJlptUnderline) {
        colorByLevelByLang.ja = true;
      }

      set({
        activeLanguageId: activeLang,
        theme: activeTheme,
        furiganaMode: activeFurigana,
        zhPinyinMode: activeZhPinyin,
        zhToneColors: activeZhToneColors,
        koRomanizationMode: activeKoRomanization,
        colorCodingEnabled: activeColor,
        jlptUnderlineEnabled: colorByLevelByLang.ja === true,
        showLevelsByLang,
        colorByLevelByLang,
        fontSize: activeFont,
        geminiModel: storedModel || DEFAULT_GEMINI_MODEL,
      });

      applyThemeToDocument(activeTheme);
      await ensureDefaultDeck(activeLang).catch(() => {});
      await get().refreshInstalledLanguages();
      await get().loadWordStatuses(activeLang);
    } catch (err) {
      console.error('Failed to load initial settings:', err);
    }
  },

  loadWordStatuses: async (langId?: string) => {
    const targetLang = langId || get().activeLanguageId;
    set({ isLoadingStatuses: true });
    try {
      const items = await db.wordStatuses.where('languageId').equals(targetLang).toArray();
      const statusMap: Record<string, WordStatusType> = {};
      for (const item of items) {
        statusMap[item.word] = item.status;
      }
      set({ wordStatuses: statusMap, isLoadingStatuses: false });
    } catch {
      set({ isLoadingStatuses: false });
    }
  },

  setWordStatus: async (word: string, status: WordStatusType) => {
    const langId = get().activeLanguageId;
    await db.wordStatuses.put({
      word,
      languageId: langId,
      status,
      updatedAt: Date.now(),
    });

    set((state) => ({
      wordStatuses: {
        ...state.wordStatuses,
        [word]: status,
      },
    }));

    await logEvent('word_status_updated', { word, status, langId });
  },

  recordLookup: async (word: string, reading?: string, meaning?: string, docId?: number, docTitle?: string, sentence?: string) => {
    const langId = get().activeLanguageId;
    const existing = await db.lookups.where({ word, languageId: langId }).first();

    if (existing && existing.id) {
      await db.lookups.update(existing.id, {
        count: existing.count + 1,
        timestamp: Date.now(),
        documentId: docId || existing.documentId,
        documentTitle: docTitle || existing.documentTitle,
        surroundingSentence: sentence || existing.surroundingSentence,
      });
    } else {
      await db.lookups.add({
        word,
        reading,
        meaning,
        languageId: langId,
        documentId: docId,
        documentTitle: docTitle,
        surroundingSentence: sentence,
        timestamp: Date.now(),
        count: 1,
      });
    }

    // Automatically mark as 'learning' if not known
    const currentStatus = get().wordStatuses[word];
    if (!currentStatus || currentStatus === 'new') {
      await get().setWordStatus(word, 'learning');
    }

    await logEvent('word_lookup', { word, docId, langId });
  },
}));

let mediaQueryListenerAttached = false;

export function applyThemeToDocument(theme: AppTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isDark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  if (isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }

  // Update meta theme-color
  try {
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', isDark ? '#090d16' : '#f8fafc');
  } catch (e) {}

  // Listen to system theme changes dynamically when theme === 'system'
  if (typeof window !== 'undefined' && window.matchMedia && !mediaQueryListenerAttached) {
    mediaQueryListenerAttached = true;
    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => {
        const currentTheme = useAppStore.getState().theme;
        if (currentTheme === 'system') {
          applyThemeToDocument('system');
        }
      };
      if (mq.addEventListener) {
        mq.addEventListener('change', listener);
      } else if ((mq as any).addListener) {
        (mq as any).addListener(listener);
      }
    } catch (e) {}
  }
}
