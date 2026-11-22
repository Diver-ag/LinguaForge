import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import Dexie from 'dexie';
import {
  DB_BLOCKED_MESSAGE,
  DEFAULT_DB_OPEN_TIMEOUT_MS,
  LinguaForgeDatabase,
  clearDatabaseConflictState,
  clearLastDbError,
  db,
  ensureDatabaseOpen,
  getDatabaseConflictState,
  getDatabaseStatus,
  resetLocalDatabase,
  subscribeDatabaseConflict,
} from '../../db/db';
import {
  loadSavedDbOptimizationCheckpoint,
  runDbOptimizationJob,
} from '../../core/dbOptimizer';
import { exportEmergencyBackup } from '../../core/backup';
import { lookupJmdict } from '../../packs/japanese/jmdictLookup';
import { MANIFEST_FETCH_TIMEOUT_MS, fetchHostedCatalogManifest } from '../hostedCatalog';

async function runTests() {
  console.log('--- Running DB Migration, Resumable Optimizer & Recovery Tests ---');

  clearLastDbError();
  assert.equal(DEFAULT_DB_OPEN_TIMEOUT_MS, 60_000, 'Default DB open timeout must be 60 seconds');

  // 1. Verify v1 -> v16 lightweight schema upgrade + post-open resumable optimizer preserves all v1 data
  await db.delete();

  const legacyV1 = new Dexie('LinguaForgeDB');
  legacyV1.version(1).stores({
    documents: '++id, languageId, title, createdAt, updatedAt',
    wordStatuses: '++id, [word+languageId], word, languageId, status, updatedAt',
    lookups: '++id, [word+languageId], word, languageId, timestamp, count, documentId',
    eventLogs: '++id, type, timestamp',
    settings: 'key',
    flashcards: '++id, word, languageId, status, nextReviewDate, createdAt',
    downloadedAssets: '[packId+assetId], packId, assetId',
  });
  await legacyV1.open();
  await legacyV1.table('documents').add({
    title: 'Preserved v1 Text',
    content: '日本語の本',
    rawType: 'paste',
    languageId: 'ja',
    createdAt: 1000,
    updatedAt: 1000,
  });
  await legacyV1.table('wordStatuses').add({
    word: '本',
    languageId: 'ja',
    status: 'learning',
    updatedAt: 1000,
  });
  await legacyV1.table('lookups').add({
    word: '本',
    reading: 'ほん',
    meaning: 'book',
    languageId: 'ja',
    timestamp: 1000,
    count: 3,
  });
  await legacyV1.table('flashcards').add({
    word: '本',
    reading: 'ほん',
    meaning: 'book',
    languageId: 'ja',
    status: 'learning',
    createdAt: 1000,
  });
  await legacyV1.close();

  const upgradedFromV1 = new LinguaForgeDatabase();
  await upgradedFromV1.open();
  assert.equal((await upgradedFromV1.documents.toArray())[0].title, 'Preserved v1 Text');
  assert.equal((await upgradedFromV1.wordStatuses.toArray())[0].word, '本');
  assert.equal((await upgradedFromV1.lookups.toArray())[0].count, 3);

  // Run post-open optimization job to migrate legacy flashcards -> cards with FSRS defaults
  const v1OptResult = await runDbOptimizationJob({
    dbInstance: upgradedFromV1,
    batchSize: 50,
    yieldMs: 0,
  });
  assert.equal(v1OptResult.status, 'completed');
  const migratedCards = await upgradedFromV1.cards.toArray();
  assert.equal(migratedCards.length, 1);
  assert.equal(migratedCards[0].word, '本');
  assert.equal(migratedCards[0].state, 0);
  await upgradedFromV1.close();

  // 2. Verify v15 -> v16 migration keeps cards, reviewLogs, lookups, documents, wordStatuses, imports
  await db.delete();
  const legacyV15 = new Dexie('LinguaForgeDB');
  legacyV15.version(15).stores({
    documents: '++id, languageId, title, createdAt, updatedAt',
    wordStatuses: '++id, [word+languageId], word, languageId, status, updatedAt',
    lookups: '++id, [word+languageId], word, languageId, timestamp, count, documentId',
    eventLogs: '++id, type, timestamp',
    settings: 'key',
    flashcards: '++id, word, languageId, status, nextReviewDate, createdAt',
    downloadedAssets: '[packId+assetId], packId, assetId',
    jmdictEntries: 'id, languageCode, *forms, *importIds, *kinds, priorityScore, frequencyBand, jlptLevel',
    dictionaryMeta: 'key',
    importedData: '++id, languageId, fileName, type, importedAt',
    imports: 'importId, [languageCode+kind], languageCode, kind, fingerprint, date',
    kanjiEntries: 'character, jlptLevel, *importIds',
    decks: 'id, languageId, name, createdAt',
    cards:
      'id, deckId, languageId, cardType, word, lemma, [lemma+reading+cardType], [languageId+deckId], level, sourceDocId, *tags, suspended, buried, buriedUntil, state, due, createdAt, updatedAt',
    reviewLogs: 'id, cardId, deckId, languageId, reviewedAt, state, [languageId+reviewedAt], [deckId+reviewedAt]',
    exportHistory: 'id, exportedAt, languageId, format',
    installedPacks: 'languageId, installedAt, updatedAt, version',
    packForms: '[languageCode+form], languageCode, form',
    customPackAssets: 'id, languageId, category, createdAt',
  });
  await legacyV15.open();
  await legacyV15.table('documents').add({
    title: 'Saved Text v15',
    content: 'Hola mundo',
    rawType: 'paste',
    languageId: 'es',
    createdAt: 2000,
    updatedAt: 2000,
  });
  await legacyV15.table('wordStatuses').add({
    word: 'hola',
    languageId: 'es',
    status: 'known',
    updatedAt: 2000,
  });
  await legacyV15.table('lookups').add({
    word: 'hola',
    reading: 'hola',
    meaning: 'hello',
    languageId: 'es',
    timestamp: 2000,
    count: 5,
  });
  await legacyV15.table('cards').put({
    id: 'card-v15-1',
    deckId: 'default-es',
    languageId: 'es',
    cardType: 'word_to_meaning',
    word: 'hola',
    lemma: 'hola',
    reading: 'hola',
    meaning: 'hello',
    tags: [],
    notes: '',
    createdAt: 2000,
    updatedAt: 2000,
    suspended: false,
    buried: false,
    state: 2,
    due: 999999,
  });
  await legacyV15.table('reviewLogs').put({
    id: 'rev-v15-1',
    cardId: 'card-v15-1',
    deckId: 'default-es',
    languageId: 'es',
    rating: 3,
    reviewedAt: 2500,
    elapsed: 1200,
    previousState: 1,
    state: 2,
    scheduledDays: 4,
  });
  await legacyV15.table('imports').put({
    importId: 'imp-v15-es',
    languageCode: 'es',
    kind: 'dictionary',
    fileName: 'es-dict.csv',
    fileSize: 512,
    fingerprint: 'fp-15',
    date: 2000,
    entryCount: 10,
    version: '1.0',
  });
  await legacyV15.close();

  await db.open();
  assert.equal((await db.cards.get('card-v15-1'))?.word, 'hola');
  assert.equal((await db.reviewLogs.get('rev-v15-1'))?.rating, 3);
  assert.equal((await db.lookups.toArray())[0].word, 'hola');
  assert.equal((await db.documents.toArray())[0].title, 'Saved Text v15');
  assert.equal((await db.wordStatuses.toArray())[0].status, 'known');
  assert.equal((await db.imports.get('imp-v15-es'))?.fileName, 'es-dict.csv');

  // 3. Seed legacy jmdictEntries (missing languageCode/importIds/kinds), unnormalized frequencyEntries,
  //    verify lookups ALREADY work mid-job before backfill finishes, and test resumable batch interruption & continuation.
  await db.jmdictEntries.bulkPut([
    {
      id: 'jm-1',
      languageCode: '',
      forms: ['食べる', 'たべる'],
      kanji: [{ text: '食べる', common: true }],
      kana: [{ text: 'たべる', common: true }],
      senses: [{ partsOfSpeech: ['verb'], glosses: ['to eat'] }],
      primaryWord: '食べる',
      primaryReading: 'たべる',
      priorityScore: 100,
      priorityTags: ['ichi1'],
      importIds: [],
      kinds: [],
    },
    {
      id: 'jm-2',
      languageCode: '',
      forms: ['飲む', 'のむ'],
      kanji: [{ text: '飲む', common: true }],
      kana: [{ text: 'のむ', common: true }],
      senses: [{ partsOfSpeech: ['verb'], glosses: ['to drink'] }],
      primaryWord: '飲む',
      primaryReading: 'のむ',
      priorityScore: 95,
      priorityTags: ['ichi1'],
      importIds: [],
      kinds: [],
    },
    {
      id: 'jm-3',
      languageCode: '',
      forms: ['走る', 'はしる'],
      kanji: [{ text: '走る', common: true }],
      kana: [{ text: 'はしる', common: true }],
      senses: [{ partsOfSpeech: ['verb'], glosses: ['to run'] }],
      primaryWord: '走る',
      primaryReading: 'はしる',
      priorityScore: 90,
      priorityTags: ['ichi1'],
      importIds: [],
      kinds: [],
    },
  ]);

  await db.frequencyEntries.put({
    id: 'ja:たべる',
    languageCode: 'ja',
    word: 'たべる',
    normalizedWord: '',
    rank: 42,
    importIds: ['freq-ja'],
    updatedAt: 3000,
  });

  // Lookup BEFORE background backfill runs must still find '食べる'
  const preOptLookup = await lookupJmdict('食べる', '食べる', 'たべる', 'ja');
  assert.equal(preOptLookup.primaryEntry?.word, '食べる');
  assert.equal(preOptLookup.primaryEntry?.meanings[0], 'to eat');

  // Interruptible batched optimization: run 2 batches of batchSize=2, inspect checkpoint, then resume to completion
  const step1 = await runDbOptimizationJob({
    batchSize: 2,
    maxBatches: 2,
    yieldMs: 0,
    force: true,
  });
  assert.equal(step1.status, 'running', 'Optimizer should still be running after partial batch run');
  const savedCp1 = await loadSavedDbOptimizationCheckpoint();
  assert.ok(savedCp1);
  assert.equal(savedCp1.status, 'running');
  assert.ok(savedCp1.processedRows > 0);

  // Resume from saved checkpoint without force
  const step2 = await runDbOptimizationJob({
    batchSize: 2,
    yieldMs: 0,
  });
  assert.equal(step2.status, 'completed');
  assert.equal(step2.percent, 100);

  const backfilledJm3 = await db.jmdictEntries.get('jm-3');
  assert.equal(backfilledJm3?.languageCode, 'ja');
  assert.deepEqual(backfilledJm3?.importIds, ['legacy-jmdict-ja']);
  assert.deepEqual(backfilledJm3?.kinds, ['dictionary']);

  const backfilledFreq = await db.frequencyEntries.get('ja:たべる');
  assert.equal(backfilledFreq?.normalizedWord, 'たべる');

  const backfilledImp = await db.imports.get('imp-v15-es');
  assert.equal(backfilledImp?.sourceTag, 'manual');

  // 4. Verify emergency backup export works even when Dexie singleton is closed (raw IDB read path)
  await db.close();
  assert.equal(db.isOpen(), false);
  const emergency = await exportEmergencyBackup('LinguaForgeDB');
  assert.equal(emergency.counts.cards, 1);
  assert.equal(emergency.counts.reviewLogs, 1);
  assert.equal(emergency.counts.lookups, 1);
  assert.equal(emergency.counts.documents, 1);
  assert.equal(emergency.counts.wordStatuses, 1);
  const parsedEmergency = JSON.parse(emergency.json);
  assert.equal(parsedEmergency.appName, 'LinguaForge');
  assert.equal(parsedEmergency.documents[0].title, 'Saved Text v15');

  // Reopen for status & conflict checks
  await ensureDatabaseOpen(2000);
  const status = await getDatabaseStatus();
  assert.equal(status.isOpen, true);
  assert.equal(status.schemaVersion, 16);
  assert.equal(status.tableCounts.cards, 1);
  assert.equal(status.tableCounts.jmdictEntries, 3);
  assert.equal(status.tableCounts.frequencyEntries, 1);

  // 5. Verify db 'blocked' and 'versionchange' handlers close the connection, emit message, and record lastError
  clearDatabaseConflictState();
  const seenStates: string[] = [];
  const unsub = subscribeDatabaseConflict((s) => {
    if (s.blocked && s.message) seenStates.push(`${s.reason}:${s.message}`);
  });

  db.on('blocked').fire({} as IDBVersionChangeEvent);
  assert.equal(db.isOpen(), false, 'db.on("blocked") must close db connection');
  assert.equal(getDatabaseConflictState().blocked, true);
  assert.equal(getDatabaseConflictState().message, DB_BLOCKED_MESSAGE);

  clearDatabaseConflictState();
  await ensureDatabaseOpen(2000);
  assert.equal(db.isOpen(), true);

  db.on('versionchange').fire({ oldVersion: 16, newVersion: 17 } as IDBVersionChangeEvent);
  assert.equal(db.isOpen(), false, 'db.on("versionchange") must close db connection');
  assert.equal(getDatabaseConflictState().blocked, true);
  assert.equal(getDatabaseConflictState().message, DB_BLOCKED_MESSAGE);
  assert.equal(seenStates.includes(`blocked:${DB_BLOCKED_MESSAGE}`), true);
  assert.equal(seenStates.includes(`versionchange:${DB_BLOCKED_MESSAGE}`), true);
  unsub();

  // Reopen cleanly and check lastError is populated
  clearDatabaseConflictState();
  await ensureDatabaseOpen(2000);
  const statusWithErr = await getDatabaseStatus();
  assert.equal(statusWithErr.lastError?.message, DB_BLOCKED_MESSAGE);

  // 6. Verify ensureDatabaseOpen rejects cleanly within timeout if open stalls
  const origOpen = db.open.bind(db);
  await db.close();
  (db as any).open = () => new Promise<Dexie>(() => {}); // never resolves
  let timeoutErr: Error | null = null;
  try {
    await ensureDatabaseOpen(60);
  } catch (err: any) {
    timeoutErr = err;
  } finally {
    (db as any).open = origOpen;
  }
  assert.ok(timeoutErr);
  assert.equal(timeoutErr.message.includes('Timed out'), true);

  // 7. Verify resetLocalDatabase cleanly deletes LinguaForgeDB
  await ensureDatabaseOpen(2000);
  await resetLocalDatabase();
  assert.equal(db.isOpen(), false);
  await ensureDatabaseOpen(2000);
  assert.equal(await db.cards.count(), 0);
  assert.equal(await db.documents.count(), 0);

  // 8. Verify fetchHostedCatalogManifest exposes 10s timeout constant & catches aborted/timed out fetch cleanly
  assert.equal(MANIFEST_FETCH_TIMEOUT_MS, 10_000);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const res = await fetchHostedCatalogManifest({
      manifestUrl: 'https://cdn.example.com/unreachable-manifest.json',
    });
    assert.equal(res.manifest, null);
    assert.equal(res.fromCache, false);
    assert.ok(res.error);
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('ALL DB MIGRATION, RESUMABLE OPTIMIZER & RECOVERY TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
