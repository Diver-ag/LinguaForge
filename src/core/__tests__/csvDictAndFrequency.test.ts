import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import JSZip from 'jszip';
import {
  db,
  deleteImportInBatches,
  getFrequencyCount,
  lookupFrequencyRank,
} from '../../db/db';
import { importCustomLanguageJsonOrCsv } from '../packManager';
import { getLanguagePack } from '../../packs/registry';
import { normalizeExactSpelling, normalizeLookupKey } from '../textNormalize';

async function runTests() {
  console.log('--- Running Phase CSV Dictionary, Normalized Keys & Standalone Frequency Tests ---');

  await db.delete();
  await db.open();

  // 1. Normalization unit checks (NFC, apostrophes, Turkish I/i/İ/ı)
  assert.equal(normalizeExactSpelling('  l\u2019eau  '), 'l\u2019eau');
  assert.equal(normalizeLookupKey('Maison', 'fr'), 'maison');
  assert.equal(normalizeLookupKey('l\u2019eau', 'fr'), "l'eau");
  assert.equal(normalizeLookupKey('L\u2018arbre', 'fr'), "l'arbre");
  assert.equal(normalizeLookupKey('l\u02BC', 'fr'), "l'");
  assert.equal(normalizeLookupKey('İstanbul', 'tr'), 'istanbul');
  assert.equal(normalizeLookupKey('Işık', 'tr'), 'ışık');
  assert.equal(normalizeLookupKey('EVLERDE', 'tr'), 'evlerde');
  console.log('PASS: Normalized key rules (NFC, curly apostrophes, Turkish İ/i and I/ı)');

  // 2. Content-based format detection & null JSON guard (never dereferences null.words)
  await assert.rejects(
    async () => {
      await importCustomLanguageJsonOrCsv('fr', 'null', 'dictionary', 'broken-null.json');
    },
    (err: any) => {
      const msg = String(err?.message || err);
      return msg.includes('broken-null.json') && /JSON/i.test(msg);
    }
  );
  await assert.rejects(
    async () => {
      await importCustomLanguageJsonOrCsv('de', '<html>404</html>', 'dictionary', 'missing.csv');
    },
    (err: any) => {
      const msg = String(err?.message || err);
      return msg.includes('File not found on server') || /HTML/i.test(msg);
    }
  );
  console.log('PASS: Format detection rejects null JSON and HTML safely with filename + detected format');

  // 3. Standalone frequency imported BEFORE dictionary (order independent, no dictionary yet)
  const frPack = getLanguagePack('fr');
  const preFreqCsv = [
    'word,rank',
    'maison,120',
    'l\u2019arbre,450',
    'parler,90',
  ].join('\n');

  const preFreqRes = await importCustomLanguageJsonOrCsv(
    'fr',
    preFreqCsv,
    'frequency',
    'fr-freq-top.csv'
  );
  assert.equal(preFreqRes.importedCount, 3);
  assert.equal(preFreqRes.hasDictionary, false);
  assert.equal(preFreqRes.matchedCount, undefined);
  assert.equal(await getFrequencyCount('fr'), 3);
  assert.equal(await getFrequencyCount('ja'), 0, 'French frequency must NOT touch Japanese');

  // Verify stored in its own frequencyEntries table keyed by normalized form
  const freqDirect = await lookupFrequencyRank('fr', ["L'arbre", 'l\u2019arbre']);
  assert.ok(freqDirect);
  assert.equal(freqDirect.rank, 450);

  // Before dictionary import, tappable elision "l'" resolves to full article fallback ("le"/"la")
  const preElision = await frPack.lookup("l'");
  assert.ok(preElision && (preElision.word === 'le' || preElision.word === 'la'));
  console.log('PASS: Standalone frequency table stores ranks before any dictionary exists');

  // 4. General CSV dictionary import for French (multiline quoted cells, empty reading/level, "; " meanings, ", " pos)
  const frDictCsv =
    '\uFEFFWORD,Reading,Meaning,POS,Level\n' +
    'maison,,"house; home; dwelling, residence","noun, feminine",A1\n' +
    '"l\u2019arbre",,"tree;\nwoody plant",noun,\n' +
    'l\u2019,,"the (before vowel); her, him",article,A1\n';

  const frDictRes = await importCustomLanguageJsonOrCsv(
    'fr',
    frDictCsv,
    'dictionary',
    'french-custom.csv'
  );
  assert.equal(frDictRes.importedCount, 3);

  // Confirm DB isolation: zero French entries under Japanese ('ja')
  const jaCountAfterFr = await db.jmdictEntries.where('languageCode').equals('ja').count();
  assert.equal(jaCountAfterFr, 0, 'French CSV dictionary must NEVER mix into Japanese');

  // Lookup "Maison" (uppercase) resolves "maison" AND attaches standalone rank 120!
  const maisonHit = await frPack.lookup('Maison');
  assert.ok(maisonHit);
  assert.equal(maisonHit.word, 'maison');
  assert.deepEqual(maisonHit.meanings, ['house', 'home', 'dwelling, residence']);
  assert.deepEqual(maisonHit.partsOfSpeech, ['noun', 'feminine']);
  assert.equal(maisonHit.level, 'A1');
  assert.equal(maisonHit.frequencyRank, 120);
  assert.equal(maisonHit.frequencyBand, 'Top 500');

  // Lookup "l'arbre" (ASCII apostrophe) resolves curly-apostrophe "l’arbre" and attaches rank 450!
  const arbreHit = await frPack.lookup("l'arbre");
  assert.ok(arbreHit);
  assert.equal(arbreHit.word, 'l\u2019arbre');
  assert.deepEqual(arbreHit.meanings, ['tree', 'woody plant']);
  assert.deepEqual(arbreHit.partsOfSpeech, ['noun']);
  assert.equal(arbreHit.frequencyRank, 450);

  // Explicit user-imported "l'" (ASCII) resolves curly "l’" in DB while unimported Italian "l'" resolves Italian article elision fallback
  const frElisionHit = await frPack.lookup("l'");
  assert.ok(frElisionHit, 'User-imported French elision headword should resolve');
  assert.equal(frElisionHit.word, 'l\u2019');
  const itElisionFallback = await getLanguagePack('it').lookup("l'");
  assert.ok(
    itElisionFallback &&
      (itElisionFallback.word === 'lo' ||
        itElisionFallback.word === 'la' ||
        itElisionFallback.word === 'il'),
    'Italian unimported elision should resolve to article lo/la/il'
  );
  console.log('PASS: General CSV dictionary import, normalized casing/apostrophe lookup, and standalone frequency merge');

  // 5. Importing frequency AFTER a Turkish TSV (gzipped & zipped) + Turkish I/i/İ/ı matching
  const trDictTsv = [
    'word\treading\tmeaning\tpos\tlevel',
    'istanbul\t\tIstanbul (city in Turkey)\tproper noun\tA1',
    'ışık\t\tlight; illumination\tnoun\tA2',
  ].join('\n');
  const gzBytes = gzipSync(Buffer.from(trDictTsv, 'utf8'));
  const trDictRes = await importCustomLanguageJsonOrCsv(
    'tr',
    new Uint8Array(gzBytes),
    'dictionary',
    'turkish-dict.tsv.gz'
  );
  assert.equal(trDictRes.importedCount, 2);

  const zip = new JSZip();
  zip.file('tr-freq.csv', 'word,rank\nİstanbul,35\nIşık,880\nbilinmeyen,2400\n');
  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  const trFreqRes = await importCustomLanguageJsonOrCsv(
    'tr',
    zipBytes,
    'frequency',
    'turkish-freq.zip'
  );
  assert.equal(trFreqRes.importedCount, 3);
  assert.equal(trFreqRes.hasDictionary, true);
  assert.equal(trFreqRes.matchedCount, 2);

  const trPack = getLanguagePack('tr');
  const istanbulHit = await trPack.lookup('İstanbul');
  assert.ok(istanbulHit);
  assert.equal(istanbulHit.word, 'istanbul');
  assert.deepEqual(istanbulHit.partsOfSpeech, ['proper noun']);
  assert.equal(istanbulHit.frequencyRank, 35);

  const isikHit = await trPack.lookup('Işık');
  assert.ok(isikHit);
  assert.equal(isikHit.word, 'ışık');
  assert.equal(isikHit.frequencyRank, 880);
  console.log('PASS: Turkish İ/i/I/ı normalization, .tsv.gz dictionary, .zip frequency, and post-dict match counts');

  // 6. Deleting a frequency import removes only that frequency import and leaves dictionary intact
  const frImports = await db.imports.where('languageCode').equals('fr').toArray();
  assert.equal(frImports.length, 2);
  const frFreqImp = frImports.find((imp) => imp.kind === 'frequency')!;
  await deleteImportInBatches(frFreqImp.importId);

  assert.equal(await getFrequencyCount('fr'), 0);
  const maisonAfterFreqDelete = await frPack.lookup('Maison');
  assert.ok(maisonAfterFreqDelete);
  assert.equal(maisonAfterFreqDelete.word, 'maison');
  assert.equal(maisonAfterFreqDelete.frequencyRank, undefined);
  assert.equal(maisonAfterFreqDelete.frequencyBand, undefined);

  // Japanese standalone frequency lookup verification
  const jaFreqRes = await importCustomLanguageJsonOrCsv(
    'ja',
    'word,rank\n勉強,45\n',
    'frequency',
    'ja-freq.csv'
  );
  assert.equal(jaFreqRes.importedCount, 1);
  const jaHit = await getLanguagePack('ja').lookup('勉強');
  assert.ok(jaHit);
  assert.equal(jaHit.frequencyRank, 45);
  assert.equal(jaHit.frequencyBand, 'Top 500');

  console.log('PASS: Frequency deletion preserves dictionary entries & Japanese frequency lookup works');
  console.log('ALL CSV DICTIONARY & STANDALONE FREQUENCY TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
