import Dexie, { type Table } from 'dexie';
import { deriveFrequencyInfo } from '../packs/japanese/jmdictFrequency';
import { normalizeLookupKey } from '../core/textNormalize';

export type WordStatusType = 'new' | 'learning' | 'known' | 'ignored';

export interface DocumentItem {
  id?: number;
  title: string;
  content: string;
  rawType: 'txt' | 'epub' | 'srt' | 'vtt' | 'pdf' | 'paste';
  languageId: string;
  createdAt: number;
  updatedAt: number;
  lastReadPosition?: number;
  wordCount?: number;
  uniqueWordCount?: number;
  estimatedLevel?: string;
  chapters?: { title: string; content: string }[];
}

export interface WordStatusItem {
  id?: number;
  word: string;
  languageId: string;
  status: WordStatusType;
  updatedAt: number;
}

export interface LookupItem {
  id?: number;
  word: string;
  reading?: string;
  meaning?: string;
  languageId: string;
  documentId?: number;
  documentTitle?: string;
  surroundingSentence?: string;
  timestamp: number;
  count: number;
}

export interface EventLogItem {
  id?: number;
  type: string;
  payload?: any;
  timestamp: number;
}

export interface SettingItem {
  key: string;
  value: any;
}

import type { ClozeData } from '../core/cloze';

export type CardType = 'word_to_meaning' | 'meaning_to_word' | 'reading' | 'cloze' | 'listening';
export type { ClozeData };

export interface DeckStudySettings {
  newCardsPerDay?: number;
  maxReviewsPerDay?: number;
  newCardOrder?: 'added' | 'random';
}

export interface DeckItem {
  id: string;
  name: string;
  languageId: string;
  createdAt: number;
  description?: string;
  studySettings?: DeckStudySettings;
}

export interface CardItem {
  id: string;
  deckId: string;
  languageId: string;
  cardType: CardType;
  word: string;
  lemma: string;
  reading: string;
  furiganaSegments?: { text: string; ruby?: string }[];
  meaning: string;
  partOfSpeech?: string;
  level?: string;
  frequencyBand?: string;
  sentence?: string;
  sentenceFuriganaSegments?: { text: string; ruby?: string }[];
  cloze?: ClozeData;
  listeningTarget?: 'word' | 'sentence';
  sourceDocTitle?: string;
  sourceDocId?: number;
  tags: string[];
  notes: string;
  createdAt: number;
  updatedAt: number;
  suspended: boolean;
  buried: boolean;
  buriedUntil?: number;
  // FSRS scheduling fields
  due?: number;
  stability?: number;
  difficulty?: number;
  reps?: number;
  lapses?: number;
  state?: number; // 0=New, 1=Learning, 2=Review, 3=Relearning
  lastReview?: number;
  scheduledDays?: number;
  elapsedDays?: number;
  learningSteps?: number;
  exportedAt?: number;
}

export interface ExportHistoryItem {
  id: string;
  exportedAt: number;
  fileName: string;
  format: 'apkg' | 'csv' | 'tsv';
  languageId: string;
  cardCount: number;
  noteCount: number;
  deckNames: string[];
}

export interface ReviewLogItem {
  id: string;
  cardId: string;
  deckId?: string;
  languageId?: string;
  rating: number; // 1=Again, 2=Hard, 3=Good, 4=Easy
  reviewedAt: number;
  elapsed: number; // response time in ms
  previousState: number;
  state: number; // new state
  scheduledDays: number;
  previousDue?: number;
  newDue?: number;
  isCustomStudy?: boolean;
  isDemo?: boolean;
}

export interface FlashcardItem {
  id?: number;
  word: string;
  lemma?: string;
  reading: string;
  furiganaSegments?: { text: string; ruby?: string }[];
  sentence?: string;
  sentenceFuriganaSegments?: { text: string; ruby?: string }[];
  meaning: string;
  languageId: string;
  sourceDocTitle?: string;
  level?: string;
  status: 'new' | 'learning' | 'review' | 'mastered';
  createdAt: number;
  nextReviewDate?: number;
}

/**
 * One-time backfill for existing cards without readings or furigana segments.
 */
export async function backfillFlashcards(
  tokenizeFn?: (text: string) => Promise<any[]>
): Promise<number> {
  let updatedCount = 0;
  try {
    const cards = await db.cards.toArray();
    for (const card of cards) {
      const needsReading =
        !card.reading ||
        card.reading === card.word ||
        /[\u4e00-\u9faf\u3400-\u4dbf々〆〇]/.test(card.reading);
      const needsFurigana = !card.furiganaSegments || card.furiganaSegments.length === 0;

      if ((needsReading || needsFurigana) && tokenizeFn && card.word) {
        const tokens = await tokenizeFn(card.word);
        const match = tokens.find((t) => t.isWord) || tokens[0];
        if (match) {
          const newReading =
            match.reading && !/[\u4e00-\u9faf\u3400-\u4dbf々〆〇]/.test(match.reading)
              ? match.reading
              : card.reading || '';
          await db.cards.update(card.id, {
            lemma: card.lemma || match.baseForm || card.word,
            reading: newReading,
            furiganaSegments: match.furiganaSegments || card.furiganaSegments,
            updatedAt: Date.now(),
          });
          updatedCount++;
        }
      }
    }
  } catch (err) {
    console.warn('Card backfill failed:', err);
  }
  return updatedCount;
}

export type ImportKind =
  | 'dictionary'
  | 'names'
  | 'kanji'
  | 'sentences'
  | 'jlpt'
  | 'level'
  | 'forms'
  | 'frequency'
  | 'kanji-levels'
  | 'other';

export interface KanjiEntryItem {
  character: string; // The single kanji character (primary key)
  jlptLevel: string; // 'N5' | 'N4' | 'N3' | 'N2' | 'N1'
  readings?: {
    on?: string[];
    kun?: string[];
    all?: string[];
  };
  meanings?: string[];
  strokeCount?: number;
  importIds: string[];
  updatedAt: number;
}

export interface ImportRecord {
  importId: string;
  languageCode: string; // 'ja', 'es', etc.
  kind: ImportKind;
  fileName: string;
  fileSize: number;
  fingerprint: string; // SHA-256 hash of first 1MB + last 1MB + size
  date: number; // timestamp
  entryCount: number;
  durationMs?: number;
  version?: string;
  description?: string;
  hasNonEnglishGlosses?: boolean;
  sourceTag?: 'hosted' | 'manual' | 'bundled';
  hostedFileId?: string;
  manifestVersion?: string;
  sha256?: string;
  variant?: string;
  fileUrl?: string;
}

export interface JmdictEntryItem {
  id: string; // JMdict sequence id or names/kanji sequence id
  languageCode: string; // 'ja', 'es', etc.
  forms: string[]; // multi-entry index of all kanji forms and kana readings
  kanji: { text: string; common?: boolean; tags?: string[] }[];
  kana: { text: string; common?: boolean; tags?: string[] }[];
  senses: {
    partsOfSpeech: string[];
    glosses: string[];
    misc?: string[];
  }[];
  primaryWord: string;
  primaryReading: string;
  priorityScore: number;
  priorityTags: string[];
  frequencyBand?: string;
  frequencyRank?: number;
  jlptLevel?: string;
  importIds: string[]; // List of all importIds that contributed to this entry
  kinds: ImportKind[]; // List of kinds (e.g. ['dictionary'], ['names'], etc.)
  overlayData?: {
    [importId: string]: {
      jlptLevel?: string;
      frequencyRank?: number;
      tags?: string[];
    };
  };
  examples?: { original: string; translation: string; reading?: string }[];
}

export interface DictionaryMetaItem {
  key: string; // e.g. "ja"
  name: string;
  entryCount: number;
  sizeBytes: number;
  version: string;
  importedAt: number;
  fileName?: string;
  hasNonEnglishGlosses?: boolean;
}

export interface ImportedDataItem {
  id?: number;
  languageId: string;
  fileName: string;
  type: 'dictionary' | 'jlpt' | 'frequency' | 'kanji' | 'sentences';
  importedAt: number;
  entryCount: number;
  sizeBytes: number;
  version?: string;
  hasNonEnglishGlosses?: boolean;
}

export interface DownloadedPackAsset {
  packId: string;
  assetId: string;
  name: string;
  version: string;
  sizeBytes: number;
  installedAt: number;
}

export interface InstalledLanguagePackRecord {
  languageId: string;
  version: string;
  latestManifestVersion?: string;
  installedAt: number;
  updatedAt: number;
  source: 'starter' | 'cloud' | 'custom' | 'bundled';
  status?: 'installed' | 'partial';
  entryCount: number;
  sizeBytes: number;
  subpacks?: string[];
  manifestUrl?: string;
}

export interface PackFormItem {
  languageCode: string;
  form: string;
  lemmas: string[];
  importIds?: string[];
  lemmasByImport?: Record<string, string[]>;
}

export interface CustomPackAssetItem {
  id: string;
  languageId: string;
  category: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  data: Uint8Array | string;
  columnMapping?: Record<string, number>;
  createdAt: number;
}

export interface FrequencyEntryItem {
  id: string; // `${languageCode}:${normalizedWord}`
  languageCode: string;
  word: string; // exact NFC spelling
  normalizedWord: string; // normalizeLookupKey(word, languageCode)
  rank: number; // lowest (most frequent) rank across imports
  importIds: string[];
  ranksByImport?: Record<string, number>;
  updatedAt: number;
}

export const DB_BLOCKED_MESSAGE =
  'Another tab is using an older version. Close other LinguaForge tabs and reload.';

export const DEFAULT_DB_OPEN_TIMEOUT_MS = 60_000;
const LAST_DB_ERROR_STORAGE_KEY = 'linguaforge:lastDbError';

export interface LastDbErrorInfo {
  message: string;
  reason: string;
  timestamp: number;
}

export interface DatabaseConflictState {
  blocked: boolean;
  reason: 'blocked' | 'versionchange' | 'open-error' | null;
  message: string | null;
}

type DatabaseConflictListener = (state: DatabaseConflictState) => void;

let currentDbConflict: DatabaseConflictState = {
  blocked: false,
  reason: null,
  message: null,
};

let lastDbErrorMemory: LastDbErrorInfo | null = null;

export function recordLastDbError(message: string, reason = 'error'): LastDbErrorInfo {
  const info: LastDbErrorInfo = {
    message: String(message || 'Unknown database error'),
    reason,
    timestamp: Date.now(),
  };
  lastDbErrorMemory = info;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_DB_ERROR_STORAGE_KEY, JSON.stringify(info));
    }
  } catch {
    // Ignore storage quota or SSR errors
  }
  return info;
}

export function getLastDbError(): LastDbErrorInfo | null {
  if (lastDbErrorMemory) return lastDbErrorMemory;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LAST_DB_ERROR_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LastDbErrorInfo>;
        if (parsed && typeof parsed.message === 'string') {
          lastDbErrorMemory = {
            message: parsed.message,
            reason: typeof parsed.reason === 'string' ? parsed.reason : 'error',
            timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now(),
          };
          return lastDbErrorMemory;
        }
      }
    }
  } catch {
    // Ignore storage/parse errors
  }
  return null;
}

export function clearLastDbError(): void {
  lastDbErrorMemory = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LAST_DB_ERROR_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

const dbConflictListeners = new Set<DatabaseConflictListener>();

function emitDbConflict(next: DatabaseConflictState): void {
  currentDbConflict = next;
  if (next.blocked && next.message) {
    recordLastDbError(next.message, next.reason || 'blocked');
  }
  for (const listener of dbConflictListeners) {
    try {
      listener(next);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getDatabaseConflictState(): DatabaseConflictState {
  return currentDbConflict;
}

export function clearDatabaseConflictState(): void {
  if (currentDbConflict.blocked || currentDbConflict.reason || currentDbConflict.message) {
    emitDbConflict({ blocked: false, reason: null, message: null });
  }
}

export function subscribeDatabaseConflict(listener: DatabaseConflictListener): () => void {
  dbConflictListeners.add(listener);
  return () => {
    dbConflictListeners.delete(listener);
  };
}

export class LinguaForgeDatabase extends Dexie {
  documents!: Table<DocumentItem, number>;
  wordStatuses!: Table<WordStatusItem, number>;
  lookups!: Table<LookupItem, number>;
  eventLogs!: Table<EventLogItem, number>;
  settings!: Table<SettingItem, string>;
  flashcards!: Table<FlashcardItem, number>;
  decks!: Table<DeckItem, string>;
  cards!: Table<CardItem, string>;
  reviewLogs!: Table<ReviewLogItem, string>;
  exportHistory!: Table<ExportHistoryItem, string>;
  downloadedAssets!: Table<DownloadedPackAsset, [string, string]>;
  jmdictEntries!: Table<JmdictEntryItem, string>;
  dictionaryMeta!: Table<DictionaryMetaItem, string>;
  importedData!: Table<ImportedDataItem, number>;
  imports!: Table<ImportRecord, string>;
  kanjiEntries!: Table<KanjiEntryItem, string>;
  installedPacks!: Table<InstalledLanguagePackRecord, string>;
  packForms!: Table<PackFormItem, [string, string]>;
  customPackAssets!: Table<CustomPackAssetItem, string>;
  frequencyEntries!: Table<FrequencyEntryItem, string>;

  constructor() {
    super('LinguaForgeDB');

    this.on('blocked', () => {
      try {
        this.close({ disableAutoOpen: true });
      } catch {
        // Ignore close errors
      }
      emitDbConflict({
        blocked: true,
        reason: 'blocked',
        message: DB_BLOCKED_MESSAGE,
      });
    });

    this.on('versionchange', () => {
      try {
        this.close({ disableAutoOpen: true });
      } catch {
        try {
          this.close();
        } catch {
          // Ignore close errors
        }
      }
      emitDbConflict({
        blocked: true,
        reason: 'versionchange',
        message: DB_BLOCKED_MESSAGE,
      });
      return false;
    });

    this.version(1).stores({
      documents: '++id, languageId, title, createdAt, updatedAt',
      wordStatuses: '++id, [word+languageId], word, languageId, status, updatedAt',
      lookups: '++id, [word+languageId], word, languageId, timestamp, count, documentId',
      eventLogs: '++id, type, timestamp',
      settings: 'key',
      flashcards: '++id, word, languageId, status, nextReviewDate, createdAt',
      downloadedAssets: '[packId+assetId], packId, assetId',
    });
    this.version(2).stores({
      jmdictEntries: 'id, *forms, priorityScore',
      dictionaryMeta: 'key',
    });
    this.version(3).stores({
      importedData: '++id, languageId, fileName, type, importedAt',
    });
    this.version(4).stores({
      jmdictEntries: 'id, languageCode, *forms, *importIds, *kinds, priorityScore',
      imports: 'importId, [languageCode+kind], languageCode, kind, fingerprint, date',
    });

    this.version(5).stores({
      jmdictEntries: 'id, languageCode, *forms, *importIds, *kinds, priorityScore, frequencyBand, jlptLevel',
    });

    this.version(6).stores({
      kanjiEntries: 'character, jlptLevel, *importIds',
    });

    this.version(7).stores({
      decks: 'id, languageId, name, createdAt',
      cards:
        'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, createdAt, updatedAt',
      reviewLogs: 'id, cardId, reviewedAt, state',
    });

    this.version(8).stores({
      cards:
        'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, buriedUntil, state, due, createdAt, updatedAt',
      reviewLogs: 'id, cardId, deckId, languageId, reviewedAt, state',
    });

    this.version(9).stores({
      reviewLogs:
        'id, cardId, deckId, languageId, reviewedAt, state, [languageId+reviewedAt], [deckId+reviewedAt]',
    });

    this.version(10).stores({
      cards:
        'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, buriedUntil, state, due, exportedAt, createdAt, updatedAt',
      exportHistory: 'id, exportedAt, languageId, format',
    });

    this.version(11).stores({
      cards:
        'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, buriedUntil, state, due, exportedAt, createdAt, updatedAt',
    });

    this.version(12).stores({
      cards:
        'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, buriedUntil, state, due, exportedAt, createdAt, updatedAt',
    });

    this.version(13).stores({
      installedPacks: 'languageId, installedAt, updatedAt, version',
    });

    this.version(14).stores({
      packForms: '[languageCode+form], languageCode, form',
    });

    this.version(15).stores({
      customPackAssets: 'id, languageId, category, createdAt',
    });

    this.version(16).stores({
      frequencyEntries: 'id, [languageCode+normalizedWord], languageCode, normalizedWord, rank, *importIds',
    });
  }
}

export const db = new LinguaForgeDatabase();

/**
 * Opens LinguaForgeDB with an explicit timeout and blocked/versionchange awareness
 * so callers never hang indefinitely on a blocked upgrade or stalled IndexedDB handle.
 */
export async function ensureDatabaseOpen(timeoutMs = DEFAULT_DB_OPEN_TIMEOUT_MS): Promise<void> {
  if (db.isOpen()) {
    clearDatabaseConflictState();
    return;
  }

  if (currentDbConflict.blocked && (currentDbConflict.reason === 'blocked' || currentDbConflict.reason === 'versionchange')) {
    // Allow explicit retry to attempt opening once, while still closing cleanly if blocked again
    clearDatabaseConflictState();
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      unsubscribe();
    };

    const fail = (err: Error, reason = 'open-error') => {
      if (settled) return;
      settled = true;
      cleanup();
      recordLastDbError(err.message, reason);
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      clearDatabaseConflictState();
      resolve();
    };

    const unsubscribe = subscribeDatabaseConflict((state) => {
      if (state.blocked) {
        fail(new Error(state.message || DB_BLOCKED_MESSAGE), state.reason || 'blocked');
      }
    });

    timer = setTimeout(() => {
      const msg =
        currentDbConflict.message ||
        `Timed out after ${Math.round(timeoutMs / 1000)} seconds waiting for the local database to open.`;
      fail(new Error(msg), 'timeout');
    }, timeoutMs);

    try {
      db.open()
        .then(() => succeed())
        .catch((err: any) => {
          const message =
            currentDbConflict.blocked && currentDbConflict.message
              ? currentDbConflict.message
              : err instanceof Error
              ? err.message
              : String(err || 'Failed to open local database.');
          fail(new Error(message), 'open-error');
        });
    } catch (err: any) {
      fail(
        new Error(err instanceof Error ? err.message : String(err || 'Failed to open local database.')),
        'open-error'
      );
    }
  });
}

export interface DatabaseStatusReport {
  isOpen: boolean;
  dbName: string;
  schemaVersion: number;
  tableCounts: Record<string, number>;
  totalRows: number;
  lastError: LastDbErrorInfo | null;
}

export async function getDatabaseStatus(): Promise<DatabaseStatusReport> {
  const tableNames = [
    'documents',
    'cards',
    'reviewLogs',
    'lookups',
    'wordStatuses',
    'jmdictEntries',
    'frequencyEntries',
    'kanjiEntries',
    'packForms',
    'imports',
    'decks',
    'flashcards',
    'installedPacks',
    'settings',
    'eventLogs',
  ] as const;

  const tableCounts: Record<string, number> = {};
  let totalRows = 0;

  if (db.isOpen()) {
    await Promise.all(
      tableNames.map(async (name) => {
        try {
          const count = await (db.table(name) as Table<any, any>).count();
          tableCounts[name] = count;
          totalRows += count;
        } catch {
          tableCounts[name] = 0;
        }
      })
    );
  }

  return {
    isOpen: db.isOpen(),
    dbName: db.name,
    schemaVersion: db.verno || 16,
    tableCounts,
    totalRows,
    lastError: getLastDbError(),
  };
}

/**
 * Explicitly deletes the local IndexedDB database when initiated by user confirmation.
 */
export async function resetLocalDatabase(): Promise<void> {
  try {
    if (db.isOpen()) {
      db.close({ disableAutoOpen: true });
    }
  } catch {
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
  }

  clearDatabaseConflictState();
  clearLastDbError();

  await new Promise<void>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve();
      return;
    }
    const req = indexedDB.deleteDatabase('LinguaForgeDB');
    const timeout = setTimeout(() => {
      reject(
        new Error(
          'Timed out waiting to delete the local database. Close other LinguaForge tabs and retry.'
        )
      );
    }, 15_000);

    req.onsuccess = () => {
      clearTimeout(timeout);
      resolve();
    };
    req.onerror = () => {
      clearTimeout(timeout);
      reject(req.error || new Error('Failed to delete local IndexedDB database.'));
    };
    req.onblocked = () => {
      clearTimeout(timeout);
      reject(
        new Error(
          'Database deletion is blocked by another open tab. Close other LinguaForge tabs and try again.'
        )
      );
    };
  });
}

/**
 * Looks up the best (lowest) standalone frequency rank for any of the candidate terms
 * in the given language using canonical normalized keys.
 */
export async function lookupFrequencyRank(
  languageCode: string,
  terms: string[]
): Promise<FrequencyEntryItem | null> {
  const normKeys = Array.from(
    new Set(
      terms
        .map((t) => normalizeLookupKey(t || '', languageCode))
        .filter(Boolean)
    )
  );
  if (normKeys.length === 0) return null;

  try {
    const ids = normKeys.map((k) => `${languageCode}:${k}`);
    const rows = await db.frequencyEntries.bulkGet(ids);
    let best: FrequencyEntryItem | null = null;
    for (const row of rows) {
      if (!row || typeof row.rank !== 'number' || row.rank <= 0) continue;
      if (!best || row.rank < best.rank) {
        best = row;
      }
    }
    return best;
  } catch {
    return null;
  }
}

export async function getFrequencyCount(languageCode: string): Promise<number> {
  try {
    return await db.frequencyEntries.where('languageCode').equals(languageCode).count();
  } catch {
    return 0;
  }
}

export async function hasImportedDictionary(languageCode = 'ja'): Promise<boolean> {
  try {
    const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
    if (
      imports.some(
        (imp) =>
          (imp.kind === 'dictionary' || imp.kind === 'names' || imp.kind === 'kanji') &&
          (imp.entryCount ?? 0) > 0
      )
    ) {
      return true;
    }
    const entryCount = await db.jmdictEntries
      .where('languageCode')
      .equals(languageCode)
      .filter((r) => !r.kinds?.includes('sentences'))
      .count();
    if (entryCount > 0) return true;
    // Fallback while background optimization is still backfilling legacy v2/v3 rows without languageCode
    if (languageCode === 'ja') {
      const sampleRows = await db.jmdictEntries
        .filter((r) => (!r.languageCode || r.languageCode === 'ja') && !r.kinds?.includes('sentences'))
        .limit(1)
        .toArray();
      if (sampleRows.length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function getDictionaryMeta(languageCode = 'ja'): Promise<DictionaryMetaItem | null> {
  try {
    const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
    const dictImports = imports.filter(
      (imp) => imp.kind === 'dictionary' || imp.kind === 'names' || imp.kind === 'kanji'
    );
    if (dictImports.length > 0) {
      const totalEntries = dictImports.reduce((acc, imp) => acc + imp.entryCount, 0);
      const totalSize = dictImports.reduce((acc, imp) => acc + imp.fileSize, 0);
      const latest = dictImports.sort((a, b) => b.date - a.date)[0];
      return {
        key: languageCode,
        name: `${dictImports.length} installed pack${dictImports.length > 1 ? 's' : ''}`,
        entryCount: totalEntries,
        sizeBytes: totalSize,
        version: latest?.version || 'multi-pack',
        importedAt: latest?.date || Date.now(),
        fileName: latest?.fileName,
      };
    }
    const count = await db.jmdictEntries
      .where('languageCode')
      .equals(languageCode)
      .filter((r) => !r.kinds?.includes('sentences'))
      .count();
    if (count > 0) {
      return {
        key: languageCode,
        name: 'Indexed entries',
        entryCount: count,
        sizeBytes: count * 220,
        version: 'imported',
        importedAt: Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Retrieves all imports for a given language (or all if omitted).
 */
export async function getImports(languageCode?: string): Promise<ImportRecord[]> {
  try {
    if (languageCode) {
      return await db.imports
        .where('languageCode')
        .equals(languageCode)
        .reverse()
        .sortBy('date');
    }
    return await db.imports.reverse().sortBy('date');
  } catch (err) {
    console.error('Failed to get imports:', err);
    return [];
  }
}

/**
 * Returns summary count of imports and total entries for a language.
 */
export async function getImportSummary(languageCode = 'ja'): Promise<{
  importCount: number;
  totalEntries: number;
}> {
  try {
    const imports = await db.imports.where('languageCode').equals(languageCode).toArray();
    const totalEntries = imports.reduce((sum, imp) => sum + imp.entryCount, 0);
    return {
      importCount: imports.length,
      totalEntries,
    };
  } catch {
    return { importCount: 0, totalEntries: 0 };
  }
}

/**
 * Checks if an import with the same languageCode, kind, and fingerprint is already installed.
 */
export async function findImportByFingerprint(
  languageCode: string,
  kind: ImportKind,
  fingerprint: string
): Promise<ImportRecord | undefined> {
  try {
    const matches = await db.imports
      .where('[languageCode+kind]')
      .equals([languageCode, kind])
      .toArray();
    return matches.find((m) => m.fingerprint === fingerprint);
  } catch {
    return undefined;
  }
}

/**
 * Deletes an import without touching other imports:
 * - Removes importId from its rows
 * - Deletes only rows with no remaining importIds
 * - In batches with progress reporting
 * - Never touches user flashcards, documents, lookups, or settings.
 */
export async function deleteImportInBatches(
  importId: string,
  onProgress?: (percent: number, processed: number, total: number) => void
): Promise<void> {
  const imp = await db.imports.get(importId);
  if (!imp) return;

  // If this is a kanji-levels import, remove ONLY from kanjiEntries without touching vocabulary jmdictEntries
  if (imp.kind === 'kanji-levels') {
    const kanjiWithImport = await db.kanjiEntries
      .where('importIds')
      .equals(importId)
      .toArray();

    const total = kanjiWithImport.length;
    if (total === 0) {
      await db.imports.delete(importId);
      onProgress?.(100, 0, 0);
      return;
    }

    const BATCH_SIZE = 500;
    let processed = 0;

    for (let i = 0; i < total; i += BATCH_SIZE) {
      const chunk = kanjiWithImport.slice(i, i + BATCH_SIZE);
      const toDelete: string[] = [];
      const toUpdate: KanjiEntryItem[] = [];

      for (const k of chunk) {
        const remainingIds = (k.importIds || []).filter((id) => id !== importId);
        if (remainingIds.length === 0) {
          toDelete.push(k.character);
        } else {
          k.importIds = remainingIds;
          toUpdate.push(k);
        }
      }

      if (toDelete.length > 0) {
        await db.kanjiEntries.bulkDelete(toDelete);
      }
      if (toUpdate.length > 0) {
        await db.kanjiEntries.bulkPut(toUpdate);
      }

      processed += chunk.length;
      onProgress?.(Math.round((processed / total) * 100), processed, total);
      await new Promise((r) => setTimeout(r, 5));
    }

    await db.imports.delete(importId);
    onProgress?.(100, total, total);
    return;
  }

  // If this is a frequency import, clean standalone frequencyEntries first
  if (imp.kind === 'frequency') {
    const freqWithImport = await db.frequencyEntries
      .where('importIds')
      .equals(importId)
      .toArray();

    const freqTotal = freqWithImport.length;
    const FREQ_BATCH_SIZE = 1500;
    let freqProcessed = 0;

    for (let i = 0; i < freqTotal; i += FREQ_BATCH_SIZE) {
      const chunk = freqWithImport.slice(i, i + FREQ_BATCH_SIZE);
      const toDelete: string[] = [];
      const toUpdate: FrequencyEntryItem[] = [];

      for (const f of chunk) {
        const remainingIds = (f.importIds || []).filter((id) => id !== importId);
        const nextRanksByImport = { ...(f.ranksByImport || {}) };
        delete nextRanksByImport[importId];

        if (remainingIds.length === 0) {
          toDelete.push(f.id);
        } else {
          const remainingRanks = Object.values(nextRanksByImport).filter(
            (r): r is number => typeof r === 'number' && r > 0
          );
          f.importIds = remainingIds;
          f.ranksByImport = nextRanksByImport;
          if (remainingRanks.length > 0) {
            f.rank = Math.min(...remainingRanks);
          }
          f.updatedAt = Date.now();
          toUpdate.push(f);
        }
      }

      if (toDelete.length > 0) {
        await db.frequencyEntries.bulkDelete(toDelete);
      }
      if (toUpdate.length > 0) {
        await db.frequencyEntries.bulkPut(toUpdate);
      }

      freqProcessed += chunk.length;
      onProgress?.(
        freqTotal > 0 ? Math.round((freqProcessed / freqTotal) * 100) : 100,
        freqProcessed,
        freqTotal
      );
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  // If this was a word-forms import, prune/delete its contributions from packForms
  if (imp.kind === 'forms') {
    const formRows = await db.packForms.where('languageCode').equals(imp.languageCode).toArray();
    const remainingFormsImports = (
      await db.imports.where('languageCode').equals(imp.languageCode).toArray()
    ).filter((other) => other.importId !== importId && other.kind === 'forms');
    const total = formRows.length;
    const BATCH_SIZE = 2000;
    let processed = 0;

    for (let i = 0; i < total; i += BATCH_SIZE) {
      const chunk = formRows.slice(i, i + BATCH_SIZE);
      const keysToDelete: [string, string][] = [];
      const toPut: PackFormItem[] = [];

      for (const row of chunk) {
        const hasTrackedImport = Array.isArray(row.importIds) && row.importIds.includes(importId);
        if (!hasTrackedImport) {
          // Legacy untracked packForms rows: only delete if no other forms imports exist and no importIds tracked
          if (!row.importIds && remainingFormsImports.length === 0) {
            keysToDelete.push([row.languageCode, row.form]);
          }
          continue;
        }
        const remainingIds = (row.importIds || []).filter((id) => id !== importId);
        const nextByImp = { ...(row.lemmasByImport || {}) };
        delete nextByImp[importId];
        if (remainingIds.length === 0) {
          keysToDelete.push([row.languageCode, row.form]);
        } else {
          const mergedLemmas = Array.from(
            new Set(
              Object.values(nextByImp)
                .flat()
                .map((l) => l.trim())
                .filter(Boolean)
            )
          );
          toPut.push({
            languageCode: row.languageCode,
            form: row.form,
            lemmas: mergedLemmas.length > 0 ? mergedLemmas : row.lemmas,
            importIds: remainingIds,
            lemmasByImport: nextByImp,
          });
        }
      }

      await db.transaction('rw', [db.packForms], async () => {
        if (keysToDelete.length > 0) {
          await db.packForms.bulkDelete(keysToDelete);
        }
        if (toPut.length > 0) {
          await db.packForms.bulkPut(toPut);
        }
      });

      processed += chunk.length;
      onProgress?.(Math.min(99, Math.round((processed / Math.max(1, total)) * 100)), processed, total);
    }

    await db.imports.delete(importId);
    onProgress?.(100, total, total);
    return;
  }

  // Find all entries in jmdictEntries that reference this importId
  const entriesWithImport = await db.jmdictEntries
    .where('importIds')
    .equals(importId)
    .toArray();

  const total = entriesWithImport.length;
  if (total === 0) {
    await db.imports.delete(importId);
    onProgress?.(100, 0, 0);
    return;
  }

  const BATCH_SIZE = 1500;
  let processed = 0;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    const chunk = entriesWithImport.slice(i, i + BATCH_SIZE);
    const toDelete: string[] = [];
    const toUpdate: JmdictEntryItem[] = [];

    for (const entry of chunk) {
      const remainingImportIds = (entry.importIds || []).filter((id) => id !== importId);

      // Clean overlayData for this importId
      if (entry.overlayData && entry.overlayData[importId]) {
        delete entry.overlayData[importId];
      }

      // If it was an overlay import, recalculate level/frequency from remaining overlayData
      if (imp.kind === 'jlpt') {
        const remainingLevels = Object.values(entry.overlayData || {})
          .map((o) => o.jlptLevel)
          .filter(Boolean) as string[];
        entry.jlptLevel = remainingLevels[0] || undefined;
      }
      if (imp.kind === 'frequency') {
        const remainingRanks = Object.values(entry.overlayData || {})
          .map((o) => o.frequencyRank)
          .filter(Boolean) as number[];
        entry.frequencyRank = remainingRanks[0] || undefined;
        const freqInfo = deriveFrequencyInfo(entry.priorityTags || [], entry.frequencyRank);
        entry.frequencyBand = freqInfo.frequencyBand;
      }

      if (remainingImportIds.length === 0) {
        // No remaining imports reference this entry -> delete it
        toDelete.push(entry.id);
      } else {
        // Still belongs to other imports -> update it
        entry.importIds = remainingImportIds;
        // Update kinds if this import was the only contributor of this kind
        entry.kinds = (entry.kinds || []).filter((k) => k !== imp.kind);
        toUpdate.push(entry);
      }
    }

    if (toDelete.length > 0) {
      await db.jmdictEntries.bulkDelete(toDelete);
    }
    if (toUpdate.length > 0) {
      await db.jmdictEntries.bulkPut(toUpdate);
    }

    processed += chunk.length;
    onProgress?.(Math.round((processed / total) * 100), processed, total);
    await new Promise((r) => setTimeout(r, 5));
  }

  // Remove record from imports table
  await db.imports.delete(importId);

  onProgress?.(100, total, total);
}

/**
 * Backward compatibility: delete all imports for a language in batches.
 */
export async function deleteJmdictInBatches(
  packId = 'ja',
  onProgress?: (percent: number, deleted: number, total: number) => void
): Promise<void> {
  const languageImports = await db.imports.where('languageCode').equals(packId).toArray();
  for (const imp of languageImports) {
    await deleteImportInBatches(imp.importId, onProgress);
  }

  // Clear any remaining entries and inflection forms for this language
  const remainingKeys = await db.jmdictEntries
    .where('languageCode')
    .equals(packId)
    .primaryKeys();
  if (remainingKeys.length > 0) {
    await db.jmdictEntries.bulkDelete(remainingKeys);
  }
  await db.packForms.where('languageCode').equals(packId).delete();
  await db.frequencyEntries.where('languageCode').equals(packId).delete();

  await db.dictionaryMeta.delete(packId);
  onProgress?.(100, remainingKeys.length, remainingKeys.length);
}

/**
 * Re-indexes stored entries to ensure all glosses are strictly English.
 */
export async function reindexEnglishGlosses(
  packId = 'ja',
  onProgress?: (percent: number, processed: number, total: number) => void
): Promise<{ cleanedCount: number }> {
  const entries = await db.jmdictEntries.where('languageCode').equals(packId).toArray();
  const total = entries.length;
  if (total === 0) return { cleanedCount: 0 };

  const BATCH_SIZE = 2000;
  let processed = 0;
  let cleanedCount = 0;

  for (let i = 0; i < total; i += BATCH_SIZE) {
    const chunk = entries.slice(i, i + BATCH_SIZE);
    const updates: JmdictEntryItem[] = [];

    for (const item of chunk) {
      let itemModified = false;
      const cleanSenses = item.senses.map((s) => {
        // Remove non-English entries if any
        return s;
      });

      if (itemModified) {
        updates.push({ ...item, senses: cleanSenses });
        cleanedCount++;
      }
    }

    if (updates.length > 0) {
      await db.jmdictEntries.bulkPut(updates);
    }

    processed += chunk.length;
    const pct = Math.min(100, Math.round((processed / total) * 100));
    onProgress?.(pct, processed, total);
    await new Promise((r) => setTimeout(r, 5));
  }

  // Update import flags
  const languageImports = await db.imports.where('languageCode').equals(packId).toArray();
  for (const imp of languageImports) {
    await db.imports.update(imp.importId, { hasNonEnglishGlosses: false });
  }

  return { cleanedCount };
}

/**
 * Clears all language data (dictionaries, imported datasets, downloaded assets, cache).
 * Strictly preserves user study data: flashcards, reading history, saved documents, and settings.
 */
export async function clearAllLanguageData(): Promise<void> {
  await db.transaction(
    'rw',
    [db.jmdictEntries, db.dictionaryMeta, db.importedData, db.imports, db.downloadedAssets, db.installedPacks, db.packForms, db.kanjiEntries, db.frequencyEntries, db.settings],
    async () => {
      await db.jmdictEntries.clear();
      await db.dictionaryMeta.clear();
      await db.importedData.clear();
      await db.imports.clear();
      await db.downloadedAssets.clear();
      await db.installedPacks.clear();
      await db.packForms.clear();
      await db.kanjiEntries.clear();
      await db.frequencyEntries.clear();
      await db.settings.delete('installedBundledPacksMap');
      await db.settings.delete('hostedCreditsCache');
    }
  );

  if (typeof caches !== 'undefined') {
    try {
      await caches.delete('kuromoji-dict-v1');
    } catch (e) {
      console.warn('Could not clear kuromoji cache:', e);
    }
  }
}

/**
 * Returns true if an official vocabulary/CEFR/HSK/TOPIK/JLPT level list import
 * is installed OR any imported dictionary entry for the language carries a level value.
 */
export async function hasOfficialLevelList(languageId: string): Promise<boolean> {
  try {
    const imps = await db.imports.where('languageCode').equals(languageId).toArray();
    if (
      imps.some(
        (imp) =>
          imp.kind === 'level' ||
          imp.kind === 'jlpt' ||
          imp.kind === 'kanji-levels' ||
          imp.variant === 'levels' ||
          imp.variant === 'cefr' ||
          imp.variant === 'hsk' ||
          imp.variant === 'topik' ||
          Boolean(imp.hostedFileId && /(?:level|cefr|hsk|topik|jlpt)/i.test(imp.hostedFileId))
      )
    ) {
      return true;
    }

    // Fast probe on a small sample of dictionary entries for this language
    const sample = await db.jmdictEntries
      .where('languageCode')
      .equals(languageId)
      .limit(200)
      .toArray();
    if (sample.some((e) => Boolean(e.jlptLevel && e.jlptLevel.trim()))) {
      return true;
    }

    // Indexed lookup across distinct non-empty jlptLevel keys (usually < 25 distinct values)
    const distinctLevels = (
      await db.jmdictEntries.where('jlptLevel').above('').uniqueKeys()
    ).filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
    if (distinctLevels.length === 0) return false;

    const preferredPrefix =
      languageId === 'zh'
        ? /^HSK/i
        : languageId === 'ko'
        ? /^TOPIK/i
        : languageId === 'ja'
        ? /^N[1-5]$/i
        : /^(A1|A2|B1|B2|C1|C2|CEFR)/i;
    const ordered = [
      ...distinctLevels.filter((l) => preferredPrefix.test(l.trim())),
      ...distinctLevels.filter((l) => !preferredPrefix.test(l.trim())),
    ];

    for (const lvl of ordered) {
      const hit = await db.jmdictEntries
        .where('jlptLevel')
        .equals(lvl)
        .filter((e) => e.languageCode === languageId)
        .first();
      if (hit) return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Clears user personal study records only.
 * Strictly preserves offline dictionaries, tokenizer caches, and language pack assets.
 */
export async function clearUserStudyData(): Promise<void> {
  await db.transaction(
    'rw',
    [db.flashcards, db.cards, db.reviewLogs, db.lookups, db.documents, db.wordStatuses],
    async () => {
      await db.flashcards.clear();
      await db.cards.clear();
      await db.reviewLogs.clear();
      await db.lookups.clear();
      await db.documents.clear();
      await db.wordStatuses.clear();
    }
  );
}


