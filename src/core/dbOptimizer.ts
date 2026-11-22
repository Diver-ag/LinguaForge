import {
  db,
  type CardItem,
  type FlashcardItem,
  type FrequencyEntryItem,
  type ImportRecord,
  type JmdictEntryItem,
  type LinguaForgeDatabase,
} from '../db/db';
import { collectNormalizedForms, normalizeLookupKey } from './textNormalize';

export const DB_OPTIMIZER_SETTINGS_KEY = 'dbOptimizationJobV1';
export const DB_OPTIMIZER_TARGET_VERSION = 16;
export const DB_OPTIMIZER_BATCH_SIZE = 2000;

export type DbOptimizationPhase =
  | 'legacyMeta'
  | 'cards'
  | 'jmdictEntries'
  | 'frequencyEntries'
  | 'imports'
  | 'done';

export interface DbOptimizationCheckpoint {
  targetVersion: number;
  status: 'idle' | 'running' | 'completed' | 'error';
  phase: DbOptimizationPhase;
  lastKey: string | number | null;
  processedRows: number;
  totalRows: number;
  updatedRows: number;
  startedAt: number;
  updatedAt: number;
  completedAt?: number;
  lastError?: string | null;
}

export interface DbOptimizationProgress {
  status: 'idle' | 'running' | 'completed' | 'error';
  phase: DbOptimizationPhase;
  percent: number;
  processedRows: number;
  totalRows: number;
  updatedRows: number;
  lastError: string | null;
}

type OptimizationListener = (progress: DbOptimizationProgress) => void;

const listeners = new Set<OptimizationListener>();
let activeRunPromise: Promise<DbOptimizationProgress> | null = null;

let currentProgress: DbOptimizationProgress = {
  status: 'idle',
  phase: 'legacyMeta',
  percent: 0,
  processedRows: 0,
  totalRows: 0,
  updatedRows: 0,
  lastError: null,
};

function emitProgress(next: DbOptimizationProgress): void {
  currentProgress = next;
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getDbOptimizationProgress(): DbOptimizationProgress {
  return currentProgress;
}

export function subscribeDbOptimizationProgress(listener: OptimizationListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function yieldToEventLoop(delayMs = 15): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

function computePercent(processedRows: number, totalRows: number, status: DbOptimizationProgress['status']): number {
  if (status === 'completed') return 100;
  if (totalRows <= 0) return 0;
  return Math.min(99, Math.max(0, Math.round((processedRows / totalRows) * 100)));
}

function checkpointToProgress(cp: DbOptimizationCheckpoint): DbOptimizationProgress {
  return {
    status: cp.status,
    phase: cp.phase,
    percent: computePercent(cp.processedRows, cp.totalRows, cp.status),
    processedRows: cp.processedRows,
    totalRows: cp.totalRows,
    updatedRows: cp.updatedRows,
    lastError: cp.lastError ?? null,
  };
}

async function computeTotalRows(database: LinguaForgeDatabase): Promise<number> {
  const [flashCount, cardsCount, jmdictCount, freqCount, importsCount] = await Promise.all([
    database.flashcards.count().catch(() => 0),
    database.cards.count().catch(() => 0),
    database.jmdictEntries.count().catch(() => 0),
    database.frequencyEntries.count().catch(() => 0),
    database.imports.count().catch(() => 0),
  ]);
  return flashCount + cardsCount + jmdictCount + freqCount + importsCount;
}

async function ensureLegacyMetadataAndDecks(database: LinguaForgeDatabase): Promise<void> {
  const now = Date.now();
  const defaultLangs = ['ja', 'es'];

  for (const langId of defaultLangs) {
    const deckId = `default-${langId}`;
    const existing = await database.decks.get(deckId).catch(() => null);
    if (!existing) {
      await database.decks
        .put({
          id: deckId,
          name: 'Default',
          languageId: langId,
          createdAt: now,
          description: 'Default vocabulary deck',
        })
        .catch(() => {});
    }
  }

  // Migrate any legacy importedData metadata rows into imports table (typically 0-20 rows)
  const oldImports = await database.importedData.toArray().catch(() => []);
  for (const imp of oldImports) {
    const impId = `imp-${imp.id || now}`;
    const existingImp = await database.imports.get(impId).catch(() => null);
    if (!existingImp) {
      await database.imports
        .put({
          importId: impId,
          languageCode: imp.languageId || 'ja',
          kind: imp.type || 'dictionary',
          fileName: imp.fileName || 'imported.json',
          fileSize: imp.sizeBytes || 0,
          fingerprint: `fingerprint-${imp.fileName}-${imp.entryCount}`,
          date: imp.importedAt || now,
          entryCount: imp.entryCount || 0,
          version: imp.version,
          sourceTag: 'manual',
        })
        .catch(() => {});
    }
  }

  // Ensure installedPacks has 'ja' entry if JA dictionary entries exist or to mirror v13 starter state
  const existingJaPack = await database.installedPacks.get('ja').catch(() => null);
  if (!existingJaPack) {
    const firstJmdict = await database.jmdictEntries.limit(1).toArray().catch(() => []);
    if (firstJmdict.length > 0) {
      const approxCount = await database.jmdictEntries.count().catch(() => 0);
      await database.installedPacks
        .put({
          languageId: 'ja',
          version: '1.0.4',
          installedAt: now,
          updatedAt: now,
          source: 'cloud',
          entryCount: approxCount,
          sizeBytes: approxCount * 220,
          subpacks: ['jmdict-core'],
        })
        .catch(() => {});
    }
  }
}

async function migrateFlashcardBatch(
  database: LinguaForgeDatabase,
  afterId: number | null,
  batchSize: number
): Promise<{ rowsProcessed: number; rowsUpdated: number; nextKey: number | null; done: boolean }> {
  const collection =
    afterId !== null
      ? database.flashcards.where(':id').above(afterId)
      : database.flashcards.orderBy(':id');
  const batch = (await collection.limit(batchSize).toArray()) as FlashcardItem[];

  if (batch.length === 0) {
    return { rowsProcessed: 0, rowsUpdated: 0, nextKey: null, done: true };
  }

  const now = Date.now();
  const candidateIds = batch.map((fc, idx) =>
    fc.id !== undefined ? `card-legacy-${fc.id}` : `card-legacy-${fc.createdAt || now}-${idx}`
  );
  const existingCards = await database.cards.bulkGet(candidateIds);

  const decksToEnsure = new Set<string>();
  const cardsToPut: CardItem[] = [];

  for (let i = 0; i < batch.length; i++) {
    const fc = batch[i];
    if (existingCards[i]) continue;
    const langId = fc.languageId || 'ja';
    decksToEnsure.add(langId);
    const created = fc.createdAt || now;
    cardsToPut.push({
      id: candidateIds[i],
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
      sourceDocId: undefined,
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
    });
  }

  for (const langId of decksToEnsure) {
    const deckId = `default-${langId}`;
    const existing = await database.decks.get(deckId).catch(() => null);
    if (!existing) {
      await database.decks.put({
        id: deckId,
        name: 'Default',
        languageId: langId,
        createdAt: now,
        description: 'Default vocabulary deck',
      });
    }
  }

  if (cardsToPut.length > 0) {
    await database.cards.bulkPut(cardsToPut);
  }

  const lastItem = batch[batch.length - 1];
  const nextKey = typeof lastItem.id === 'number' ? lastItem.id : null;
  return {
    rowsProcessed: batch.length,
    rowsUpdated: cardsToPut.length,
    nextKey,
    done: batch.length < batchSize || nextKey === null,
  };
}

async function optimizeCardsBatch(
  database: LinguaForgeDatabase,
  afterId: string | null,
  batchSize: number
): Promise<{ rowsProcessed: number; rowsUpdated: number; nextKey: string | null; done: boolean }> {
  const collection =
    afterId !== null
      ? database.cards.where(':id').above(afterId)
      : database.cards.orderBy(':id');
  const batch = await collection.limit(batchSize).toArray();

  if (batch.length === 0) {
    return { rowsProcessed: 0, rowsUpdated: 0, nextKey: null, done: true };
  }

  const now = Date.now();
  const updates: CardItem[] = [];

  for (const card of batch) {
    let changed = false;
    const next: CardItem = { ...card };

    if (next.state === undefined || next.state === null) {
      next.state = 0;
      changed = true;
    }
    if (next.stability === undefined || next.stability === null) {
      next.stability = 0;
      changed = true;
    }
    if (next.difficulty === undefined || next.difficulty === null) {
      next.difficulty = 0;
      changed = true;
    }
    if (next.reps === undefined || next.reps === null) {
      next.reps = 0;
      changed = true;
    }
    if (next.lapses === undefined || next.lapses === null) {
      next.lapses = 0;
      changed = true;
    }
    if (next.scheduledDays === undefined || next.scheduledDays === null) {
      next.scheduledDays = 0;
      changed = true;
    }
    if (next.elapsedDays === undefined || next.elapsedDays === null) {
      next.elapsedDays = 0;
      changed = true;
    }
    if (next.learningSteps === undefined || next.learningSteps === null) {
      next.learningSteps = 0;
      changed = true;
    }
    if (next.due === undefined || next.due === null) {
      next.due = next.createdAt || now;
      changed = true;
    }
    if (!Array.isArray(next.tags)) {
      next.tags = [];
      changed = true;
    }
    if (!next.lemma && next.word) {
      next.lemma = next.word;
      changed = true;
    }

    if (changed) {
      updates.push(next);
    }
  }

  if (updates.length > 0) {
    await database.cards.bulkPut(updates);
  }

  const nextKey = batch[batch.length - 1].id;
  return {
    rowsProcessed: batch.length,
    rowsUpdated: updates.length,
    nextKey,
    done: batch.length < batchSize,
  };
}

async function optimizeJmdictBatch(
  database: LinguaForgeDatabase,
  afterId: string | null,
  batchSize: number
): Promise<{ rowsProcessed: number; rowsUpdated: number; nextKey: string | null; done: boolean }> {
  const collection =
    afterId !== null
      ? database.jmdictEntries.where(':id').above(afterId)
      : database.jmdictEntries.orderBy(':id');
  const batch = await collection.limit(batchSize).toArray();

  if (batch.length === 0) {
    return { rowsProcessed: 0, rowsUpdated: 0, nextKey: null, done: true };
  }

  const defaultImportId = 'legacy-jmdict-ja';
  let sawLegacyImportId = false;
  const updates: JmdictEntryItem[] = [];

  for (const entry of batch) {
    let changed = false;
    const next: JmdictEntryItem = { ...entry };

    if (!next.languageCode) {
      next.languageCode = 'ja';
      changed = true;
    }
    if (!Array.isArray(next.importIds) || next.importIds.length === 0) {
      next.importIds = [defaultImportId];
      sawLegacyImportId = true;
      changed = true;
    }
    if (!Array.isArray(next.kinds) || next.kinds.length === 0) {
      next.kinds = ['dictionary'];
      changed = true;
    }

    // Ensure normalized lookup keys exist in forms for non-empty primaryWord/kana/kanji
    const baseForms = Array.isArray(next.forms) ? next.forms : [];
    const expectedNorm = collectNormalizedForms(
      [
        next.primaryWord,
        next.primaryReading,
        ...(next.kanji || []).map((k) => k.text),
        ...(next.kana || []).map((k) => k.text),
      ].filter(Boolean),
      next.languageCode
    );
    if (expectedNorm.length > 0) {
      const formSet = new Set(baseForms);
      let missingForm = false;
      for (const f of expectedNorm) {
        if (!formSet.has(f)) {
          formSet.add(f);
          missingForm = true;
        }
      }
      if (missingForm) {
        next.forms = Array.from(formSet);
        changed = true;
      }
    }

    if (changed) {
      updates.push(next);
    }
  }

  if (updates.length > 0) {
    await database.jmdictEntries.bulkPut(updates);
  }

  if (sawLegacyImportId) {
    const existingLegacyImport = await database.imports.get(defaultImportId).catch(() => null);
    if (!existingLegacyImport) {
      const meta = await database.dictionaryMeta.get('ja').catch(() => null);
      const count = await database.jmdictEntries.count().catch(() => updates.length);
      await database.imports
        .put({
          importId: defaultImportId,
          languageCode: 'ja',
          kind: 'dictionary',
          fileName: meta?.fileName || 'jmdict-eng-legacy.json',
          fileSize: meta?.sizeBytes || count * 220,
          fingerprint: `legacy-fingerprint-${count}`,
          date: meta?.importedAt || Date.now(),
          entryCount: count,
          version: meta?.version || 'legacy',
          sourceTag: 'manual',
        })
        .catch(() => {});
    }
  }

  const nextKey = batch[batch.length - 1].id;
  return {
    rowsProcessed: batch.length,
    rowsUpdated: updates.length,
    nextKey,
    done: batch.length < batchSize,
  };
}

async function optimizeFrequencyBatch(
  database: LinguaForgeDatabase,
  afterId: string | null,
  batchSize: number
): Promise<{ rowsProcessed: number; rowsUpdated: number; nextKey: string | null; done: boolean }> {
  const collection =
    afterId !== null
      ? database.frequencyEntries.where(':id').above(afterId)
      : database.frequencyEntries.orderBy(':id');
  const batch = await collection.limit(batchSize).toArray();

  if (batch.length === 0) {
    return { rowsProcessed: 0, rowsUpdated: 0, nextKey: null, done: true };
  }

  const updates: FrequencyEntryItem[] = [];
  for (const row of batch) {
    let changed = false;
    const next: FrequencyEntryItem = { ...row };
    const langCode = next.languageCode || 'ja';

    if (!next.languageCode) {
      next.languageCode = langCode;
      changed = true;
    }
    const expectedNorm = normalizeLookupKey(next.word || next.normalizedWord || '', langCode);
    if (expectedNorm && next.normalizedWord !== expectedNorm) {
      next.normalizedWord = expectedNorm;
      changed = true;
    }
    if (!Array.isArray(next.importIds)) {
      next.importIds = [];
      changed = true;
    }

    if (changed) {
      updates.push(next);
    }
  }

  if (updates.length > 0) {
    await database.frequencyEntries.bulkPut(updates);
  }

  const nextKey = batch[batch.length - 1].id;
  return {
    rowsProcessed: batch.length,
    rowsUpdated: updates.length,
    nextKey,
    done: batch.length < batchSize,
  };
}

async function optimizeImportsBatch(
  database: LinguaForgeDatabase,
  afterId: string | null,
  batchSize: number
): Promise<{ rowsProcessed: number; rowsUpdated: number; nextKey: string | null; done: boolean }> {
  const collection =
    afterId !== null
      ? database.imports.where(':id').above(afterId)
      : database.imports.orderBy(':id');
  const batch = await collection.limit(batchSize).toArray();

  if (batch.length === 0) {
    return { rowsProcessed: 0, rowsUpdated: 0, nextKey: null, done: true };
  }

  const updates: ImportRecord[] = [];
  for (const imp of batch) {
    if (!imp.sourceTag) {
      updates.push({
        ...imp,
        sourceTag: imp.hostedFileId ? 'hosted' : 'manual',
      });
    }
  }

  if (updates.length > 0) {
    await database.imports.bulkPut(updates);
  }

  const nextKey = batch[batch.length - 1].importId;
  return {
    rowsProcessed: batch.length,
    rowsUpdated: updates.length,
    nextKey,
    done: batch.length < batchSize,
  };
}

async function saveCheckpoint(
  database: LinguaForgeDatabase,
  cp: DbOptimizationCheckpoint
): Promise<void> {
  try {
    await database.settings.put({
      key: DB_OPTIMIZER_SETTINGS_KEY,
      value: cp,
    });
  } catch {
    // Ignore transient settings write failure
  }
}

export async function loadSavedDbOptimizationCheckpoint(
  database: LinguaForgeDatabase = db
): Promise<DbOptimizationCheckpoint | null> {
  try {
    if (!database.isOpen()) return null;
    const saved = await database.settings.get(DB_OPTIMIZER_SETTINGS_KEY);
    if (saved?.value && typeof saved.value === 'object') {
      return saved.value as DbOptimizationCheckpoint;
    }
  } catch {
    // Ignore settings read errors
  }
  return null;
}

export interface RunDbOptimizationOptions {
  dbInstance?: LinguaForgeDatabase;
  batchSize?: number;
  force?: boolean;
  maxBatches?: number;
  yieldMs?: number;
}

/**
 * Runs post-open table backfills and index normalizations in small resumable batches
 * (~2,000 rows per batch), persisting cursor progress after every batch.
 */
export async function runDbOptimizationJob(
  options: RunDbOptimizationOptions = {}
): Promise<DbOptimizationProgress> {
  const database = options.dbInstance || db;
  const batchSize = Math.max(1, options.batchSize ?? DB_OPTIMIZER_BATCH_SIZE);
  const yieldMs = options.yieldMs ?? 15;
  const maxBatches = options.maxBatches ?? Number.POSITIVE_INFINITY;

  // Prevent overlapping background loops on the singleton database
  if (database === db && activeRunPromise && !options.force) {
    return activeRunPromise;
  }

  const execute = async (): Promise<DbOptimizationProgress> => {
    try {
      if (!database.isOpen()) {
        await database.open();
      }

      const existing = options.force
        ? null
        : await loadSavedDbOptimizationCheckpoint(database);

      if (
        existing &&
        existing.status === 'completed' &&
        existing.targetVersion >= DB_OPTIMIZER_TARGET_VERSION
      ) {
        const doneProg = checkpointToProgress(existing);
        if (database === db) emitProgress(doneProg);
        return doneProg;
      }

      const totalRows = await computeTotalRows(database);
      const now = Date.now();

      let checkpoint: DbOptimizationCheckpoint =
        existing && existing.targetVersion === DB_OPTIMIZER_TARGET_VERSION && existing.status !== 'completed'
          ? {
              ...existing,
              status: 'running',
              totalRows: Math.max(totalRows, existing.processedRows),
              updatedAt: now,
              lastError: null,
            }
          : {
              targetVersion: DB_OPTIMIZER_TARGET_VERSION,
              status: 'running',
              phase: 'legacyMeta',
              lastKey: null,
              processedRows: 0,
              totalRows,
              updatedRows: 0,
              startedAt: now,
              updatedAt: now,
              lastError: null,
            };

      if (checkpoint.totalRows === 0) {
        await ensureLegacyMetadataAndDecks(database);
        checkpoint = {
          ...checkpoint,
          status: 'completed',
          phase: 'done',
          lastKey: null,
          updatedAt: Date.now(),
          completedAt: Date.now(),
        };
        await saveCheckpoint(database, checkpoint);
        const doneProg = checkpointToProgress(checkpoint);
        if (database === db) emitProgress(doneProg);
        return doneProg;
      }

      if (database === db) emitProgress(checkpointToProgress(checkpoint));
      await saveCheckpoint(database, checkpoint);

      if (checkpoint.phase === 'legacyMeta' && checkpoint.lastKey === null) {
        await ensureLegacyMetadataAndDecks(database);
      }

      let batchesExecuted = 0;

      while (checkpoint.phase !== 'done' && batchesExecuted < maxBatches) {
        if (!database.isOpen()) break;

        if (checkpoint.phase === 'legacyMeta') {
          const res = await migrateFlashcardBatch(
            database,
            typeof checkpoint.lastKey === 'number' ? checkpoint.lastKey : null,
            batchSize
          );
          checkpoint.processedRows += res.rowsProcessed;
          checkpoint.updatedRows += res.rowsUpdated;
          if (res.done) {
            checkpoint.phase = 'cards';
            checkpoint.lastKey = null;
          } else {
            checkpoint.lastKey = res.nextKey;
          }
        } else if (checkpoint.phase === 'cards') {
          const res = await optimizeCardsBatch(
            database,
            typeof checkpoint.lastKey === 'string' ? checkpoint.lastKey : null,
            batchSize
          );
          checkpoint.processedRows += res.rowsProcessed;
          checkpoint.updatedRows += res.rowsUpdated;
          if (res.done) {
            checkpoint.phase = 'jmdictEntries';
            checkpoint.lastKey = null;
          } else {
            checkpoint.lastKey = res.nextKey;
          }
        } else if (checkpoint.phase === 'jmdictEntries') {
          const res = await optimizeJmdictBatch(
            database,
            typeof checkpoint.lastKey === 'string' ? checkpoint.lastKey : null,
            batchSize
          );
          checkpoint.processedRows += res.rowsProcessed;
          checkpoint.updatedRows += res.rowsUpdated;
          if (res.done) {
            checkpoint.phase = 'frequencyEntries';
            checkpoint.lastKey = null;
          } else {
            checkpoint.lastKey = res.nextKey;
          }
        } else if (checkpoint.phase === 'frequencyEntries') {
          const res = await optimizeFrequencyBatch(
            database,
            typeof checkpoint.lastKey === 'string' ? checkpoint.lastKey : null,
            batchSize
          );
          checkpoint.processedRows += res.rowsProcessed;
          checkpoint.updatedRows += res.rowsUpdated;
          if (res.done) {
            checkpoint.phase = 'imports';
            checkpoint.lastKey = null;
          } else {
            checkpoint.lastKey = res.nextKey;
          }
        } else if (checkpoint.phase === 'imports') {
          const res = await optimizeImportsBatch(
            database,
            typeof checkpoint.lastKey === 'string' ? checkpoint.lastKey : null,
            batchSize
          );
          checkpoint.processedRows += res.rowsProcessed;
          checkpoint.updatedRows += res.rowsUpdated;
          if (res.done) {
            checkpoint.phase = 'done';
            checkpoint.lastKey = null;
            checkpoint.status = 'completed';
            checkpoint.completedAt = Date.now();
          } else {
            checkpoint.lastKey = res.nextKey;
          }
        }

        batchesExecuted += 1;
        checkpoint.totalRows = Math.max(checkpoint.totalRows, checkpoint.processedRows);
        checkpoint.updatedAt = Date.now();
        await saveCheckpoint(database, checkpoint);
        if (database === db) emitProgress(checkpointToProgress(checkpoint));

        if (checkpoint.phase !== 'done' && batchesExecuted < maxBatches) {
          await yieldToEventLoop(yieldMs);
        }
      }

      return checkpointToProgress(checkpoint);
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err || 'Background optimization failed.');
      const errProgress: DbOptimizationProgress = {
        ...currentProgress,
        status: 'error',
        lastError: msg,
      };
      if (database === db) emitProgress(errProgress);
      return errProgress;
    } finally {
      if (database === db) {
        activeRunPromise = null;
      }
    }
  };

  if (database === db) {
    activeRunPromise = execute();
    return activeRunPromise;
  }
  return execute();
}
