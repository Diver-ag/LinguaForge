import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { db } from '../../db/db';
import JSZip from 'jszip';
import {
  DEFAULT_HOSTED_MANIFEST_URL,
  FRIENDLY_SERVER_ERROR,
  LARGE_DICT_NO_PROGRESS_TIMEOUT_MS,
  LARGE_DICT_TOTAL_TIMEOUT_MS,
  checkAllHostedManifestFiles,
  computeHostedLanguageStatus,
  computeSha256Hex,
  downloadHostedLanguageFiles,
  downloadSelectedHostedLanguages,
  fetchHostedCatalogManifest,
  getCachedHostedManifest,
  getHostedCreditsCache,
  getHostedFileDiagnostics,
  getHostedFileTimeoutDefaults,
  getHostedManifestUrl,
  installCommonHostedDictionary,
  installCompleteHostedDictionary,
  parseHostedCatalogManifest,
  removeHostedLanguagePack,
  removeManualDictionaryImports,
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
import {
  DEVELOPER_SETTINGS_KEY,
  HOSTED_MANIFEST_CACHE_KEY,
  LEGACY_HOSTED_MANIFEST_CACHE_KEY,
  PACK_MANIFEST_URL_KEY,
  getDeveloperSettings,
  migrateHostedManifestUrlSettings,
  resetHostedManifestUrl,
  saveDeveloperSettings,
} from '../studySettings';
import { exportFullBackup, restoreFromBackup } from '../backup';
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

  // Default URL check (@v5.0) + @v4.0 legacy auto-migration + DeveloperSettings custom URL check
  assert.equal(DEFAULT_HOSTED_MANIFEST_URL.includes('@v5.0/'), true);
  assert.equal(await getHostedManifestUrl(), DEFAULT_HOSTED_MANIFEST_URL);
  await saveDeveloperSettings({
    hostedManifestUrl: 'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v4.0/manifest.json',
  });
  const migratedDev = await getDeveloperSettings();
  assert.equal(migratedDev.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);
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

    // -----------------------------------------------------------------------
    // 14. Japanese in Hosted Catalog: jmdict-simplified-zip, kanji-levels,
    //     common-words switch, manual import replacement, 60s/10m timeouts, rowsImported
    // -----------------------------------------------------------------------
    resetHostedFileDiagnosticsForTest();
    const jaFullJsonZip = new JSZip();
    jaFullJsonZip.file(
      'jmdict-eng-3.6.1.json',
      JSON.stringify({
        words: [
          {
            id: '101',
            kanji: [{ text: '猫', common: true, tags: ['ichi1'] }],
            kana: [{ text: 'ねこ', common: true, tags: ['ichi1'] }],
            sense: [
              {
                partOfSpeech: ['n'],
                gloss: [
                  { lang: 'eng', text: 'cat' },
                  { lang: 'ger', text: 'Katze' },
                ],
              },
              {
                partOfSpeech: ['n'],
                gloss: [{ lang: 'eng', text: 'shamisen' }],
              },
            ],
          },
          {
            id: '102',
            kanji: [{ text: '食べる', common: true, tags: ['ichi1'] }],
            kana: [{ text: 'たべる', common: true, tags: ['ichi1'] }],
            sense: [
              {
                partOfSpeech: ['v1', 'vt'],
                gloss: [{ lang: 'eng', text: 'to eat' }],
              },
            ],
          },
          {
            id: '103',
            kanji: [{ text: '刹那', common: false, tags: [] }],
            kana: [{ text: 'せつな', common: false, tags: [] }],
            sense: [
              {
                partOfSpeech: ['n'],
                gloss: [{ lang: 'eng', text: 'moment; instant' }],
              },
            ],
          },
        ],
      })
    );
    const jaFullZipBytes = await jaFullJsonZip.generateAsync({ type: 'uint8array' });

    const jaCommonJsonZip = new JSZip();
    jaCommonJsonZip.file(
      'jmdict-eng-common-3.6.1.json',
      JSON.stringify({
        words: [
          {
            id: '101',
            kanji: [{ text: '猫', common: true, tags: ['ichi1'] }],
            kana: [{ text: 'ねこ', common: true, tags: ['ichi1'] }],
            sense: [
              {
                partOfSpeech: ['n'],
                gloss: [{ lang: 'eng', text: 'cat' }],
              },
            ],
          },
        ],
      })
    );
    const jaCommonZipBytes = await jaCommonJsonZip.generateAsync({ type: 'uint8array' });

    const jaKanjiCsv = encoder.encode(
      'kanji,extra_strokes,level\n猫,11,N3\n食,9,N5\n学,8,N5\n'
    );
    const jaFreqCsv = encoder.encode('word,rank\n食べる,35\n猫,210\n');
    const jaCreditsTxt = encoder.encode('JMdict (EDRDG) CC-BY-SA 4.0 + JLPT kanji levels\n');

    const jaFullUrl = 'https://cdn.example.com/catalog/v5.0/packs/ja/jmdict-eng-full.json.zip';
    const jaCommonUrl = 'https://cdn.example.com/catalog/v5.0/packs/ja/jmdict-eng-common.json.zip';
    const jaKanjiUrl = 'https://cdn.example.com/catalog/v5.0/packs/ja/kanji-levels.csv';
    const jaFreqUrl = 'https://cdn.example.com/catalog/v5.0/packs/ja/ja-freq.csv';
    const jaCreditsUrl = 'https://cdn.example.com/catalog/v5.0/packs/ja/CREDITS.txt';

    fileMap[jaFullUrl] = jaFullZipBytes;
    fileMap[jaCommonUrl] = jaCommonZipBytes;
    fileMap[jaKanjiUrl] = jaKanjiCsv;
    fileMap[jaFreqUrl] = jaFreqCsv;
    fileMap[jaCreditsUrl] = jaCreditsTxt;

    const jaManifestPayload: HostedCatalogManifest = {
      schema: 1,
      version: '5.0.0',
      languages: [
        {
          code: 'ja',
          name: 'Japanese',
          nativeName: '日本語',
          badge: '🇯🇵',
          levelSystem: 'JLPT',
          license: 'CC BY-SA 4.0',
          sources: 'JMdict + EDRDG',
          defaultDownloadBytes:
            jaFullZipBytes.byteLength +
            jaKanjiCsv.byteLength +
            jaFreqCsv.byteLength +
            jaCreditsTxt.byteLength,
          files: [
            {
              id: 'ja-dict-full',
              kind: 'dictionary',
              format: 'jmdict-simplified-zip',
              variant: 'full',
              label: 'JMdict Full Dictionary',
              url: jaFullUrl,
              sizeBytes: jaFullZipBytes.byteLength,
              sha256: sha256Of(jaFullZipBytes),
              installByDefault: true,
              replaces: 'ja-dict-common',
            },
            {
              id: 'ja-dict-common',
              kind: 'dictionary',
              format: 'jmdict-simplified-zip',
              variant: 'common',
              label: 'JMdict Common-Words Dictionary',
              url: jaCommonUrl,
              sizeBytes: jaCommonZipBytes.byteLength,
              sha256: sha256Of(jaCommonZipBytes),
              installByDefault: false,
              replaces: 'ja-dict-full',
            },
            {
              id: 'ja-kanji-levels',
              kind: 'kanji-levels',
              label: 'Japanese Kanji JLPT Levels',
              url: jaKanjiUrl,
              sizeBytes: jaKanjiCsv.byteLength,
              sha256: sha256Of(jaKanjiCsv),
              installByDefault: true,
            },
            {
              id: 'ja-freq',
              kind: 'frequency',
              label: 'Japanese Frequency',
              url: jaFreqUrl,
              sizeBytes: jaFreqCsv.byteLength,
              sha256: sha256Of(jaFreqCsv),
              installByDefault: true,
            },
            {
              id: 'ja-credits',
              kind: 'credits',
              label: 'Japanese Credits',
              url: jaCreditsUrl,
              sizeBytes: jaCreditsTxt.byteLength,
              sha256: sha256Of(jaCreditsTxt),
              installByDefault: true,
            },
          ],
        },
      ],
    };

    const parsedJaManifest = parseHostedCatalogManifest(jaManifestPayload);
    assert.ok(parsedJaManifest);
    const jaLang = parsedJaManifest.languages[0];
    assert.equal(jaLang.files[0].format, 'jmdict-simplified-zip');
    assert.equal(jaLang.files[2].kind, 'kanji-levels');

    // 14a. Timeout defaults: JA dictionary gets 60s no-progress and 10 minute total limit; others keep 30s/120s/60s
    const jaDictTimeouts = getHostedFileTimeoutDefaults('ja', jaLang.files[0]);
    assert.equal(jaDictTimeouts.networkNoProgressTimeoutMs, LARGE_DICT_NO_PROGRESS_TIMEOUT_MS);
    assert.equal(jaDictTimeouts.networkTotalTimeoutMs, LARGE_DICT_TOTAL_TIMEOUT_MS);
    assert.equal(jaDictTimeouts.importNoProgressTimeoutMs, LARGE_DICT_NO_PROGRESS_TIMEOUT_MS);
    const jaKanjiTimeouts = getHostedFileTimeoutDefaults('ja', jaLang.files[2]);
    assert.equal(jaKanjiTimeouts.networkNoProgressTimeoutMs, 30_000);
    assert.equal(jaKanjiTimeouts.networkTotalTimeoutMs, 120_000);
    const esDictTimeouts = getHostedFileTimeoutDefaults('es', esLang.files[0]);
    assert.equal(esDictTimeouts.networkNoProgressTimeoutMs, 30_000);
    assert.equal(esDictTimeouts.networkTotalTimeoutMs, 120_000);

    // 14b. Download JA hosted files & verify dictionary multi-sense, kanji-levels, frequency, credits, rowsImported
    const jaStages: string[] = [];
    const jaInstallRes = await downloadHostedLanguageFiles(jaLang, parsedJaManifest, manifestUrl, {
      onProgress: (p) => jaStages.push(p.stage),
    });
    assert.equal(jaInstallRes.failedFiles.length, 0);
    assert.equal(jaInstallRes.installedFiles.length, 4);

    const jaPack = getLanguagePack('ja');
    const nekoEntry = await jaPack.lookup('猫');
    assert.ok(nekoEntry);
    assert.equal(nekoEntry.isSampleFallback, false);
    assert.equal(nekoEntry.meanings.includes('cat'), true);
    assert.equal(nekoEntry.meanings.includes('shamisen'), true);
    assert.equal(nekoEntry.meanings.includes('Katze'), false);
    assert.equal(nekoEntry.frequencyRank, 210);

    const setsunaEntry = await jaPack.lookup('刹那');
    assert.ok(setsunaEntry && setsunaEntry.meanings.includes('moment; instant'));

    const shokuKanji = await db.kanjiEntries.get('食');
    assert.ok(shokuKanji);
    assert.equal(shokuKanji.jlptLevel, 'N5');
    const nekoKanji = await db.kanjiEntries.get('猫');
    assert.ok(nekoKanji && nekoKanji.jlptLevel === 'N3');

    const jaCredits = await getHostedCreditsCache();
    assert.ok(jaCredits.ja && jaCredits.ja.text.includes('JMdict (EDRDG)'));

    const jaDiags = getHostedFileDiagnostics();
    assert.equal(jaDiags['ja:ja-dict-full']?.rowsImported, 3);
    assert.equal(jaDiags['ja:ja-kanji-levels']?.rowsImported, 3);
    assert.equal(jaDiags['ja:ja-freq']?.rowsImported, 2);
    assert.equal(jaDiags['ja:ja-credits']?.rowsImported, 0);

    const jaStatusAfterFull = await computeHostedLanguageStatus(jaLang);
    assert.equal(jaStatusAfterFull.hasFullDictionary, true);
    assert.equal(jaStatusAfterFull.hasCommonDictionary, false);
    assert.equal(jaStatusAfterFull.updateAvailable, false);
    assert.ok(jaStatusAfterFull.commonVariantFile);

    // 14c. Switch to the smaller common-words dictionary cleanly
    const commonSwitchRes = await installCommonHostedDictionary(
      jaLang,
      parsedJaManifest,
      manifestUrl
    );
    assert.equal(commonSwitchRes.failedFiles.length, 0);
    assert.equal(commonSwitchRes.replacedImportIds.length, 1);
    assert.ok(await jaPack.lookup('猫'));
    assert.equal(await jaPack.lookup('刹那'), null);

    const jaStatusAfterCommon = await computeHostedLanguageStatus(jaLang);
    assert.equal(jaStatusAfterCommon.hasCommonDictionary, true);
    assert.equal(jaStatusAfterCommon.hasFullDictionary, false);
    assert.equal(jaStatusAfterCommon.updateAvailable, false);

    // Clean up hosted JA before testing manual import detection
    await removeHostedLanguagePack('ja', { includeManual: true });
    assert.equal(await db.jmdictEntries.where('languageCode').equals('ja').count(), 0);

    // 14d. Existing manual Japanese import >= 10,000 entries -> hasManualQualifiedDictionary
    //      & removeManualDictionaryImports preserves frequency/study data cleanly
    await db.imports.put({
      importId: 'imp-manual-ja-big',
      languageCode: 'ja',
      kind: 'dictionary',
      fileName: 'my-jmdict.json',
      fileSize: 5_000_000,
      fingerprint: 'manual-ja-big',
      date: Date.now(),
      entryCount: 15_000,
    });
    await db.jmdictEntries.put({
      id: 'manual-ja-1',
      languageCode: 'ja',
      primaryWord: '犬',
      primaryReading: 'いぬ',
      priorityScore: 1,
      importIds: ['imp-manual-ja-big'],
      kinds: ['dictionary'],
      kanji: [{ text: '犬' }],
      kana: [{ text: 'いぬ' }],
      forms: ['犬', 'いぬ'],
      senses: [{ partsOfSpeech: ['n'], glosses: ['dog'] }],
      priorityTags: [],
      frequencyBand: 'common',
      frequencyRank: 150,
    });
    await db.imports.put({
      importId: 'imp-manual-ja-freq',
      languageCode: 'ja',
      kind: 'frequency',
      fileName: 'my-freq.csv',
      fileSize: 1000,
      fingerprint: 'manual-ja-freq',
      date: Date.now(),
      entryCount: 100,
    });

    const manualJaStatus = await computeHostedLanguageStatus(jaLang);
    assert.equal(manualJaStatus.hasQualifiedDictionary, true);
    assert.equal(manualJaStatus.hasManualQualifiedDictionary, true);
    assert.equal(manualJaStatus.isInstalled, false);
    assert.equal(manualJaStatus.hostedImports.length, 0);

    const removedManualCount = await removeManualDictionaryImports('ja');
    assert.equal(removedManualCount, 1);
    assert.equal(await db.jmdictEntries.where('languageCode').equals('ja').count(), 0);
    const remainingJaImports = await db.imports.where('languageCode').equals('ja').toArray();
    assert.equal(remainingJaImports.length, 1);
    assert.equal(remainingJaImports[0].kind, 'frequency');

    await removeHostedLanguagePack('ja', { includeManual: true });
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 15. Catalog Address Single Constant, Migration, Custom Flag, Cache Clearing, Reset Default & Backup/Restore
  {
    await db.settings.clear();

    // 15a. Default URL is NOT stored in db.settings, even when saving unrelated developer settings
    await saveDeveloperSettings({ showDeveloperTools: true });
    let rawDevRow = await db.settings.get(DEVELOPER_SETTINGS_KEY);
    assert.equal(rawDevRow?.value?.hostedManifestUrl, undefined);
    assert.equal(rawDevRow?.value?.hostedManifestUrlIsCustom, false);
    assert.equal((await getDeveloperSettings()).hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);

    // 15b. Stored address marked hostedManifestUrlIsCustom: false is ignored and deleted
    await db.settings.put({
      key: DEVELOPER_SETTINGS_KEY,
      value: {
        showDeveloperTools: true,
        includeDemoData: false,
        hostedManifestUrlIsCustom: false,
        hostedManifestUrl: 'https://stale-ignored.example.com/manifest.json',
      },
    });
    const ignoredNonCustom = await getDeveloperSettings();
    assert.equal(ignoredNonCustom.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);
    assert.equal(ignoredNonCustom.hostedManifestUrlIsCustom, false);
    rawDevRow = await db.settings.get(DEVELOPER_SETTINGS_KEY);
    assert.equal(rawDevRow?.value?.hostedManifestUrl, undefined);

    // 15c. Migration removes former default URLs across versions/branches & /packs/manifest.json
    const formerDefaultUrls = [
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v2.1/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v2.1/packs/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@main/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@main/packs/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v3.1/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v3.2/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v4.0/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v4.1/manifest.json',
      'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v5.0/manifest.json',
    ];

    for (const staleUrl of formerDefaultUrls) {
      await db.settings.put({
        key: DEVELOPER_SETTINGS_KEY,
        value: {
          showDeveloperTools: false,
          includeDemoData: false,
          hostedManifestUrl: staleUrl,
        },
      });
      await db.settings.put({
        key: HOSTED_MANIFEST_CACHE_KEY,
        value: { cachedAt: Date.now(), manifestUrl: staleUrl, manifest: parsed },
      });
      await db.settings.put({
        key: LEGACY_HOSTED_MANIFEST_CACHE_KEY,
        value: { cachedAt: Date.now(), manifestUrl: staleUrl, manifest: parsed },
      });

      const migrated = await migrateHostedManifestUrlSettings();
      assert.equal(migrated.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL, staleUrl);
      assert.equal(migrated.hostedManifestUrlIsCustom, false, staleUrl);

      const storedAfter = await db.settings.get(DEVELOPER_SETTINGS_KEY);
      assert.equal(storedAfter?.value?.hostedManifestUrl, undefined, `Must strip stored default: ${staleUrl}`);
      assert.equal(storedAfter?.value?.hostedManifestUrlIsCustom, false);

      if (staleUrl !== DEFAULT_HOSTED_MANIFEST_URL) {
        assert.equal(
          await db.settings.get(HOSTED_MANIFEST_CACHE_KEY),
          undefined,
          `Cache must clear when migrating off ${staleUrl}`
        );
        assert.equal(
          await db.settings.get(LEGACY_HOSTED_MANIFEST_CACHE_KEY),
          undefined,
          `Legacy cache must clear when migrating off ${staleUrl}`
        );
      }
    }

    // Legacy packManifestUrl key migration for former default and custom host
    await db.settings.delete(DEVELOPER_SETTINGS_KEY);
    await db.settings.put({
      key: PACK_MANIFEST_URL_KEY,
      value: 'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v2.1/packs/manifest.json',
    });
    const migratedFromLegacyPackKey = await migrateHostedManifestUrlSettings();
    assert.equal(migratedFromLegacyPackKey.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);
    assert.equal(migratedFromLegacyPackKey.hostedManifestUrlIsCustom, false);
    assert.equal(await db.settings.get(PACK_MANIFEST_URL_KEY), undefined);

    // 15d. Custom host URL stays custom and clears manifest cache on change / Reset Default
    const customHostUrl = 'https://mirror.custom-host.org/linguaforge/manifest.json';
    await db.settings.put({
      key: DEVELOPER_SETTINGS_KEY,
      value: {
        showDeveloperTools: true,
        includeDemoData: false,
        hostedManifestUrl: customHostUrl,
      },
    });
    const migratedCustom = await migrateHostedManifestUrlSettings();
    assert.equal(migratedCustom.hostedManifestUrl, customHostUrl);
    assert.equal(migratedCustom.hostedManifestUrlIsCustom, true);

    await db.settings.put({
      key: HOSTED_MANIFEST_CACHE_KEY,
      value: {
        cachedAt: Date.now(),
        manifestUrl: 'https://other-old-host.example.com/manifest.json',
        manifest: parsed,
      },
    });
    // Reading cache for customHostUrl must reject & purge mismatched cached manifest
    assert.equal(await getCachedHostedManifest(customHostUrl), null);
    assert.equal(await db.settings.get(HOSTED_MANIFEST_CACHE_KEY), undefined);

    // Populate matching cache, then change effective URL -> cache must clear
    await db.settings.put({
      key: HOSTED_MANIFEST_CACHE_KEY,
      value: { cachedAt: Date.now(), manifestUrl: customHostUrl, manifest: parsed },
    });
    const customHostUrl2 = 'https://second.custom-host.org/manifest.json';
    await saveDeveloperSettings({ hostedManifestUrl: customHostUrl2 });
    assert.equal(await db.settings.get(HOSTED_MANIFEST_CACHE_KEY), undefined);
    assert.equal(await getHostedManifestUrl(), customHostUrl2);

    // Reset Default clears custom address + flag + cache
    await db.settings.put({
      key: HOSTED_MANIFEST_CACHE_KEY,
      value: { cachedAt: Date.now(), manifestUrl: customHostUrl2, manifest: parsed },
    });
    await db.settings.put({
      key: LEGACY_HOSTED_MANIFEST_CACHE_KEY,
      value: { cachedAt: Date.now(), manifestUrl: customHostUrl2, manifest: parsed },
    });
    const afterReset = await resetHostedManifestUrl();
    assert.equal(afterReset.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);
    assert.equal(afterReset.hostedManifestUrlIsCustom, false);
    assert.equal((await db.settings.get(DEVELOPER_SETTINGS_KEY))?.value?.hostedManifestUrl, undefined);
    assert.equal(await db.settings.get(HOSTED_MANIFEST_CACHE_KEY), undefined);
    assert.equal(await db.settings.get(LEGACY_HOSTED_MANIFEST_CACHE_KEY), undefined);

    // 15e. Backup does not carry default URL; restoring old backup with stale default keeps current default
    const defaultBackupJson = await exportFullBackup();
    const defaultBackupObj = JSON.parse(defaultBackupJson);
    assert.equal(defaultBackupObj.languagePackMetadata.manifestUrl, undefined);
    const devSettingInBackup = defaultBackupObj.settings.find(
      (s: any) => s.key === DEVELOPER_SETTINGS_KEY
    );
    assert.equal(devSettingInBackup?.value?.hostedManifestUrl, undefined);
    assert.equal(devSettingInBackup?.value?.hostedManifestUrlIsCustom, false);

    // Simulate restoring an older backup that had @v3.2 and packManifestUrl=@v2.1
    const staleOldBackup = {
      ...defaultBackupObj,
      settings: [
        ...defaultBackupObj.settings.filter((s: any) => s.key !== DEVELOPER_SETTINGS_KEY),
        {
          key: DEVELOPER_SETTINGS_KEY,
          value: {
            showDeveloperTools: true,
            includeDemoData: false,
            hostedManifestUrl: 'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v3.2/manifest.json',
          },
        },
        {
          key: PACK_MANIFEST_URL_KEY,
          value: 'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v2.1/packs/manifest.json',
        },
      ],
      languagePackMetadata: {
        ...defaultBackupObj.languagePackMetadata,
        manifestUrl: 'https://cdn.jsdelivr.net/gh/Diver-ag/linguaforge-packs@v4.0/manifest.json',
      },
    };
    const staleRestoreRes = await restoreFromBackup(JSON.stringify(staleOldBackup));
    assert.equal(staleRestoreRes.success, true);
    const devAfterStaleRestore = await getDeveloperSettings();
    assert.equal(devAfterStaleRestore.hostedManifestUrl, DEFAULT_HOSTED_MANIFEST_URL);
    assert.equal(devAfterStaleRestore.hostedManifestUrlIsCustom, false);
    assert.equal(
      (await db.settings.get(DEVELOPER_SETTINGS_KEY))?.value?.hostedManifestUrl,
      undefined
    );

    // Backup with a real custom host preserves custom URL cleanly
    await saveDeveloperSettings({ hostedManifestUrl: customHostUrl });
    const customBackupJson = await exportFullBackup();
    const customBackupObj = JSON.parse(customBackupJson);
    assert.equal(customBackupObj.languagePackMetadata.manifestUrl, customHostUrl);
    await resetHostedManifestUrl();
    const customRestoreRes = await restoreFromBackup(customBackupJson);
    assert.equal(customRestoreRes.success, true);
    const devAfterCustomRestore = await getDeveloperSettings();
    assert.equal(devAfterCustomRestore.hostedManifestUrl, customHostUrl);
    assert.equal(devAfterCustomRestore.hostedManifestUrlIsCustom, true);
  }

  console.log('ALL HOSTED CATALOG TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
