import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { db } from '../../db/db';
import {
  DEFAULT_HOSTED_MANIFEST_URL,
  FRIENDLY_SERVER_ERROR,
  checkAllHostedManifestFiles,
  computeHostedLanguageStatus,
  computeSha256Hex,
  downloadHostedLanguageFiles,
  downloadSelectedHostedLanguages,
  fetchHostedCatalogManifest,
  getCachedHostedManifest,
  getHostedCreditsCache,
  getHostedFileDiagnostics,
  getHostedManifestUrl,
  installCompleteHostedDictionary,
  parseHostedCatalogManifest,
  removeHostedLanguagePack,
  resetHostedFileDiagnosticsForTest,
  resolveHostedFileUrl,
  testHostedLanguageFiles,
  type HostedCatalogManifest,
} from '../hostedCatalog';
import {
  WORKER_UNAVAILABLE_NOTE,
  getImportWorkerStatus,
  importCustomLanguageJsonOrCsv,
  resetImportWorkerStatusForTest,
} from '../packManager';
import { saveDeveloperSettings } from '../studySettings';
import { getLanguagePack } from '../../packs/registry';

function sha256Of(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').toLowerCase();
}

async function runTests() {
  console.log('--- Running Hosted Catalog (One-Tap Language Downloads) Tests ---');

  await db.delete();
  await db.open();

  const encoder = new TextEncoder();

  // Sample payloads
  const esCommonCsv = encoder.encode(
    'word,reading,meaning,pos,level\n' +
      'libro,libro,"book; volume",noun,A1\n' +
      'agua,agua,water,noun,A1\n' +
      'hablar,hablar,"to speak; to talk",verb,A1\n'
  );
  const esFullCsv = encoder.encode(
    'word,reading,meaning,pos,level\n' +
      'libro,libro,"book; volume",noun,A1\n' +
      'agua,agua,water,noun,A1\n' +
      'hablar,hablar,"to speak; to talk",verb,A1\n' +
      'efímero,efímero,ephemeral,adjective,C1\n'
  );
  const esFreqCsv = encoder.encode('word,rank\nagua,12\nlibro,45\nhablar,88\n');
  const esCreditsTxt = encoder.encode(
    'Spanish Dictionary Credits\nSource: OpenLexicon CC-BY-SA 4.0\n'
  );

  const frDictGz = new Uint8Array(
    gzipSync(
      Buffer.from(
        'word,reading,meaning,pos,level\nbonjour,bonjour,hello,interjection,A1\nmerci,merci,thank you,interjection,A1\n',
        'utf-8'
      )
    )
  );
  const frFreqCsv = encoder.encode('word,rank\nbonjour,5\nmerci,9\n');
  const frCreditsTxt = encoder.encode('French Data Credits - MIT\n');

  const manifestUrl = 'https://cdn.example.com/catalog/v3.2/manifest.json';

  const manifestPayload: HostedCatalogManifest = {
    schema: 1,
    version: '3.2.0',
    languages: [
      {
        code: 'es',
        name: 'Spanish',
        nativeName: 'Español',
        badge: '🇪🇸',
        levelSystem: 'CEFR',
        license: 'CC BY-SA 4.0',
        sources: 'OpenLexicon Spanish + Subtlex-ES',
        defaultDownloadBytes:
          esCommonCsv.byteLength + esFreqCsv.byteLength + esCreditsTxt.byteLength,
        files: [
          {
            id: 'es-dict-common',
            kind: 'dictionary',
            variant: 'common',
            label: 'Spanish Common Dictionary',
            url: 'packs/es/es-common.csv',
            sizeBytes: esCommonCsv.byteLength,
            sha256: sha256Of(esCommonCsv),
            installByDefault: true,
          },
          {
            id: 'es-dict-full',
            kind: 'dictionary',
            variant: 'full',
            label: 'Spanish Complete Dictionary',
            url: 'packs/es/es-full.csv',
            sizeBytes: esFullCsv.byteLength,
            sha256: sha256Of(esFullCsv),
            installByDefault: false,
            replaces: 'es-dict-common',
          },
          {
            id: 'es-freq',
            kind: 'frequency',
            variant: 'default',
            label: 'Spanish Frequency List',
            url: 'packs/es/es-freq.csv',
            sizeBytes: esFreqCsv.byteLength,
            sha256: sha256Of(esFreqCsv),
            installByDefault: true,
          },
          {
            id: 'es-credits',
            kind: 'credits',
            label: 'Spanish Credits & License',
            url: 'packs/es/CREDITS.txt',
            sizeBytes: esCreditsTxt.byteLength,
            sha256: sha256Of(esCreditsTxt),
            installByDefault: true,
          },
        ],
      },
      {
        code: 'fr',
        name: 'French',
        nativeName: 'Français',
        badge: '🇫🇷',
        levelSystem: 'CEFR',
        license: 'MIT',
        sources: 'OpenLexicon French',
        defaultDownloadBytes:
          frDictGz.byteLength + frFreqCsv.byteLength + frCreditsTxt.byteLength,
        files: [
          {
            id: 'fr-dict-common',
            kind: 'dictionary',
            variant: 'common',
            label: 'French Common Dictionary',
            url: 'https://cdn.example.com/catalog/v3.2/packs/fr/fr-common.csv.gz',
            sizeBytes: frDictGz.byteLength,
            sha256: sha256Of(frDictGz),
            installByDefault: true,
          },
          {
            id: 'fr-freq',
            kind: 'frequency',
            variant: 'default',
            label: 'French Frequency List',
            url: 'packs/fr/fr-freq.csv',
            sizeBytes: frFreqCsv.byteLength,
            sha256: sha256Of(frFreqCsv),
            installByDefault: true,
          },
          {
            id: 'fr-credits',
            kind: 'credits',
            label: 'French Credits',
            url: 'packs/fr/CREDITS.txt',
            sizeBytes: frCreditsTxt.byteLength,
            sha256: sha256Of(frCreditsTxt),
            installByDefault: true,
          },
        ],
      },
    ],
  };

  // 1. Parsing & URL resolution checks
  const parsed = parseHostedCatalogManifest(manifestPayload);
  assert.ok(parsed);
  assert.equal(parsed.languages.length, 2);
  assert.equal(
    resolveHostedFileUrl('packs/es/es-common.csv', manifestUrl),
    'https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv'
  );
  assert.equal(
    resolveHostedFileUrl('https://other.example.com/a.csv', manifestUrl),
    'https://other.example.com/a.csv'
  );

  // Default URL check (@v4.0) + DeveloperSettings custom URL check
  assert.equal(DEFAULT_HOSTED_MANIFEST_URL.includes('@v4.0/'), true);
  assert.equal(await getHostedManifestUrl(), DEFAULT_HOSTED_MANIFEST_URL);
  await saveDeveloperSettings({ hostedManifestUrl: manifestUrl });
  assert.equal(await getHostedManifestUrl(), manifestUrl);

  const hashCheck = await computeSha256Hex(esCommonCsv);
  assert.equal(hashCheck, sha256Of(esCommonCsv));

  const originalFetch = globalThis.fetch;
  try {
    let manifestOffline = false;
    let corruptFirstEsCommonAttempt = true;
    let alwaysCorruptUrl: string | null = null;
    let failNetworkUrl: string | null = null;
    const hitCounts: Record<string, number> = {};

    const fileMap: Record<string, Uint8Array> = {
      'https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv': esCommonCsv,
      'https://cdn.example.com/catalog/v3.2/packs/es/es-full.csv': esFullCsv,
      'https://cdn.example.com/catalog/v3.2/packs/es/es-freq.csv': esFreqCsv,
      'https://cdn.example.com/catalog/v3.2/packs/es/CREDITS.txt': esCreditsTxt,
      'https://cdn.example.com/catalog/v3.2/packs/fr/fr-common.csv.gz': frDictGz,
      'https://cdn.example.com/catalog/v3.2/packs/fr/fr-freq.csv': frFreqCsv,
      'https://cdn.example.com/catalog/v3.2/packs/fr/CREDITS.txt': frCreditsTxt,
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      hitCounts[url] = (hitCounts[url] || 0) + 1;

      if (url === manifestUrl) {
        if (manifestOffline) {
          throw new TypeError('Failed to fetch');
        }
        return new Response(JSON.stringify(manifestPayload), { status: 200 });
      }

      if (failNetworkUrl === url) {
        throw new TypeError('Network unreachable');
      }

      if (alwaysCorruptUrl === url) {
        return new Response(encoder.encode('CORRUPTED_BYTES'), { status: 200 });
      }

      if (
        url === 'https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv' &&
        corruptFirstEsCommonAttempt
      ) {
        corruptFirstEsCommonAttempt = false;
        const corrupted = Buffer.from(esCommonCsv);
        corrupted[0] = corrupted[0] ^ 0xff;
        return new Response(corrupted, { status: 200 });
      }

      const body = fileMap[url];
      if (body) {
        return new Response(Buffer.from(body), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    // 2. Fetch live manifest & verify offline fallback
    const liveRes = await fetchHostedCatalogManifest();
    assert.equal(liveRes.fromCache, false);
    assert.ok(liveRes.manifest);
    assert.equal(liveRes.manifest.version, '3.2.0');

    manifestOffline = true;
    const offlineRes = await fetchHostedCatalogManifest();
    assert.equal(offlineRes.fromCache, true);
    assert.ok(offlineRes.manifest);
    assert.equal(offlineRes.error, FRIENDLY_SERVER_ERROR);
    const cached = await getCachedHostedManifest();
    assert.ok(cached);
    manifestOffline = false;

    // Seed personal user data & a manual Spanish import BEFORE hosted actions
    // to prove nothing personal or manual gets overwritten/deleted!
    const nowTs = Date.now();
    await db.cards.put({
      id: 'card-keep-1',
      deckId: 'default-es',
      languageId: 'es',
      cardType: 'word_to_meaning',
      word: 'hola',
      lemma: 'hola',
      reading: 'hola',
      meaning: 'hello',
      tags: [],
      notes: '',
      createdAt: nowTs,
      updatedAt: nowTs,
      suspended: false,
      buried: false,
      due: nowTs,
      stability: 1,
      difficulty: 5,
      elapsedDays: 0,
      scheduledDays: 1,
      reps: 1,
      lapses: 0,
      state: 1,
    });
    const keepLookupId = await db.lookups.put({
      word: 'hola',
      reading: 'hola',
      meaning: 'hello',
      languageId: 'es',
      timestamp: nowTs,
      count: 1,
    });
    const keepDocId = await db.documents.put({
      title: 'Mi texto',
      content: 'Hola libro.',
      rawType: 'paste',
      languageId: 'es',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    const manualRes = await importCustomLanguageJsonOrCsv(
      'es',
      encoder.encode('word,reading,meaning\nventana,ventana,window\n'),
      'dictionary',
      'my-manual-es.csv',
      { sourceTag: 'manual' }
    );
    assert.equal(manualRes.importedCount, 1);

    // 3. Download Spanish sequentially (dictionary -> frequency -> credits)
    // First attempt on es-common.csv returns corrupted hash -> auto retries ONCE and succeeds!
    const esLang = parsed.languages.find((l) => l.code === 'es')!;
    const frLang = parsed.languages.find((l) => l.code === 'fr')!;
    const progressStages: string[] = [];

    const esInstallRes = await downloadHostedLanguageFiles(esLang, parsed, manifestUrl, {
      onProgress: (p) => progressStages.push(p.stage),
    });

    assert.equal(esInstallRes.failedFiles.length, 0);
    assert.equal(esInstallRes.installedFiles.length, 3); // 3 installByDefault: true files (not full)
    assert.equal(
      progressStages.some((s) => s.includes('retrying once')),
      true,
      'Must automatically retry once on checksum/size mismatch'
    );
    assert.equal(
      hitCounts['https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv'],
      2
    );

    // Verify dictionary + frequency + credits actually usable
    const esPack = getLanguagePack('es');
    const aguaLookup = await esPack.lookup('agua');
    assert.ok(aguaLookup);
    assert.equal(aguaLookup.meanings.includes('water'), true);
    assert.equal(aguaLookup.frequencyRank, 12);

    const creditsCache = await getHostedCreditsCache();
    assert.ok(creditsCache.es);
    assert.equal(creditsCache.es.text.includes('OpenLexicon CC-BY-SA 4.0'), true);

    // Verify full dictionary prompt state
    const esStatus = await computeHostedLanguageStatus(esLang);
    assert.equal(esStatus.isInstalled, true);
    assert.equal(esStatus.hasFullDictionary, false);
    assert.ok(esStatus.fullVariantFile);
    assert.equal(esStatus.updateAvailable, false);
    assert.equal(esStatus.manualImports.length, 1);
    assert.equal(esStatus.hostedImports.length, 3);

    // 4. Re-running download with unchanged SHA-256 skips unchanged files cleanly
    const hitsBeforeSkip =
      hitCounts['https://cdn.example.com/catalog/v3.2/packs/es/es-freq.csv'];
    const rerunRes = await downloadHostedLanguageFiles(esLang, parsed, manifestUrl);
    assert.equal(rerunRes.skippedFiles.length, 3);
    assert.equal(rerunRes.installedFiles.length, 0);
    assert.equal(
      hitCounts['https://cdn.example.com/catalog/v3.2/packs/es/es-freq.csv'],
      hitsBeforeSkip,
      'Unchanged sha256 files must not be re-fetched'
    );

    // 5. Optional complete dictionary ("variant: full") replaces common without touching freq/manual/study data
    const fullRes = await installCompleteHostedDictionary(esLang, parsed, manifestUrl);
    assert.equal(fullRes.failedFiles.length, 0);
    assert.equal(fullRes.installedFiles.length, 1);
    assert.equal(fullRes.replacedImportIds.length, 1);

    const efimero = await esPack.lookup('efímero');
    assert.ok(efimero);
    assert.equal(efimero.meanings.includes('ephemeral'), true);
    const ventanaManual = await esPack.lookup('ventana');
    assert.ok(ventanaManual, 'Manual import must remain untouched when upgrading to full dict');
    assert.equal(ventanaManual.isSampleFallback, false);
    const esStatusAfterFull = await computeHostedLanguageStatus(esLang);
    assert.equal(esStatusAfterFull.hasFullDictionary, true);
    assert.equal(esStatusAfterFull.hostedImports.length, 3); // full + freq + credits

    // 6. Failure isolation & persistent Retry-able failure across multiple languages
    alwaysCorruptUrl = 'https://cdn.example.com/catalog/v3.2/packs/fr/fr-freq.csv';
    const hitsFrFreqBefore = hitCounts[alwaysCorruptUrl] || 0;
    const batchFailRes = await downloadSelectedHostedLanguages([esLang, frLang], parsed, manifestUrl);
    // Spanish already complete; French fails ONLY on fr-freq.csv after retrying once, while fr-dict and fr-credits still install!
    assert.equal(batchFailRes.completedLanguages.includes('es'), true);
    assert.equal(batchFailRes.failedLanguages.length, 1);
    assert.equal(batchFailRes.partialLanguages.includes('fr'), true);
    assert.equal(hitCounts[alwaysCorruptUrl] - hitsFrFreqBefore, 2); // 1 initial + 1 automatic retry
    alwaysCorruptUrl = null;

    // Network failure produces friendly message
    failNetworkUrl = 'https://cdn.example.com/catalog/v3.2/packs/fr/fr-freq.csv';
    const retryNetFail = await downloadHostedLanguageFiles(frLang, parsed, manifestUrl, {
      filesToInstall: batchFailRes.failedLanguages[0].failures.map((f) => f.file),
    });
    assert.equal(retryNetFail.failedFiles.length, 1);
    assert.equal(retryNetFail.failedFiles[0].error, FRIENDLY_SERVER_ERROR);
    failNetworkUrl = null;

    // Retry ONLY the failed French frequency file -> succeeds!
    const retryOk = await downloadHostedLanguageFiles(frLang, parsed, manifestUrl, {
      filesToInstall: retryNetFail.failedFiles.map((f) => f.file),
    });
    assert.equal(retryOk.failedFiles.length, 0);
    assert.equal(retryOk.installedFiles.length, 1);
    const frPack = getLanguagePack('fr');
    const bonjour = await frPack.lookup('bonjour');
    assert.ok(bonjour);
    assert.equal(bonjour.frequencyRank, 5);

    // 7. Update detection when manifest sha256 changes
    const updatedFrFreq = encoder.encode('word,rank\nbonjour,2\nmerci,7\n');
    fileMap['https://cdn.example.com/catalog/v3.2/packs/fr/fr-freq.csv'] = updatedFrFreq;
    const updatedManifest: HostedCatalogManifest = {
      ...parsed,
      version: '3.2.1',
      languages: parsed.languages.map((l) =>
        l.code === 'fr'
          ? {
              ...l,
              files: l.files.map((f) =>
                f.id === 'fr-freq'
                  ? {
                      ...f,
                      sizeBytes: updatedFrFreq.byteLength,
                      sha256: sha256Of(updatedFrFreq),
                    }
                  : f
              ),
            }
          : l
      ),
    };
    const updatedFrLang = updatedManifest.languages.find((l) => l.code === 'fr')!;
    const frStatusBeforeUpdate = await computeHostedLanguageStatus(updatedFrLang);
    assert.equal(frStatusBeforeUpdate.updateAvailable, true);
    assert.deepEqual(
      frStatusBeforeUpdate.filesToUpdate.map((f) => f.id),
      ['fr-freq']
    );

    const frUpdateRes = await downloadHostedLanguageFiles(updatedFrLang, updatedManifest, manifestUrl, {
      filesToInstall: frStatusBeforeUpdate.filesToUpdate,
    });
    assert.equal(frUpdateRes.failedFiles.length, 0);
    const bonjourUpdated = await frPack.lookup('bonjour');
    assert.equal(bonjourUpdated?.frequencyRank, 2);

    // 8. Developer check across all manifest files
    const devChecks = await checkAllHostedManifestFiles(updatedManifest, manifestUrl);
    assert.equal(devChecks.length, 7);
    assert.equal(
      devChecks.every((c) => c.ok),
      true
    );

    // 9. Remove hosted-only preserves manual imports & all user study data
    const rmHostedOnly = await removeHostedLanguagePack('es', { includeManual: false });
    assert.equal(rmHostedOnly.removedCount, 3);
    assert.equal(rmHostedOnly.remainingManualCount, 1);

    // Manual Spanish word still works; hosted words gone; flashcards/history/docs preserved!
    assert.ok(await esPack.lookup('ventana'));
    assert.equal(await esPack.lookup('efímero'), null);
    assert.ok(await db.cards.get('card-keep-1'));
    assert.ok(await db.lookups.get(keepLookupId));
    assert.ok(await db.documents.get(keepDocId));
    assert.equal(await getHostedManifestUrl(), manifestUrl);

    // Removing with includeManual: true deletes the manual Spanish import too, STILL leaving study data intact!
    const rmWithManual = await removeHostedLanguagePack('es', { includeManual: true });
    assert.equal(rmWithManual.removedCount, 1);
    assert.equal(rmWithManual.remainingManualCount, 0);
    assert.equal(await esPack.lookup('ventana'), null);
    assert.equal(await db.jmdictEntries.where('languageCode').equals('es').count(), 0);
    assert.ok(await db.cards.get('card-keep-1'));
    assert.ok(await db.lookups.get(keepLookupId));
    assert.ok(await db.documents.get(keepDocId));

    // 10. Hosted kind: "forms" incremental upgrade (@v3.2 -> @v4.0), progress stage formatting, durationMs, and cleanup
    const esV32Manifest: HostedCatalogManifest = {
      ...parsed,
      languages: [esLang],
    };
    await downloadHostedLanguageFiles(esLang, esV32Manifest, manifestUrl);
    const hitsDictBeforeFormsUpdate =
      hitCounts['https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv'] || 0;

    const esFormsCsv = encoder.encode('form,lemma\nhablando,hablar\nhablamos,hablar\naguas,agua\nmadrugando,madrugar\n');
    const esFormsUrl = 'https://cdn.example.com/catalog/v4.0/packs/es/es-forms.csv';
    fileMap[esFormsUrl] = esFormsCsv;
    const esV4Lang = {
      ...esLang,
      defaultDownloadBytes: esLang.defaultDownloadBytes + esFormsCsv.byteLength,
      files: [
        ...esLang.files,
        {
          id: 'es-forms',
          kind: 'forms' as const,
          variant: 'default',
          label: 'Spanish Word Forms',
          url: esFormsUrl,
          sizeBytes: esFormsCsv.byteLength,
          sha256: sha256Of(esFormsCsv),
          installByDefault: true,
        },
      ],
    };
    const v4Manifest: HostedCatalogManifest = {
      schema: 1,
      version: '4.0.0',
      languages: [esV4Lang],
    };

    const statusForV4 = await computeHostedLanguageStatus(esV4Lang);
    assert.equal(statusForV4.isInstalled, true);
    assert.equal(statusForV4.updateAvailable, true);
    assert.deepEqual(
      statusForV4.filesToUpdate.map((f) => f.id),
      ['es-forms'],
      'Upgrade from v3.2 -> v4.0 must mark ONLY the new forms file for download'
    );

    const v4Stages: string[] = [];
    const v4Percents: number[] = [];
    const v4UpdateRes = await downloadHostedLanguageFiles(esV4Lang, v4Manifest, manifestUrl, {
      filesToInstall: statusForV4.filesToUpdate,
      onProgress: (p) => {
        v4Stages.push(p.stage);
        v4Percents.push(p.overallPercent);
      },
    });
    assert.equal(v4UpdateRes.failedFiles.length, 0);
    assert.equal(v4UpdateRes.installedFiles.map((f) => f.id).join(','), 'es-forms');
    assert.equal(
      hitCounts['https://cdn.example.com/catalog/v3.2/packs/es/es-common.csv'],
      hitsDictBeforeFormsUpdate,
      'Incremental update must NOT re-download dictionary'
    );
    assert.equal(v4Percents[0], 0, 'First progress value must be 0% until real bytes arrive');
    assert.equal(
      v4Stages.some((s) => s.startsWith('Downloading')),
      true,
      `Expected Downloading stage, got: ${v4Stages.join(' | ')}`
    );
    assert.equal(
      v4Stages.some((s) => s === 'Checking file'),
      true,
      `Expected Checking file stage, got: ${v4Stages.join(' | ')}`
    );
    assert.equal(
      v4Stages.some((s) => s.startsWith('Importing')),
      true,
      `Expected Importing stage, got: ${v4Stages.join(' | ')}`
    );
    assert.equal(
      v4Stages.some((s) => s === 'Saving'),
      true,
      `Expected Saving stage, got: ${v4Stages.join(' | ')}`
    );

    const hablandoLookup = await esPack.lookup('hablando');
    assert.ok(hablandoLookup && hablandoLookup.word === 'hablar');
    assert.equal(hablandoLookup.inflectedSurface, 'hablando');
    assert.equal(hablandoLookup.isSampleFallback, false);

    const esImportsNow = await db.imports.where('languageCode').equals('es').toArray();
    const formsImp = esImportsNow.find((imp) => imp.kind === 'forms');
    assert.ok(formsImp && typeof formsImp.durationMs === 'number' && formsImp.durationMs >= 0);

    // Removing hosted Spanish cleans up packForms as well (only starter fallback remains if word is in starter lexicon)
    await removeHostedLanguagePack('es', { includeManual: false });
    assert.equal(await db.packForms.where('languageCode').equals('es').count(), 0);
    const hablandoAfterRemove = await esPack.lookup('hablando');
    assert.equal(hablandoAfterRemove === null || hablandoAfterRemove.isSampleFallback === true, true);

    // 11. Worker startup timeout (silent stall), error fallback, and main-thread batched import
    const koDictCsv = encoder.encode('word,reading,meaning,pos,level\n한국,hanguk,Korea,noun,1\n사랑,sarang,love,noun,1\n');
    const koDictUrl = 'https://cdn.example.com/catalog/v4.0/packs/ko/ko-common.csv';
    fileMap[koDictUrl] = koDictCsv;
    const koLang = {
      code: 'ko',
      name: 'Korean',
      nativeName: '한국어',
      badge: '🇰🇷',
      levelSystem: 'TOPIK',
      license: 'CC BY-SA 4.0',
      sources: 'KENGDIC',
      defaultDownloadBytes: koDictCsv.byteLength,
      files: [
        {
          id: 'ko-dict-common',
          kind: 'dictionary' as const,
          variant: 'common',
          label: 'Korean Common Dictionary',
          url: koDictUrl,
          sizeBytes: koDictCsv.byteLength,
          sha256: sha256Of(koDictCsv),
          installByDefault: true,
        },
      ],
    };
    const koManifest: HostedCatalogManifest = {
      schema: 1,
      version: '4.0.0',
      languages: [koLang],
    };

    const origWorker = (globalThis as any).Worker;
    try {
      // 11a. Worker hangs silently on startup -> terminates after timeout and falls back to main thread
      resetImportWorkerStatusForTest();
      let terminatedSilentWorker = false;
      (globalThis as any).Worker = class HangingWorker {
        onmessage: ((ev: any) => void) | null = null;
        onerror: ((ev: any) => void) | null = null;
        postMessage() {
          // Never emits ready or progress
        }
        terminate() {
          terminatedSilentWorker = true;
        }
      };

      const koFallbackRes = await importCustomLanguageJsonOrCsv(
        'ko',
        koDictCsv,
        'dictionary',
        'ko-common.csv',
        { sourceTag: 'manual', workerStartupTimeoutMs: 35 }
      );
      assert.equal(terminatedSilentWorker, true, 'Stalled worker must be terminated');
      assert.equal(koFallbackRes.executionThread, 'main-thread');
      assert.equal(koFallbackRes.importedCount, 2);
      assert.equal(getImportWorkerStatus().unavailable, true);
      assert.equal(getImportWorkerStatus().reason, WORKER_UNAVAILABLE_NOTE);

      // 11b. Worker fires onerror immediately -> falls back to main thread
      resetImportWorkerStatusForTest();
      let terminatedErrWorker = false;
      (globalThis as any).Worker = class ErrorWorker {
        onmessage: ((ev: any) => void) | null = null;
        onerror: ((ev: any) => void) | null = null;
        postMessage() {
          setTimeout(() => this.onerror?.(new Event('error')), 5);
        }
        terminate() {
          terminatedErrWorker = true;
        }
      };
      const koErrFallbackRes = await importCustomLanguageJsonOrCsv(
        'ko',
        koDictCsv,
        'dictionary',
        'ko-err.csv',
        { sourceTag: 'manual', workerStartupTimeoutMs: 500 }
      );
      assert.equal(terminatedErrWorker, true);
      assert.equal(koErrFallbackRes.executionThread, 'main-thread');
      assert.equal(getImportWorkerStatus().unavailable, true);

      // 11c. Worker hangs AFTER sending ready -> 60s import no-progress watchdog triggers named error
      resetImportWorkerStatusForTest();
      let terminatedPostReadyWorker = false;
      (globalThis as any).Worker = class ReadyThenStallWorker {
        onmessage: ((ev: any) => void) | null = null;
        onerror: ((ev: any) => void) | null = null;
        constructor() {
          setTimeout(() => this.onmessage?.({ data: { type: 'ready' } }), 5);
        }
        postMessage() {
          // Never completes or sends progress
        }
        terminate() {
          terminatedPostReadyWorker = true;
        }
      };
      const stalledImportRes = await downloadHostedLanguageFiles(koLang, koManifest, manifestUrl, {
        timeouts: {
          workerStartupTimeoutMs: 500,
          importNoProgressTimeoutMs: 45,
        },
      });
      assert.equal(terminatedPostReadyWorker, true);
      assert.equal(stalledImportRes.failedFiles.length, 1);
      assert.equal(
        stalledImportRes.failedFiles[0].error,
        'Korean: dictionary (common words) stopped while importing'
      );
    } finally {
      (globalThis as any).Worker = origWorker;
      resetImportWorkerStatusForTest();
    }

    await removeHostedLanguagePack('ko', { includeManual: true });

    // 12. Network 30s no-progress watchdog & testHostedLanguageFiles + diagnostics
    resetHostedFileDiagnosticsForTest();
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === koDictUrl) {
          const stalledStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('word,reading,meaning\n'));
              // Never closes or sends more chunks
            },
          });
          return new Response(stalledStream, {
            status: 200,
            headers: { 'content-length': String(koDictCsv.byteLength) },
          });
        }
        return prevFetch(input);
      }) as typeof fetch;

      const netStallRes = await downloadHostedLanguageFiles(koLang, koManifest, manifestUrl, {
        timeouts: {
          networkNoProgressTimeoutMs: 45,
          networkTotalTimeoutMs: 2000,
        },
      });
      assert.equal(netStallRes.failedFiles.length, 1);
      assert.equal(
        netStallRes.failedFiles[0].error,
        'Korean: dictionary (common words) stopped while downloading'
      );
    } finally {
      globalThis.fetch = prevFetch;
    }

    // 13. testHostedLanguageFiles verifies files without importing anything into IndexedDB
    resetHostedFileDiagnosticsForTest();
    const koEntriesBeforeTest = await db.jmdictEntries.where('languageCode').equals('ko').count();
    assert.equal(koEntriesBeforeTest, 0);
    const testResults = await testHostedLanguageFiles(koLang, manifestUrl);
    assert.equal(testResults.length, 1);
    assert.equal(testResults[0].ok, true);
    assert.equal(testResults[0].httpStatus, 200);
    assert.equal(testResults[0].actualBytes, koDictCsv.byteLength);
    assert.equal(testResults[0].actualSha256, sha256Of(koDictCsv));
    const koEntriesAfterTest = await db.jmdictEntries.where('languageCode').equals('ko').count();
    assert.equal(koEntriesAfterTest, 0, 'testHostedLanguageFiles must NOT import into IndexedDB');

    const diags = getHostedFileDiagnostics();
    const koDiag = diags['ko:ko-dict-common'];
    assert.ok(koDiag);
    assert.equal(koDiag.lastStatus, 'ok');
    assert.equal(koDiag.httpStatus, 200);
    assert.equal(koDiag.bytesReceived, koDictCsv.byteLength);
    assert.equal(koDiag.expectedBytes, koDictCsv.byteLength);
    assert.equal(koDiag.computedSha256, sha256Of(koDictCsv));
    assert.equal(typeof koDiag.phaseSeconds.downloading, 'number');
    assert.equal(typeof koDiag.phaseSeconds.checking, 'number');
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('ALL HOSTED CATALOG TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
