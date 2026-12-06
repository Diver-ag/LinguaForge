import { db, type CardItem, type FlashcardItem } from '../db/db';
import { ensureAllDefaultDecks, ensureDefaultDeck } from '../db/cards';
import { logEvent } from './eventLogger';
import {
  DEVELOPER_SETTINGS_KEY,
  HOSTED_MANIFEST_CACHE_KEY,
  LEGACY_HOSTED_MANIFEST_CACHE_KEY,
  PACK_MANIFEST_URL_KEY,
  clearHostedManifestCache,
  isFormerDefaultHostedManifestUrl,
  migrateHostedManifestUrlSettings,
} from './studySettings';

export interface LinguaForgeBackupData {
  version: number;
  appName: string;
  exportedAt: string;
  documents: any[];
  wordStatuses: any[];
  lookups: any[];
  settings: any[];
  flashcards: any[];
  decks?: any[];
  cards?: any[];
  reviewLogs?: any[];
  exportHistory?: any[];
  installedLanguagePacks?: any[];
  customPackAssets?: any[];
  languagePackMetadata?: {
    installedLanguageIds: string[];
    versions: Record<string, string>;
    activeLanguageId: string;
    manifestUrl?: string;
    developerMode: boolean;
  };
  eventLogs: any[];
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function resolveBackupCustomManifestUrl(
  rawSettings: any[] | undefined,
  metaManifestUrl?: string
): string | undefined {
  const list = Array.isArray(rawSettings) ? rawSettings : [];
  const devVal = list.find((s) => s?.key === DEVELOPER_SETTINGS_KEY)?.value;
  const packVal = list.find((s) => s?.key === PACK_MANIFEST_URL_KEY)?.value;

  const devExplicitlyNotCustom = devVal?.hostedManifestUrlIsCustom === false;
  if (!devExplicitlyNotCustom && typeof devVal?.hostedManifestUrl === 'string') {
    const trimmed = devVal.hostedManifestUrl.trim();
    if (trimmed && !isFormerDefaultHostedManifestUrl(trimmed)) {
      return trimmed;
    }
  }

  if (!devExplicitlyNotCustom && typeof packVal === 'string') {
    const trimmed = packVal.trim();
    if (trimmed && !isFormerDefaultHostedManifestUrl(trimmed)) {
      return trimmed;
    }
  }

  if (!devExplicitlyNotCustom && typeof metaManifestUrl === 'string') {
    const trimmed = metaManifestUrl.trim();
    if (trimmed && !isFormerDefaultHostedManifestUrl(trimmed)) {
      return trimmed;
    }
  }

  return undefined;
}

export async function exportFullBackup(): Promise<string> {
  const [
    documents,
    wordStatuses,
    lookups,
    settings,
    flashcards,
    decks,
    cards,
    reviewLogs,
    exportHistory,
    installedLanguagePacks,
    customPackAssets,
    eventLogs,
  ] = await Promise.all([
    db.documents.toArray(),
    db.wordStatuses.toArray(),
    db.lookups.toArray(),
    db.settings.toArray(),
    db.flashcards.toArray(),
    db.decks.toArray(),
    db.cards.toArray(),
    db.reviewLogs.toArray(),
    db.exportHistory.toArray(),
    db.installedPacks.toArray(),
    db.customPackAssets.toArray().catch(() => []),
    db.eventLogs.toArray(),
  ]);

  const customManifestUrl = resolveBackupCustomManifestUrl(settings);

  const cleanSettings = settings
    .filter(
      (s) =>
        s.key !== 'demoSyntheticMeta' &&
        s.key !== PACK_MANIFEST_URL_KEY &&
        s.key !== HOSTED_MANIFEST_CACHE_KEY &&
        s.key !== LEGACY_HOSTED_MANIFEST_CACHE_KEY
    )
    .map((s) =>
      s.key === DEVELOPER_SETTINGS_KEY
        ? {
            key: DEVELOPER_SETTINGS_KEY,
            value: {
              showDeveloperTools: Boolean(s.value?.showDeveloperTools),
              includeDemoData: false,
              hostedManifestUrlIsCustom: Boolean(customManifestUrl),
              ...(customManifestUrl ? { hostedManifestUrl: customManifestUrl } : {}),
            },
          }
        : s
    );
  const cleanReviewLogs = reviewLogs.filter((r) => !r.isDemo);

  const settingsMap = new Map<string, any>(cleanSettings.map((s) => [s.key, s.value]));
  const activeLanguageId = String(
    settingsMap.get('activeLanguageId') || settingsMap.get('activeLanguage') || 'ja'
  );
  const developerMode = Boolean(settingsMap.get(DEVELOPER_SETTINGS_KEY)?.showDeveloperTools);

  if (!settingsMap.has('activeLanguageId')) {
    cleanSettings.push({ key: 'activeLanguageId', value: activeLanguageId });
  }
  if (!settingsMap.has(DEVELOPER_SETTINGS_KEY)) {
    cleanSettings.push({
      key: DEVELOPER_SETTINGS_KEY,
      value: {
        showDeveloperTools: developerMode,
        includeDemoData: false,
        hostedManifestUrlIsCustom: Boolean(customManifestUrl),
        ...(customManifestUrl ? { hostedManifestUrl: customManifestUrl } : {}),
      },
    });
  }

  const versions: Record<string, string> = {};
  for (const p of installedLanguagePacks) {
    if (p?.languageId) {
      versions[p.languageId] = String(p.version || '1.0.0');
    }
  }

  const backup: LinguaForgeBackupData = {
    version: 2,
    appName: 'LinguaForge',
    exportedAt: new Date().toISOString(),
    documents,
    wordStatuses,
    lookups,
    settings: cleanSettings,
    flashcards,
    decks,
    cards,
    reviewLogs: cleanReviewLogs,
    exportHistory,
    installedLanguagePacks,
    customPackAssets: customPackAssets.map((a) => ({
      ...a,
      dataEncoding: a.data instanceof Uint8Array ? 'base64' : 'utf8',
      data: a.data instanceof Uint8Array ? uint8ToBase64(a.data) : a.data,
    })),
    languagePackMetadata: {
      installedLanguageIds: installedLanguagePacks.map((p) => p.languageId).filter(Boolean),
      versions,
      activeLanguageId,
      ...(customManifestUrl ? { manifestUrl: customManifestUrl } : {}),
      developerMode,
    },
    eventLogs,
  };

  await logEvent('backup_exported', {
    docCount: documents.length,
    wordsCount: wordStatuses.length,
    lookupsCount: lookups.length,
    cardsCount: cards.length,
    decksCount: decks.length,
  });

  return JSON.stringify(backup, null, 2);
}

export async function downloadBackupFile(): Promise<void> {
  const json = await exportFullBackup();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `linguaforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface EmergencyBackupResult {
  json: string;
  fileName: string;
  counts: {
    cards: number;
    reviewLogs: number;
    lookups: number;
    documents: number;
    wordStatuses: number;
  };
}

async function readAllFromRawIdbStore(
  idb: IDBDatabase,
  storeName: string
): Promise<any[]> {
  if (!idb.objectStoreNames.contains(storeName)) return [];
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function readEmergencyTablesViaRawIndexedDB(dbName = 'LinguaForgeDB'): Promise<{
  documents: any[];
  wordStatuses: any[];
  lookups: any[];
  cards: any[];
  reviewLogs: any[];
  flashcards: any[];
  decks: any[];
  settings: any[];
  installedPacks: any[];
}> {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is unavailable in this environment.');
  }

  const idb = await new Promise<IDBDatabase>((resolve, reject) => {
    // Open WITHOUT specifying a version number so it opens the existing database
    // on disk at its current version without triggering an upgradeneeded transaction.
    const req = indexedDB.open(dbName);
    const timeout = setTimeout(() => {
      reject(
        new Error(
          'Timed out trying to read the local database directly. Close other LinguaForge tabs and retry.'
        )
      );
    }, 10_000);

    req.onsuccess = () => {
      clearTimeout(timeout);
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timeout);
      reject(req.error || new Error('Could not open local IndexedDB database for backup.'));
    };
    req.onblocked = () => {
      clearTimeout(timeout);
      reject(new Error('Local database read is blocked by another open tab.'));
    };
  });

  try {
    const [
      documents,
      wordStatuses,
      lookups,
      cards,
      reviewLogs,
      flashcards,
      decks,
      settings,
      installedPacks,
    ] = await Promise.all([
      readAllFromRawIdbStore(idb, 'documents'),
      readAllFromRawIdbStore(idb, 'wordStatuses'),
      readAllFromRawIdbStore(idb, 'lookups'),
      readAllFromRawIdbStore(idb, 'cards'),
      readAllFromRawIdbStore(idb, 'reviewLogs'),
      readAllFromRawIdbStore(idb, 'flashcards'),
      readAllFromRawIdbStore(idb, 'decks'),
      readAllFromRawIdbStore(idb, 'settings'),
      readAllFromRawIdbStore(idb, 'installedPacks'),
    ]);
    return {
      documents,
      wordStatuses,
      lookups,
      cards,
      reviewLogs,
      flashcards,
      decks,
      settings,
      installedPacks,
    };
  } finally {
    try {
      idb.close();
    } catch {
      // Ignore close error
    }
  }
}

/**
 * Best-effort backup export used when normal DB opening fails or times out.
 * Reads cards, reviewLogs, lookups (history), documents (texts), and wordStatuses.
 */
export async function exportEmergencyBackup(dbName = 'LinguaForgeDB'): Promise<EmergencyBackupResult> {
  let documents: any[] = [];
  let wordStatuses: any[] = [];
  let lookups: any[] = [];
  let cards: any[] = [];
  let reviewLogs: any[] = [];
  let flashcards: any[] = [];
  let decks: any[] = [];
  let settings: any[] = [];
  let installedPacks: any[] = [];

  if (db.isOpen() && db.name === dbName) {
    [
      documents,
      wordStatuses,
      lookups,
      cards,
      reviewLogs,
      flashcards,
      decks,
      settings,
      installedPacks,
    ] = await Promise.all([
      db.documents.toArray().catch(() => []),
      db.wordStatuses.toArray().catch(() => []),
      db.lookups.toArray().catch(() => []),
      db.cards.toArray().catch(() => []),
      db.reviewLogs.toArray().catch(() => []),
      db.flashcards.toArray().catch(() => []),
      db.decks.toArray().catch(() => []),
      db.settings.toArray().catch(() => []),
      db.installedPacks.toArray().catch(() => []),
    ]);
  } else {
    ({
      documents,
      wordStatuses,
      lookups,
      cards,
      reviewLogs,
      flashcards,
      decks,
      settings,
      installedPacks,
    } = await readEmergencyTablesViaRawIndexedDB(dbName));
  }

  const backup: LinguaForgeBackupData = {
    version: 2,
    appName: 'LinguaForge',
    exportedAt: new Date().toISOString(),
    documents,
    wordStatuses,
    lookups,
    settings,
    flashcards,
    decks,
    cards,
    reviewLogs: reviewLogs.filter((r: any) => !r?.isDemo),
    installedLanguagePacks: installedPacks,
    eventLogs: [],
  };

  const fileName = `linguaforge-emergency-backup-${new Date().toISOString().slice(0, 10)}.json`;
  return {
    json: JSON.stringify(backup, null, 2),
    fileName,
    counts: {
      cards: cards.length || flashcards.length,
      reviewLogs: reviewLogs.length,
      lookups: lookups.length,
      documents: documents.length,
      wordStatuses: wordStatuses.length,
    },
  };
}

export async function downloadEmergencyBackupFile(): Promise<EmergencyBackupResult> {
  const result = await exportEmergencyBackup();
  const blob = new Blob([result.json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = result.fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return result;
}

export async function restoreFromBackup(jsonData: string): Promise<{ success: boolean; message: string }> {
  try {
    const data = JSON.parse(jsonData) as Partial<LinguaForgeBackupData>;
    if (!data.appName || data.appName !== 'LinguaForge') {
      return { success: false, message: 'Invalid backup file: missing LinguaForge signature.' };
    }

    await db.transaction(
      'rw',
      [
        db.documents,
        db.wordStatuses,
        db.lookups,
        db.settings,
        db.flashcards,
        db.decks,
        db.cards,
        db.reviewLogs,
        db.exportHistory,
        db.installedPacks,
        db.customPackAssets,
      ],
      async () => {
        if (Array.isArray(data.documents)) {
          await db.documents.clear();
          if (data.documents.length > 0) await db.documents.bulkPut(data.documents);
        }
        if (Array.isArray(data.wordStatuses)) {
          await db.wordStatuses.clear();
          if (data.wordStatuses.length > 0) await db.wordStatuses.bulkPut(data.wordStatuses);
        }
        if (Array.isArray(data.lookups)) {
          await db.lookups.clear();
          if (data.lookups.length > 0) await db.lookups.bulkPut(data.lookups);
        }
        const restoredCustomManifestUrl = resolveBackupCustomManifestUrl(
          data.settings,
          data.languagePackMetadata?.manifestUrl
        );

        if (Array.isArray(data.settings)) {
          await db.settings.clear();
          const cleanSettings = data.settings
            .filter(
              (s: any) =>
                s?.key !== 'demoSyntheticMeta' &&
                s?.key !== PACK_MANIFEST_URL_KEY &&
                s?.key !== HOSTED_MANIFEST_CACHE_KEY &&
                s?.key !== LEGACY_HOSTED_MANIFEST_CACHE_KEY
            )
            .map((s: any) =>
              s?.key === DEVELOPER_SETTINGS_KEY
                ? {
                    key: DEVELOPER_SETTINGS_KEY,
                    value: {
                      showDeveloperTools: Boolean(s.value?.showDeveloperTools),
                      includeDemoData: false,
                      hostedManifestUrlIsCustom: Boolean(restoredCustomManifestUrl),
                      ...(restoredCustomManifestUrl
                        ? { hostedManifestUrl: restoredCustomManifestUrl }
                        : {}),
                    },
                  }
                : s
            );
          if (cleanSettings.length > 0) await db.settings.bulkPut(cleanSettings);
        }
        if (data.languagePackMetadata) {
          const meta = data.languagePackMetadata;
          if (meta.activeLanguageId) {
            await db.settings.put({ key: 'activeLanguageId', value: meta.activeLanguageId });
          }
          const existingDev = await db.settings.get(DEVELOPER_SETTINGS_KEY);
          const showDeveloperTools =
            typeof meta.developerMode === 'boolean'
              ? meta.developerMode
              : Boolean(existingDev?.value?.showDeveloperTools);
          await db.settings.put({
            key: DEVELOPER_SETTINGS_KEY,
            value: {
              showDeveloperTools,
              includeDemoData: false,
              hostedManifestUrlIsCustom: Boolean(restoredCustomManifestUrl),
              ...(restoredCustomManifestUrl
                ? { hostedManifestUrl: restoredCustomManifestUrl }
                : {}),
            },
          });
        }
        await db.settings.delete(PACK_MANIFEST_URL_KEY).catch(() => {});
        if (Array.isArray(data.flashcards)) {
          await db.flashcards.clear();
          if (data.flashcards.length > 0) await db.flashcards.bulkPut(data.flashcards);
        }

        // Restore v2 card/deck/reviewLog tables when present
        if (Array.isArray(data.decks)) {
          await db.decks.clear();
          if (data.decks.length > 0) await db.decks.bulkPut(data.decks);
        }
        if (Array.isArray(data.cards)) {
          await db.cards.clear();
          const now = Date.now();
          const normalizedCards: CardItem[] = data.cards.map((c: any) => ({
            ...c,
            tags: Array.isArray(c.tags) ? c.tags : [],
            notes: c.notes ?? '',
            cloze:
              c.cloze && typeof c.cloze === 'object'
                ? {
                    sentence: String(c.cloze.sentence ?? c.sentence ?? ''),
                    start: Number(c.cloze.start ?? 0),
                    end: Number(c.cloze.end ?? 0),
                    answer: String(c.cloze.answer ?? c.word ?? ''),
                    lemma: String(c.cloze.lemma ?? c.lemma ?? c.word ?? ''),
                    reading: String(c.cloze.reading ?? c.reading ?? ''),
                    hint: c.cloze.hint !== undefined ? String(c.cloze.hint) : undefined,
                  }
                : undefined,
            listeningTarget:
              c.cardType === 'listening'
                ? c.listeningTarget === 'sentence'
                  ? 'sentence'
                  : 'word'
                : undefined,
            suspended: Boolean(c.suspended),
            buried: Boolean(c.buried),
            state: c.state ?? 0,
            stability: c.stability ?? 0,
            difficulty: c.difficulty ?? 0,
            reps: c.reps ?? 0,
            lapses: c.lapses ?? 0,
            scheduledDays: c.scheduledDays ?? 0,
            elapsedDays: c.elapsedDays ?? 0,
            learningSteps: c.learningSteps ?? 0,
            due: c.due ?? c.createdAt ?? now,
          }));
          if (normalizedCards.length > 0) await db.cards.bulkPut(normalizedCards);
        } else if (Array.isArray(data.flashcards) && data.flashcards.length > 0) {
          // Legacy v1 backup compatibility: map flashcards into cards + default decks
          const migrated: CardItem[] = (data.flashcards as FlashcardItem[]).map((fc, idx) => {
            const langId = fc.languageId || 'ja';
            const created = fc.createdAt || Date.now();
            return {
              id: fc.id !== undefined ? `card-legacy-${fc.id}` : `card-legacy-${created}-${idx}`,
              deckId: `default-${langId}`,
              languageId: langId,
              cardType: 'word_to_meaning',
              word: fc.word || '',
              lemma: fc.lemma || fc.word || '',
              reading: fc.reading || '',
              furiganaSegments: fc.furiganaSegments,
              meaning: fc.meaning || '',
              partOfSpeech: '',
              level: fc.level || '',
              frequencyBand: '',
              sentence: fc.sentence || '',
              sentenceFuriganaSegments: fc.sentenceFuriganaSegments,
              sourceDocTitle: fc.sourceDocTitle || '',
              tags: [],
              notes: '',
              createdAt: created,
              updatedAt: created,
              suspended: false,
              buried: false,
              due: created,
              stability: 0,
              difficulty: 0,
              reps: 0,
              lapses: 0,
              state: 0,
              scheduledDays: 0,
              elapsedDays: 0,
              learningSteps: 0,
            };
          });
          await db.cards.clear();
          await db.cards.bulkPut(migrated);
        }

        if (Array.isArray(data.reviewLogs)) {
          await db.reviewLogs.clear();
          const realLogs = data.reviewLogs.filter((l: any) => !l?.isDemo);
          if (realLogs.length > 0) await db.reviewLogs.bulkPut(realLogs);
        }
        if (Array.isArray(data.exportHistory)) {
          await db.exportHistory.clear();
          if (data.exportHistory.length > 0) await db.exportHistory.bulkPut(data.exportHistory);
        }
        if (Array.isArray(data.installedLanguagePacks)) {
          await db.installedPacks.clear();
          if (data.installedLanguagePacks.length > 0) {
            await db.installedPacks.bulkPut(data.installedLanguagePacks);
          }
        }
        if (Array.isArray(data.customPackAssets)) {
          await db.customPackAssets.clear();
          const restoredAssets = data.customPackAssets.map((a: any) => ({
            ...a,
            data:
              a?.dataEncoding === 'base64' && typeof a.data === 'string'
                ? base64ToUint8(a.data)
                : a?.data,
          }));
          if (restoredAssets.length > 0) {
            await db.customPackAssets.bulkPut(restoredAssets);
          }
        }
      }
    );

    await clearHostedManifestCache();
    await migrateHostedManifestUrlSettings();

    // Guarantee default decks exist after restore
    await ensureAllDefaultDecks();
    if (Array.isArray(data.cards)) {
      const langs = new Set<string>(data.cards.map((c: any) => c.languageId).filter(Boolean));
      for (const l of langs) {
        await ensureDefaultDeck(l);
      }
    }

    await logEvent('backup_restored', {
      exportedAt: data.exportedAt,
      docsRestored: data.documents?.length || 0,
      cardsRestored: data.cards?.length || data.flashcards?.length || 0,
      decksRestored: data.decks?.length || 0,
    });

    const restoredCardsCount = Array.isArray(data.cards)
      ? data.cards.length
      : data.flashcards?.length || 0;
    const restoredDecksCount = Array.isArray(data.decks) ? data.decks.length : 0;

    return {
      success: true,
      message: `Successfully restored ${data.documents?.length || 0} documents, ${restoredCardsCount} cards${restoredDecksCount ? `, ${restoredDecksCount} decks` : ''}, ${data.wordStatuses?.length || 0} word statuses, and ${data.lookups?.length || 0} lookups.`,
    };
  } catch (err: any) {
    return { success: false, message: `Backup restoration failed: ${err.message || String(err)}` };
  }
}
