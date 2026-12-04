import Dexie from 'dexie';
import { deriveFrequencyInfo, deriveBandFromRank } from './jmdictFrequency';
import { computeFingerprint } from '../fingerprint';
import {
  parseKanjiListTable,
  resolveRowJlptLevel,
  isEasierLevel,
  SINGLE_KANJI_REGEX,
} from './kanjiListParser';
import {
  detectAndDecodePackContent,
  PackLoadError,
  type DetectedContentFormat,
} from '../../core/packFormatDetector';
import {
  detectTabularDelimiter,
  extractDictRowsFromTable,
  extractExampleRowsFromTable,
  extractFrequencyRowsFromTable,
  parseDelimitedPackTable,
  parseRfcDelimitedText,
} from '../../core/packCsvParser';
import {
  collectNormalizedForms,
  normalizeExactSpelling,
  normalizeLookupKey,
} from '../../core/textNormalize';
import { mapFrequencyRankToLevel } from '../../core/languagePack';
import {
  extractJmdictExamplesFromSenses,
  isJmdictSimplifiedPayload,
} from '../../core/packImportEngine';
import type {
  JmdictEntryItem,
  DictionaryMetaItem,
  ImportRecord,
  ImportKind,
  KanjiEntryItem,
  FrequencyEntryItem,
  PackFormItem,
} from '../../db/db';

// Worker DB connection matching LinguaForgeDatabase v16
class WorkerLinguaForgeDB extends Dexie {
  jmdictEntries!: Dexie.Table<JmdictEntryItem, string>;
  dictionaryMeta!: Dexie.Table<DictionaryMetaItem, string>;
  importedData!: Dexie.Table<any, number>;
  imports!: Dexie.Table<ImportRecord, string>;
  kanjiEntries!: Dexie.Table<KanjiEntryItem, string>;
  installedPacks!: Dexie.Table<any, string>;
  packForms!: Dexie.Table<PackFormItem, [string, string]>;
  customPackAssets!: Dexie.Table<any, string>;
  frequencyEntries!: Dexie.Table<FrequencyEntryItem, string>;

  constructor() {
    super('LinguaForgeDB');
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

let isCancelled = false;
let hasNonEnglishFound = false;

// CSV/TSV/semicolon parser for vocabulary JLPT/frequency overlays (kanji-levels uses parseKanjiListTable)
function parseCsvRows(text: string): { headers: string[]; rows: string[][] } {
  const delimiter = detectTabularDelimiter(text);
  const parsedLines = parseRfcDelimitedText(text, delimiter)
    .map((row) => row.map((cell) => cell.trim().normalize('NFC')))
    .filter((row) => row.some(Boolean));

  if (parsedLines.length === 0) return { headers: [], rows: [] };

  const first = parsedLines[0].map((s) => s.toLowerCase().trim().replace(/^\uFEFF/, ''));
  const headerKeywords = [
    'expression',
    'word',
    'form',
    'kanji',
    'character',
    'char',
    'reading',
    'readings',
    'kana',
    'level',
    'jlpt',
    'grade',
    'rank',
    'frequency',
    'onyomi',
    'kunyomi',
    'meaning',
    'meanings',
    'definition',
    'stroke',
    'strokes',
  ];
  const hasHeader = first.some((s) => headerKeywords.some((keyword) => s.includes(keyword)));

  if (hasHeader) {
    return { headers: first, rows: parsedLines.slice(1) };
  }
  return { headers: [], rows: parsedLines };
}

// Convert raw buffer or string using content-based magic bytes & format detection
async function extractJsonText(
  data: ArrayBuffer | string,
  fileName = '',
  httpStatus?: number
): Promise<{
  text: string;
  sizeBytes: number;
  format: DetectedContentFormat;
  detectedLabel: string;
}> {
  const rawBytes =
    typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  const sizeBytes = rawBytes.byteLength;

  self.postMessage({ type: 'status', message: 'Detecting file format & decompressing...' });

  const detected = await detectAndDecodePackContent(rawBytes, {
    packTitle: fileName || 'Manual Import',
    filePath: fileName || 'manual-import',
    httpStatus,
  });

  return {
    text: detected.text,
    sizeBytes: detected.sizeBytes || sizeBytes,
    format: detected.format,
    detectedLabel: detected.detectedLabel,
  };
}

// Transform raw JMdict or names word into indexed entry
function transformWord(
  w: any,
  index: number,
  kind: ImportKind,
  languageCode: string,
  importId: string
): JmdictEntryItem {
  const kanjiList: { text: string; common?: boolean; tags?: string[] }[] = (w.kanji || []).map((k: any) => ({
    text: normalizeExactSpelling(String(k.text || '')),
    common: !!k.common,
    tags: Array.isArray(k.tags) ? k.tags : [],
  })).filter((k: { text: string }) => Boolean(k.text));

  const kanaList: { text: string; common?: boolean; tags?: string[] }[] = (w.kana || []).map((k: any) => ({
    text: normalizeExactSpelling(String(k.text || '')),
    common: !!k.common,
    tags: Array.isArray(k.tags) ? k.tags : [],
  })).filter((k: { text: string }) => Boolean(k.text));

  // Collect all exact spellings + normalized lookup keys for indexing
  const formTerms: string[] = [];
  for (const k of kanjiList) if (k.text) formTerms.push(k.text);
  for (const r of kanaList) if (r.text) formTerms.push(r.text);
  const forms = collectNormalizedForms(formTerms, languageCode);

  // Collect all priority tags
  const tagsSet = new Set<string>();
  for (const k of kanjiList) for (const t of k.tags || []) tagsSet.add(t);
  for (const r of kanaList) for (const t of r.tags || []) tagsSet.add(t);
  const priorityTags = Array.from(tagsSet);

  const freq = deriveFrequencyInfo(priorityTags);

  // Parse senses, filtering strictly to English glosses only (Requirement 6)
  const senses: { partsOfSpeech: string[]; glosses: string[] }[] = (w.sense || []).map((s: any) => {
    const glosses: string[] = [];
    if (Array.isArray(s.gloss)) {
      for (const g of s.gloss) {
        if (typeof g === 'string') {
          glosses.push(g);
        } else if (g && typeof g === 'object') {
          const lang = g.lang || g['xml:lang'];
          if (lang && lang !== 'eng' && lang !== 'en') {
            hasNonEnglishFound = true;
          } else {
            const txt = g.text || g.$;
            if (txt) glosses.push(txt);
          }
        }
      }
    }

    const partsOfSpeech: string[] = Array.isArray(s.partOfSpeech)
      ? s.partOfSpeech
      : typeof s.partOfSpeech === 'string'
      ? [s.partOfSpeech]
      : [];

    return { partsOfSpeech, glosses };
  }).filter((s: { partsOfSpeech: string[]; glosses: string[] }) => s.glosses.length > 0 || s.partsOfSpeech.length > 0);

  const primaryWord = kanjiList[0]?.text || kanaList[0]?.text || `word-${index}`;
  const primaryReading = kanaList[0]?.text || '';

  const examples = extractJmdictExamplesFromSenses(w.sense || []);

  // Keep Japanese JMdict IDs intact for backward compat; namespace non-Japanese IDs by language
  const entryId =
    languageCode === 'ja'
      ? String(w.id || `${kind}-${primaryWord}-${index}`)
      : w.id
      ? `${languageCode}-${w.id}`
      : `${languageCode}-${importId}-${index}-${normalizeLookupKey(primaryWord, languageCode) || index}`;

  return {
    id: entryId,
    languageCode,
    forms,
    kanji: kanjiList,
    kana: kanaList,
    senses,
    primaryWord,
    primaryReading,
    priorityScore: freq.priorityScore,
    priorityTags,
    frequencyBand: priorityTags.length > 0 ? freq.frequencyBand : undefined,
    frequencyRank: freq.frequencyRank,
    importIds: [],
    kinds: [kind],
    ...(examples.length > 0 ? { examples } : {}),
  };
}

// Transform general dictionary object or CSV row into a language-scoped JmdictEntryItem
function transformGeneralWord(
  raw: any,
  index: number,
  kind: ImportKind,
  languageCode: string,
  importId: string
): JmdictEntryItem | null {
  if (!raw || typeof raw !== 'object') return null;

  const wordRaw = raw.w ?? raw.word ?? raw.term ?? raw.headword ?? raw.expression ?? raw.sentence ?? '';
  const word = normalizeExactSpelling(String(wordRaw));
  if (!word) return null;

  const traditional = typeof raw.t === 'string' ? normalizeExactSpelling(raw.t) : '';
  const readingsRaw = raw.r ?? raw.readings ?? raw.reading ?? raw.pinyin ?? raw.kana ?? [];
  const readings = Array.isArray(readingsRaw)
    ? readingsRaw.map((v: any) => normalizeExactSpelling(String(v))).filter(Boolean)
    : String(readingsRaw || '')
        .split(/[;|]+/)
        .map((v) => normalizeExactSpelling(v))
        .filter(Boolean);

  const meaningsRaw =
    raw.m ?? raw.meanings ?? raw.meaning ?? raw.glosses ?? raw.definition ?? raw.translation ?? [];
  const meanings = Array.isArray(meaningsRaw)
    ? meaningsRaw.map((v: any) => String(v).trim()).filter(Boolean)
    : String(meaningsRaw || '')
        .split(/[;|]+/)
        .map((v) => v.trim())
        .filter(Boolean);

  if (meanings.length === 0) return null;

  const posRaw = raw.p ?? raw.partsOfSpeech ?? raw.pos;
  const partsOfSpeech = Array.isArray(posRaw)
    ? posRaw.map((v: any) => String(v).trim()).filter(Boolean)
    : typeof posRaw === 'string' && posRaw.trim()
    ? posRaw
        .split(/[,;|]+/)
        .map((v) => v.trim())
        .filter(Boolean)
    : [];

  const rankRaw = Number(raw.f ?? raw.frequencyRank ?? raw.rank ?? raw.freq);
  const frequencyRank = Number.isFinite(rankRaw) && rankRaw > 0 ? Math.round(rankRaw) : undefined;
  const levelRaw = raw.level ?? raw.jlptLevel ?? raw.cefr ?? raw.hsk ?? raw.topik ?? raw.jlpt;
  const level =
    typeof levelRaw === 'string' && levelRaw.trim()
      ? levelRaw.trim()
      : languageCode === 'ja'
      ? mapFrequencyRankToLevel(languageCode, frequencyRank)
      : undefined;

  const aliases = Array.isArray(raw.aliases)
    ? raw.aliases.map((v: any) => normalizeExactSpelling(String(v))).filter(Boolean)
    : [];
  if (traditional && traditional !== word) {
    aliases.push(traditional);
  }

  const forms = collectNormalizedForms([word, ...readings, ...aliases], languageCode);
  const normKey = normalizeLookupKey(word, languageCode) || String(index);
  const entryId = raw.id
    ? `${languageCode}-${String(raw.id)}`
    : `${languageCode}-${importId}-${index}-${normKey}`;

  const kanjiList =
    traditional && traditional !== word
      ? [{ text: word, common: true }, { text: traditional, common: true }]
      : [{ text: word, common: true }];

  return {
    id: entryId,
    languageCode,
    forms,
    kanji: kanjiList,
    kana: readings.map((r) => ({ text: r })),
    senses: [{ partsOfSpeech, glosses: meanings }],
    primaryWord: word,
    primaryReading: readings[0] || '',
    priorityScore: frequencyRank ? Math.max(10, 10000 - Math.min(9990, frequencyRank)) : 100,
    priorityTags: [],
    frequencyRank,
    frequencyBand: frequencyRank ? deriveBandFromRank(frequencyRank) : undefined,
    jlptLevel: level,
    importIds: [importId],
    kinds: [kind],
  };
}

self.addEventListener('message', async (e: MessageEvent) => {
  const data = e.data || {};

  if (data.type === 'cancel') {
    isCancelled = true;
    return;
  }

  if (data.type === 'start') {
    isCancelled = false;
    hasNonEnglishFound = false;
    const {
      source,
      fileData,
      url,
      fileName,
      languageCode = 'ja',
      explicitKind,
      forceReplace = false,
      existingImportId,
      columnMapping,
      files,
    } = data;

    try {
      let rawData: ArrayBuffer | string;
      let effectiveFileName = fileName || '';
      let fetchedHttpStatus: number | undefined;

      if (source === 'url') {
        if (!url) throw new Error('No URL specified for download');
        self.postMessage({ type: 'status', message: `Connecting to ${url}...` });

        const response = await fetch(url);
        fetchedHttpStatus = response.status;
        if (!response.ok) {
          throw new PackLoadError({
            packTitle: effectiveFileName || url,
            filePath: url,
            httpStatus: response.status,
            reason: `HTTP ${response.status} ${response.statusText || 'Error'}`,
          });
        }
        effectiveFileName = fileName || url.split('?')[0].split('/').pop() || 'dictionary.json';
        rawData = await response.arrayBuffer();
      } else if (source === 'files' && Array.isArray(files) && files.length > 0) {
        rawData = files.map((f: any) => `${f.fileName || f.name || ''}\n${typeof f.data === 'string' ? f.data : f.text || ''}`).join('\n---\n');
        effectiveFileName = fileName || files[0].fileName || files[0].name || 'kanji-files';
      } else {
        rawData = fileData ?? '';
      }

      // Compute content fingerprint (SHA-256 of first 1MB + last 1MB + size)
      self.postMessage({ type: 'status', message: 'Computing content fingerprint...' });
      const rawBytes = typeof rawData === 'string' ? new TextEncoder().encode(rawData) : rawData;
      const fingerprint = await computeFingerprint(rawBytes);

      self.postMessage({ type: 'status', message: 'Decompressing & reading data...' });
      const { text, sizeBytes, format, detectedLabel } =
        source === 'files' && Array.isArray(files)
          ? {
              text: '',
              sizeBytes: files.reduce((acc: number, f: any) => acc + (f.size || (f.text || '').length), 0),
              format: 'csv' as const,
              detectedLabel: 'CSV',
            }
          : await extractJsonText(rawData, url || effectiveFileName, fetchedHttpStatus);

      // Parse JSON, JSONL, or CSV/TSV based strictly on detected content format
      let parsed: any = null;
      let isCsv = format === 'csv' || format === 'tsv';

      if (source !== 'files') {
        if (format === 'json') {
          try {
            parsed = JSON.parse(text);
          } catch (jsonErr: any) {
            throw new PackLoadError({
              packTitle: effectiveFileName,
              filePath: url || effectiveFileName,
              httpStatus: fetchedHttpStatus,
              detectedFormat: detectedLabel,
              reason: jsonErr?.message || 'Invalid JSON syntax',
            });
          }
        } else if (format === 'jsonl') {
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          parsed = lines.map((line, idx) => {
            try {
              return JSON.parse(line);
            } catch (lineErr: any) {
              throw new PackLoadError({
                packTitle: effectiveFileName,
                filePath: url || effectiveFileName,
                httpStatus: fetchedHttpStatus,
                detectedFormat: detectedLabel,
                reason: `Invalid JSONL on line ${idx + 1}: ${lineErr?.message || 'parse error'}`,
              });
            }
          });
        } else if (format === 'csv' || format === 'tsv') {
          isCsv = true;
        } else {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason: `Unsupported or empty content format (${detectedLabel})`,
          });
        }
      }

      // Classify jmdict-simplified by content first, regardless of filename ("examples" etc.)
      const hasJmdictContent = !isCsv && isJmdictSimplifiedPayload(parsed);

      // Determine kind
      let kind: ImportKind = explicitKind || (parsed && !Array.isArray(parsed) ? parsed.kind : undefined);
      if (hasJmdictContent) {
        // jmdict-simplified payloads are ALWAYS dictionary (unless names/kanji) even if mislabeled as sentences or named *examples*
        kind = kind === 'names' || kind === 'kanji' ? kind : 'dictionary';
      } else if (!kind) {
        const lowerName = effectiveFileName.toLowerCase();
        if (lowerName.includes('name') || lowerName.includes('jmnedict')) {
          kind = 'names';
        } else if (
          lowerName.includes('kanji-level') ||
          lowerName.includes('kanji_level') ||
          lowerName.includes('jlpt-kanji') ||
          lowerName.includes('jlpt_kanji') ||
          lowerName.includes('kanjilevel')
        ) {
          kind = 'kanji-levels';
        } else if (lowerName.includes('kanji') || lowerName.includes('kanjidic')) {
          kind = 'kanji';
        } else if (
          lowerName.includes('sentence') ||
          lowerName.includes('tatoeba') ||
          lowerName.includes('example')
        ) {
          kind = 'sentences';
        } else if (lowerName.includes('jlpt')) {
          kind = 'jlpt';
        } else if (lowerName.includes('freq')) {
          kind = 'frequency';
        } else {
          kind = 'dictionary';
        }
      }

      const workerDb = new WorkerLinguaForgeDB();
      await workerDb.open();

      // Check if this exact file (same languageCode + kind + fingerprint) is already installed
      const existingMatching = await workerDb.imports
        .where('[languageCode+kind]')
        .equals([languageCode, kind])
        .toArray();
      const duplicate = existingMatching.find((m) => m.fingerprint === fingerprint);

      if (duplicate && !forceReplace) {
        self.postMessage({
          type: 'duplicate_fingerprint',
          existingImport: duplicate,
          fingerprint,
          fileName: effectiveFileName,
          kind,
          languageCode,
        });
        return;
      }

      // Generate or reuse importId
      const importId =
        forceReplace && (existingImportId || duplicate?.importId)
          ? existingImportId || duplicate!.importId
          : `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      // If force replacing, remove previous rows/references for this importId
      if (forceReplace && (existingImportId || duplicate?.importId)) {
        const targetId = existingImportId || duplicate!.importId;
        if (kind === 'kanji-levels') {
          const oldKanji = await workerDb.kanjiEntries
            .where('importIds')
            .equals(targetId)
            .toArray();

          for (const k of oldKanji) {
            const rem = (k.importIds || []).filter((id) => id !== targetId);
            if (rem.length === 0) {
              await workerDb.kanjiEntries.delete(k.character);
            } else {
              k.importIds = rem;
              await workerDb.kanjiEntries.put(k);
            }
          }
        } else {
          if (kind === 'frequency') {
            const oldFreqs = await workerDb.frequencyEntries
              .where('importIds')
              .equals(targetId)
              .toArray();
            for (const f of oldFreqs) {
              const rem = (f.importIds || []).filter((id) => id !== targetId);
              const nextRanks = { ...(f.ranksByImport || {}) };
              delete nextRanks[targetId];
              if (rem.length === 0) {
                await workerDb.frequencyEntries.delete(f.id);
              } else {
                const remVals = Object.values(nextRanks).filter((v) => typeof v === 'number' && v > 0);
                f.importIds = rem;
                f.ranksByImport = nextRanks;
                if (remVals.length > 0) f.rank = Math.min(...remVals);
                await workerDb.frequencyEntries.put(f);
              }
            }
          }

          const oldEntries = await workerDb.jmdictEntries
            .where('importIds')
            .equals(targetId)
            .toArray();

          for (const entry of oldEntries) {
            const rem = (entry.importIds || []).filter((id) => id !== targetId);
            if (rem.length === 0) {
              await workerDb.jmdictEntries.delete(entry.id);
            } else {
              entry.importIds = rem;
              await workerDb.jmdictEntries.put(entry);
            }
          }
        }
      }

      // Dedicated pipeline for kanji-levels (independent of vocabulary matching)
      if (kind === 'kanji-levels') {
        const filesToProcess: Array<{ fileName: string; text: string; sizeBytes?: number; mapping?: any }> = [];

        if (Array.isArray(files) && files.length > 0) {
          for (const f of files) {
            const fText = typeof f.data === 'string' ? f.data : f.text || '';
            filesToProcess.push({
              fileName: f.fileName || f.name || 'kanji.csv',
              text: fText,
              sizeBytes: f.size || fText.length,
              mapping: f.columnMapping || columnMapping,
            });
          }
        } else {
          filesToProcess.push({
            fileName: effectiveFileName,
            text,
            sizeBytes,
            mapping: columnMapping,
          });
        }

        self.postMessage({
          type: 'status',
          message: `Parsing kanji data from ${filesToProcess.length} file(s)...`,
        });

        const perLevelCounts: Record<'N5' | 'N4' | 'N3' | 'N2' | 'N1' | 'No level', number> = {
          N5: 0,
          N4: 0,
          N3: 0,
          N2: 0,
          N1: 0,
          'No level': 0,
        };
        let duplicateCount = 0;
        let skippedCount = 0;
        const kanjiMap = new Map<string, KanjiEntryItem>();

        // Load existing entries to detect duplicates across imports and retain the easier level
        const existingEntries = await workerDb.kanjiEntries.toArray();
        const existingDbMap = new Map<string, KanjiEntryItem>();
        for (const entry of existingEntries) {
          existingDbMap.set(entry.character, entry);
        }

        for (const fileObj of filesToProcess) {
          const fName = fileObj.fileName;
          const objTrimmed = fileObj.text.trim();
          const objLooksJson =
            filesToProcess.length === 1 && !isCsv && parsed !== null;

          if (objLooksJson) {
            const arr = Array.isArray(parsed)
              ? parsed
              : Array.isArray(parsed?.entries)
              ? parsed.entries
              : Array.isArray(parsed?.kanji)
              ? parsed.kanji
              : Array.isArray(parsed?.items)
              ? parsed.items
              : Array.isArray(parsed?.words)
              ? parsed.words
              : Array.isArray(parsed?.data)
              ? parsed.data
              : [];
            const fallbackLvl = resolveRowJlptLevel('', fName.toLowerCase().includes('n5') ? 'N5' : fName.toLowerCase().includes('n4') ? 'N4' : fName.toLowerCase().includes('n3') ? 'N3' : fName.toLowerCase().includes('n2') ? 'N2' : fName.toLowerCase().includes('n1') ? 'N1' : 'No level');

            for (const item of arr) {
              if (!item || typeof item !== 'object') {
                skippedCount++;
                continue;
              }
              const rawChar = String(item.character || item.kanji || item.char || item.literal || item.word || '').normalize('NFC').trim();
              if (!rawChar || !SINGLE_KANJI_REGEX.test(rawChar)) {
                skippedCount++;
                continue;
              }
              const lvl = resolveRowJlptLevel(item.jlptLevel ?? item.jlpt ?? item.level, fallbackLvl);
              const onReadings: string[] = Array.isArray(item.onReadings) ? item.onReadings : Array.isArray(item.onyomi) ? item.onyomi : [];
              const kunReadings: string[] = Array.isArray(item.kunReadings) ? item.kunReadings : Array.isArray(item.kunyomi) ? item.kunyomi : [];
              let meanings: string[] = Array.isArray(item.meanings) ? item.meanings : [];
              if (meanings.length === 0 && typeof (item.meaning ?? item.description) === 'string') {
                meanings = String(item.meaning ?? item.description).split(/[,;/|]+/).map((s) => s.trim()).filter(Boolean);
              }
              const parsedStroke = Number(item.strokes ?? item.strokeCount);
              const strokeCount = Number.isFinite(parsedStroke) && parsedStroke > 0 ? Math.round(parsedStroke) : undefined;

              const existing = kanjiMap.get(rawChar) || existingDbMap.get(rawChar);
              if (existing) {
                duplicateCount++;
                if (isEasierLevel(lvl, existing.jlptLevel)) existing.jlptLevel = lvl;
                if (onReadings.length > 0) {
                  existing.readings = { ...existing.readings, on: Array.from(new Set([...(existing.readings?.on || []), ...onReadings])) };
                }
                if (kunReadings.length > 0) {
                  existing.readings = { ...existing.readings, kun: Array.from(new Set([...(existing.readings?.kun || []), ...kunReadings])) };
                }
                if (meanings.length > 0) {
                  existing.meanings = Array.from(new Set([...(existing.meanings || []), ...meanings]));
                }
                if (strokeCount && !existing.strokeCount) existing.strokeCount = strokeCount;
                existing.importIds = Array.from(new Set([...(existing.importIds || []), importId]));
                existing.updatedAt = Date.now();
                kanjiMap.set(rawChar, existing);
              } else {
                kanjiMap.set(rawChar, {
                  character: rawChar,
                  jlptLevel: lvl,
                  readings: onReadings.length > 0 || kunReadings.length > 0 ? { on: onReadings, kun: kunReadings } : undefined,
                  meanings: meanings.length > 0 ? meanings : undefined,
                  strokeCount,
                  importIds: [importId],
                  updatedAt: Date.now(),
                });
              }
            }
            continue;
          }

          void objTrimmed;
          const parsedTable = parseKanjiListTable(fileObj.text, fName);
          const inferredLevel = parsedTable.inferredLevel;
          const rows = parsedTable.rows;

          const mapping = fileObj.mapping || {};
          const detected = parsedTable.detectedMapping;

          const charIdx = mapping.charCol !== undefined ? mapping.charCol : (mapping.kanjiCol !== undefined ? mapping.kanjiCol : detected.charCol);
          const lvlIdx = mapping.levelCol !== undefined ? mapping.levelCol : (mapping.jlptCol !== undefined ? mapping.jlptCol : detected.levelCol);
          const readingIdx = mapping.readingCol !== undefined ? mapping.readingCol : (mapping.kanaCol !== undefined ? mapping.kanaCol : detected.readingCol);
          const onIdx = mapping.onCol !== undefined ? mapping.onCol : detected.onCol;
          const kunIdx = mapping.kunCol !== undefined ? mapping.kunCol : detected.kunCol;
          const meaningIdx = mapping.meaningCol !== undefined ? mapping.meaningCol : (mapping.glossCol !== undefined ? mapping.glossCol : detected.meaningCol);
          const strokeIdx = mapping.strokeCol !== undefined ? mapping.strokeCol : detected.strokeCol;

          for (const row of rows) {
            const rawChar = charIdx >= 0 ? (row[charIdx] || '').normalize('NFC').trim() : '';
            // Validate single kanji ideograph
            if (!rawChar || !SINGLE_KANJI_REGEX.test(rawChar)) {
              skippedCount++;
              continue;
            }

            // Extract level (supports N5, n5, 5, "level 5"; ignores values outside 1-5; falls back to filename when missing)
            const rawLvl = lvlIdx >= 0 ? row[lvlIdx] : '';
            const lvl = resolveRowJlptLevel(rawLvl, inferredLevel);

            // Extract readings
            const onReadings: string[] = [];
            const kunReadings: string[] = [];
            if (onIdx !== -1 && row[onIdx]) {
              onReadings.push(...row[onIdx].split(/[,;/、\s]+/).map((s) => s.trim()).filter(Boolean));
            }
            if (kunIdx !== -1 && row[kunIdx]) {
              kunReadings.push(...row[kunIdx].split(/[,;/、\s]+/).map((s) => s.trim()).filter(Boolean));
            }
            if (readingIdx !== -1 && row[readingIdx] && onReadings.length === 0 && kunReadings.length === 0) {
              const rParts = row[readingIdx].split(/[,;/、\s]+/).map((s) => s.trim()).filter(Boolean);
              for (const r of rParts) {
                if (/[\u30a0-\u30ff]/.test(r)) onReadings.push(r);
                else kunReadings.push(r);
              }
            }

            // Extract meanings
            const meanings: string[] = [];
            if (meaningIdx !== -1 && row[meaningIdx]) {
              meanings.push(...row[meaningIdx].split(/[,;/|]+/).map((s) => s.trim()).filter(Boolean));
            }

            // Extract strokes
            let strokeCount: number | undefined = undefined;
            if (strokeIdx !== -1 && row[strokeIdx]) {
              const parsedStroke = parseInt(row[strokeIdx].replace(/\D/g, ''), 10);
              if (!isNaN(parsedStroke) && parsedStroke > 0) strokeCount = parsedStroke;
            }

            // Duplicate detection across current batch and existing database
            const existingInBatch = kanjiMap.get(rawChar);
            const existingInDb = existingDbMap.get(rawChar);

            if (existingInBatch || existingInDb) {
              duplicateCount++;
              const current = existingInBatch || existingInDb!;
              // Keep easier level (N5 > N4 > N3 > N2 > N1)
              if (isEasierLevel(lvl, current.jlptLevel)) {
                current.jlptLevel = lvl;
              }
              // Merge readings, meanings, strokeCount
              if (onReadings.length > 0) {
                const combined = Array.from(new Set([...(current.readings?.on || []), ...onReadings]));
                current.readings = { ...current.readings, on: combined };
              }
              if (kunReadings.length > 0) {
                const combined = Array.from(new Set([...(current.readings?.kun || []), ...kunReadings]));
                current.readings = { ...current.readings, kun: combined };
              }
              if (meanings.length > 0) {
                current.meanings = Array.from(new Set([...(current.meanings || []), ...meanings]));
              }
              if (strokeCount && !current.strokeCount) {
                current.strokeCount = strokeCount;
              }
              current.importIds = Array.from(new Set([...(current.importIds || []), importId]));
              current.updatedAt = Date.now();
              kanjiMap.set(rawChar, current);
            } else {
              const newEntry: KanjiEntryItem = {
                character: rawChar,
                jlptLevel: lvl,
                readings: onReadings.length > 0 || kunReadings.length > 0 ? { on: onReadings, kun: kunReadings } : undefined,
                meanings: meanings.length > 0 ? meanings : undefined,
                strokeCount,
                importIds: [importId],
                updatedAt: Date.now(),
              };
              kanjiMap.set(rawChar, newEntry);
            }
          }
        }

        // Calculate per-level counts
        const kanjiEntriesList = Array.from(kanjiMap.values());
        for (const k of kanjiEntriesList) {
          const l = (k.jlptLevel && /^N[1-5]$/.test(k.jlptLevel) ? k.jlptLevel : 'No level') as keyof typeof perLevelCounts;
          perLevelCounts[l] = (perLevelCounts[l] || 0) + 1;
        }

        self.postMessage({
          type: 'status',
          message: `Saving ${kanjiEntriesList.length.toLocaleString()} kanji entries...`,
        });

        const BATCH_SIZE = 500;
        let processed = 0;
        const total = kanjiEntriesList.length;

        for (let i = 0; i < total; i += BATCH_SIZE) {
          if (isCancelled) {
            self.postMessage({ type: 'cancelled' });
            return;
          }
          const chunk = kanjiEntriesList.slice(i, i + BATCH_SIZE);
          await workerDb.kanjiEntries.bulkPut(chunk);
          processed += chunk.length;
          const percent = Math.min(100, Math.round((processed / total) * 100));
          self.postMessage({ type: 'progress', processed, total, percent });
        }

        const totalFileBytes = filesToProcess.reduce((acc, f) => acc + (f.sizeBytes || f.text.length), 0);
        const compositeFileName =
          filesToProcess.length > 1
            ? `${filesToProcess.length} kanji files (${filesToProcess[0].fileName}...)`
            : filesToProcess[0].fileName;

        // Save import record
        await workerDb.imports.put({
          importId,
          languageCode,
          kind: 'kanji-levels',
          fileName: compositeFileName,
          fileSize: totalFileBytes,
          fingerprint,
          date: Date.now(),
          entryCount: total,
          version: '1.0',
        });

        self.postMessage({
          type: 'complete',
          importId,
          kind: 'kanji-levels',
          count: total,
          perLevelCounts,
          duplicateCount,
          skippedCount,
          fileName: compositeFileName,
          fileSize: totalFileBytes,
          languageCode,
        });
        return;
      }

      // Check if overlay data (JLPT lists, Frequency lists)
      if (kind === 'frequency') {
        let freqRows: Array<{ word: string; rank: number }> = [];

        if (isCsv) {
          const table = parseDelimitedPackTable(text, effectiveFileName, 'frequency');
          const extracted = extractFrequencyRowsFromTable(table);
          freqRows = extracted.map((r) => ({ word: r.word, rank: r.rank }));
        } else if (parsed) {
          if (Array.isArray(parsed)) {
            parsed.forEach((it: any, idx: number) => {
              if (typeof it === 'string') {
                const w = normalizeExactSpelling(it);
                if (w) freqRows.push({ word: w, rank: idx + 1 });
              } else if (it && typeof it === 'object') {
                const w = normalizeExactSpelling(String(it.word ?? it.expression ?? it.text ?? it.surface ?? it.w ?? ''));
                const r = Number(it.rank ?? it.frequencyRank ?? it.freq ?? it.f ?? idx + 1);
                if (w && Number.isFinite(r) && r > 0) {
                  freqRows.push({ word: w, rank: Math.round(r) });
                }
              }
            });
          } else if (typeof parsed === 'object') {
            const list = parsed.items || parsed.words || parsed.entries;
            if (Array.isArray(list)) {
              list.forEach((it: any, idx: number) => {
                if (typeof it === 'string') {
                  const w = normalizeExactSpelling(it);
                  if (w) freqRows.push({ word: w, rank: idx + 1 });
                } else if (it && typeof it === 'object') {
                  const w = normalizeExactSpelling(String(it.word ?? it.expression ?? it.text ?? it.surface ?? it.w ?? ''));
                  const r = Number(it.rank ?? it.frequencyRank ?? it.freq ?? it.f ?? idx + 1);
                  if (w && Number.isFinite(r) && r > 0) {
                    freqRows.push({ word: w, rank: Math.round(r) });
                  }
                }
              });
            } else {
              for (const [k, v] of Object.entries(parsed)) {
                if (k === 'version' || k === 'kind') continue;
                const w = normalizeExactSpelling(k);
                const r = Number(v);
                if (w && Number.isFinite(r) && r > 0) {
                  freqRows.push({ word: w, rank: Math.round(r) });
                }
              }
            }
          }
        }

        // Deduplicate by normalizedWord keeping lowest (most frequent) rank
        const dedupMap = new Map<string, { word: string; normalizedWord: string; rank: number }>();
        for (const row of freqRows) {
          const exactWord = normalizeExactSpelling(row.word);
          const normKey = normalizeLookupKey(exactWord, languageCode);
          if (!normKey || !Number.isFinite(row.rank) || row.rank <= 0) continue;
          const prev = dedupMap.get(normKey);
          if (!prev || row.rank < prev.rank) {
            dedupMap.set(normKey, { word: exactWord, normalizedWord: normKey, rank: Math.round(row.rank) });
          }
        }

        const uniqueFreqRows = Array.from(dedupMap.values());
        if (uniqueFreqRows.length === 0) {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason: 'No valid frequency rows found (expected word and rank columns).',
          });
        }

        const total = uniqueFreqRows.length;
        self.postMessage({
          type: 'status',
          message: `Saving ${total.toLocaleString()} frequency words for ${languageCode}...`,
        });

        const FREQ_BATCH_SIZE = 2000;
        let processed = 0;
        const now = Date.now();

        for (let i = 0; i < total; i += FREQ_BATCH_SIZE) {
          if (isCancelled) {
            self.postMessage({ type: 'cancelled' });
            return;
          }

          const slice = uniqueFreqRows.slice(i, i + FREQ_BATCH_SIZE);
          const ids = slice.map((item) => `${languageCode}:${item.normalizedWord}`);
          const existingRows = await workerDb.frequencyEntries.bulkGet(ids);
          const toPut: FrequencyEntryItem[] = [];

          for (let j = 0; j < slice.length; j++) {
            const item = slice[j];
            const id = ids[j];
            const existing = existingRows[j];
            const ranksByImport: Record<string, number> = {
              ...(existing?.ranksByImport || {}),
              [importId]: item.rank,
            };
            const bestRank = Math.min(
              ...Object.values(ranksByImport).filter((r): r is number => typeof r === 'number' && r > 0)
            );
            toPut.push({
              id,
              languageCode,
              word: existing?.word || item.word,
              normalizedWord: item.normalizedWord,
              rank: Number.isFinite(bestRank) ? bestRank : item.rank,
              importIds: Array.from(new Set([...(existing?.importIds || []), importId])),
              ranksByImport,
              updatedAt: now,
            });
          }

          await workerDb.frequencyEntries.bulkPut(toPut);
          processed += slice.length;
          const percent = Math.min(100, Math.round((processed / total) * 100));
          self.postMessage({ type: 'progress', processed, total, percent });
          await new Promise((r) => setTimeout(r, 0));
        }

        // Check if a dictionary exists for this active language and count matches
        const langDictEntries = await workerDb.jmdictEntries
          .where('languageCode')
          .equals(languageCode)
          .filter((r) => !r.kinds?.includes('sentences'))
          .toArray();
        const hasDictionary = langDictEntries.length > 0;
        let matchedCount: number | undefined = undefined;

        if (hasDictionary) {
          const dictFormSet = new Set<string>();
          for (const entry of langDictEntries) {
            if (entry.primaryWord) {
              const k = normalizeLookupKey(entry.primaryWord, languageCode);
              if (k) dictFormSet.add(k);
            }
            for (const f of entry.forms || []) {
              const k = normalizeLookupKey(f, languageCode);
              if (k) dictFormSet.add(k);
            }
          }
          let matches = 0;
          for (const item of uniqueFreqRows) {
            if (dictFormSet.has(item.normalizedWord)) {
              matches++;
            }
          }
          matchedCount = matches;
        }

        await workerDb.imports.put({
          importId,
          languageCode,
          kind: 'frequency',
          fileName: effectiveFileName,
          fileSize: sizeBytes,
          fingerprint,
          date: now,
          entryCount: total,
          version: (parsed && !Array.isArray(parsed) && parsed.version) || '1.0',
        });

        self.postMessage({
          type: 'complete',
          importId,
          count: total,
          fileName: effectiveFileName,
          hasDictionary,
          matchedCount,
          version: (parsed && !Array.isArray(parsed) && parsed.version) || '1.0',
          sizeBytes,
          kind: 'frequency',
          languageCode,
        });
        return;
      }

      if (kind === 'jlpt') {
        let items: any[] = [];

        if (isCsv) {
          const { headers, rows } = parseCsvRows(text);
          const expIdx = headers.findIndex((h) => h.includes('exp') || h.includes('word') || h.includes('kanji'));
          const readIdx = headers.findIndex((h) => h.includes('read') || h.includes('kana'));
          const lvlIdx = headers.findIndex((h) => h.includes('level') || h.includes('jlpt'));

          for (const r of rows) {
            let expression = '';
            let reading = '';
            let rawLevel = '';

            if (headers.length > 0) {
              expression = r[expIdx !== -1 ? expIdx : 0] || '';
              reading = readIdx !== -1 ? r[readIdx] : '';
              rawLevel = lvlIdx !== -1 ? r[lvlIdx] : (r[2] || r[1]);
            } else {
              if (r.length >= 3) {
                expression = r[0];
                reading = r[1];
                rawLevel = r[2];
              } else if (r.length === 2) {
                expression = r[0];
                rawLevel = r[1];
              }
            }

            let cleanLevel = rawLevel ? rawLevel.toUpperCase().replace(/\s+/g, '') : '';
            if (/^[1-5]$/.test(cleanLevel)) cleanLevel = `N${cleanLevel}`;
            if (/^JLPTN?[1-5]$/.test(cleanLevel)) cleanLevel = `N${cleanLevel.slice(-1)}`;

            if (expression && /^N[1-5]$/.test(cleanLevel)) {
              items.push({ expression, reading, level: cleanLevel });
            }
          }
        } else if (parsed && typeof parsed === 'object') {
          const rawItems = parsed.items || parsed.words || (Array.isArray(parsed) ? parsed : []);
          items = rawItems
            .map((it: any) => ({
              expression: it.expression || it.word || it.text || it.surface,
              reading: it.reading || it.kana,
              level: it.level || it.jlptLevel,
            }))
            .filter((it: any) => it.expression && it.level);
        }

        const total = items.length;
        let matchedCount = 0;
        let unmatchedCount = 0;
        let ambiguousCount = 0;
        const unmatchedList: any[] = [];
        const ambiguousList: any[] = [];

        self.postMessage({
          type: 'status',
          message: `Applying ${total.toLocaleString()} JLPT overlay entries...`,
        });

        const BATCH_SIZE = 500;
        let processed = 0;

        for (let i = 0; i < total; i += BATCH_SIZE) {
          if (isCancelled) {
            self.postMessage({ type: 'cancelled' });
            return;
          }

          const chunk = items.slice(i, i + BATCH_SIZE);
          for (const item of chunk) {
            const expr = item.expression;
            const reading = item.reading;
            const lvl = item.level;

            // Match by kanji form
            const surfaceMatches = await workerDb.jmdictEntries.where('forms').equals(expr).toArray();
            const langMatches = surfaceMatches.filter(
              (e) => (!e.languageCode || e.languageCode === languageCode) && !e.kinds?.includes('sentences')
            );

            let targetEntries: JmdictEntryItem[] = [];

            if (langMatches.length === 0) {
              unmatchedCount++;
              if (unmatchedList.length < 50) {
                unmatchedList.push({ word: expr, reading, level: lvl });
              }
            } else if (reading && reading !== expr) {
              const readingMatches = langMatches.filter((e) =>
                (e.kana && e.kana.some((k) => k.text === reading)) ||
                (e.forms && e.forms.includes(reading))
              );
              targetEntries = readingMatches.length > 0 ? readingMatches : langMatches;
            } else {
              targetEntries = langMatches;
            }

            if (targetEntries.length === 1) {
              matchedCount++;
            } else if (targetEntries.length > 1) {
              ambiguousCount++;
              if (ambiguousList.length < 50) {
                ambiguousList.push({ word: expr, reading, level: lvl, matchCount: targetEntries.length });
              }
            }

            for (const entry of targetEntries) {
              entry.importIds = Array.from(new Set([...(entry.importIds || []), importId]));
              entry.kinds = Array.from(new Set([...(entry.kinds || []), 'jlpt']));
              entry.overlayData = entry.overlayData || {};
              entry.overlayData[importId] = { jlptLevel: lvl };
              entry.jlptLevel = lvl;
              await workerDb.jmdictEntries.put(entry);
            }
          }

          processed += chunk.length;
          const percent = Math.min(100, Math.round((processed / total) * 100));
          self.postMessage({ type: 'progress', processed, total, percent });
        }

        await workerDb.imports.put({
          importId,
          languageCode,
          kind,
          fileName: effectiveFileName,
          fileSize: sizeBytes,
          fingerprint,
          date: Date.now(),
          entryCount: total,
          version: (parsed && !Array.isArray(parsed) && parsed.version) || '1.0',
        });

        self.postMessage({
          type: 'complete',
          importId,
          count: total,
          fileName: effectiveFileName,
          matchedCount,
          unmatchedCount,
          ambiguousCount,
          unmatchedSample: unmatchedList,
          ambiguousSample: ambiguousList,
          version: (parsed && !Array.isArray(parsed) && parsed.version) || '1.0',
          sizeBytes,
          kind,
          languageCode,
        });
        return;
      }

      // Standard dictionary, names, sentences, or kanji entries
      let preparedEntries: JmdictEntryItem[] = [];
      let rawFormsObject: Record<string, unknown> | null = null;
      let parsedVersion = '1.0';

      if (isCsv) {
        if (kind === 'sentences') {
          const table = parseDelimitedPackTable(text, effectiveFileName, 'examples');
          const exRows = extractExampleRowsFromTable(table);
          preparedEntries = exRows.map((ex, idx) => {
            const linkedTerms = [ex.sentence, ...(ex.word ? [ex.word] : []), ...(ex.reading ? [ex.reading] : [])];
            return {
              id: `${languageCode}-${importId}-${idx}`,
              languageCode,
              forms: collectNormalizedForms(linkedTerms, languageCode),
              kanji: [{ text: normalizeExactSpelling(ex.sentence) }],
              kana: ex.reading ? [{ text: normalizeExactSpelling(ex.reading) }] : [],
              senses: [{ partsOfSpeech: ['Example'], glosses: [ex.translation] }],
              primaryWord: normalizeExactSpelling(ex.sentence),
              primaryReading: ex.reading ? normalizeExactSpelling(ex.reading) : '',
              priorityScore: 10,
              priorityTags: [],
              importIds: [importId],
              kinds: ['sentences'],
            };
          });
        } else {
          const table = parseDelimitedPackTable(text, effectiveFileName, 'common-dict');
          const dictRows = extractDictRowsFromTable(table);
          for (let i = 0; i < dictRows.length; i++) {
            const r = dictRows[i];
            const entry = transformGeneralWord(
              {
                word: r.word,
                readings: r.readings,
                meanings: r.meanings,
                partsOfSpeech: r.partsOfSpeech,
                level: r.level,
                frequencyRank: r.frequencyRank,
              },
              i,
              kind,
              languageCode,
              importId
            );
            if (entry) preparedEntries.push(entry);
          }
        }

        if (preparedEntries.length === 0) {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason:
              kind === 'sentences'
                ? 'No valid example rows found (expected sentence and translation columns).'
                : 'No valid dictionary rows found (expected word, reading (optional), meaning, pos (optional), level (optional) columns).',
          });
        }
      } else {
        if (!parsed || typeof parsed !== 'object') {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason: `Expected JSON object or array of words/entries (detected format: ${detectedLabel}).`,
          });
        }

        const isJmdictObject = !Array.isArray(parsed) && Array.isArray(parsed.words);
        parsedVersion =
          (!Array.isArray(parsed) && (parsed.version || parsed.dictDate)) || '1.0';
        if (!Array.isArray(parsed) && parsed.forms && typeof parsed.forms === 'object' && !Array.isArray(parsed.forms)) {
          rawFormsObject = parsed.forms as Record<string, unknown>;
        }

        let rawWords: any[] | null = null;
        if (Array.isArray(parsed)) {
          rawWords = parsed;
        } else if (isJmdictObject) {
          rawWords = parsed.words;
        } else if (Array.isArray(parsed.entries)) {
          rawWords = parsed.entries;
        } else if (Array.isArray(parsed.items)) {
          rawWords = parsed.items;
        } else if (Array.isArray(parsed.kanji) || Array.isArray(parsed.kana) || Array.isArray(parsed.sense)) {
          rawWords = [parsed];
        } else {
          // Plain object map { word: definition | { meanings, readings } }
          const mapped: any[] = [];
          for (const [k, v] of Object.entries(parsed)) {
            if (['version', 'dictDate', 'manifestVersion', 'languages', 'kind', 'forms'].includes(k)) {
              continue;
            }
            if (typeof v === 'string') {
              mapped.push({ word: k, meanings: [v] });
            } else if (v && typeof v === 'object') {
              mapped.push({ word: k, ...v });
            }
          }
          if (mapped.length > 0) {
            rawWords = mapped;
          }
        }

        if (!rawWords || rawWords.length === 0) {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason: `Invalid format in "${effectiveFileName}" (detected format: ${detectedLabel}): expected array of words/entries.`,
          });
        }

        for (let i = 0; i < rawWords.length; i++) {
          const raw = rawWords[i];
          if (!raw || typeof raw !== 'object') continue;
          const isJmdictItem =
            Array.isArray(raw.kanji) || Array.isArray(raw.kana) || Array.isArray(raw.sense);
          if (isJmdictItem) {
            preparedEntries.push(transformWord(raw, i, kind, languageCode, importId));
          } else {
            const gen = transformGeneralWord(raw, i, kind, languageCode, importId);
            if (gen) preparedEntries.push(gen);
          }
        }

        if (preparedEntries.length === 0) {
          throw new PackLoadError({
            packTitle: effectiveFileName,
            filePath: url || effectiveFileName,
            httpStatus: fetchedHttpStatus,
            detectedFormat: detectedLabel,
            reason: `No valid dictionary entries extracted from "${effectiveFileName}" (detected format: ${detectedLabel}).`,
          });
        }
      }

      const total = preparedEntries.length;
      self.postMessage({
        type: 'status',
        message: `Found ${total.toLocaleString()} entries (${detectedLabel}). Upserting into local database...`,
      });

      const BATCH_SIZE = 1000;
      let processed = 0;

      for (let i = 0; i < total; i += BATCH_SIZE) {
        if (isCancelled) {
          self.postMessage({ type: 'cancelled' });
          return;
        }

        const chunkSlice = preparedEntries.slice(i, i + BATCH_SIZE);
        const existingRows = await workerDb.jmdictEntries.bulkGet(chunkSlice.map((e) => e.id));
        const batch: JmdictEntryItem[] = [];

        for (let idx = 0; idx < chunkSlice.length; idx++) {
          const newEntry = chunkSlice[idx];
          const existing = existingRows[idx];

          if (existing && existing.languageCode === languageCode) {
            existing.importIds = Array.from(
              new Set([...(existing.importIds || []), importId])
            );
            existing.kinds = Array.from(new Set([...(existing.kinds || []), kind]));
            existing.forms = Array.from(new Set([...existing.forms, ...newEntry.forms]));

            const seenKanji = new Set(existing.kanji.map((k) => k.text));
            for (const k of newEntry.kanji) {
              if (!seenKanji.has(k.text)) existing.kanji.push(k);
            }

            const seenKana = new Set(existing.kana.map((k) => k.text));
            for (const k of newEntry.kana) {
              if (!seenKana.has(k.text)) existing.kana.push(k);
            }

            existing.senses = [...existing.senses, ...newEntry.senses];
            existing.priorityScore = Math.max(existing.priorityScore, newEntry.priorityScore);
            if (newEntry.examples && newEntry.examples.length > 0) {
              const mergedEx = [...(existing.examples || [])];
              const seenEx = new Set(mergedEx.map((ex) => ex.original));
              for (const ex of newEntry.examples) {
                if (ex.original && !seenEx.has(ex.original)) {
                  seenEx.add(ex.original);
                  mergedEx.push(ex);
                }
              }
              existing.examples = mergedEx;
            }
            batch.push(existing);
          } else {
            newEntry.importIds = [importId];
            newEntry.kinds = [kind];
            newEntry.languageCode = languageCode;
            batch.push(newEntry);
          }
        }

        await workerDb.jmdictEntries.bulkPut(batch);
        processed += chunkSlice.length;

        const percent = Math.min(100, Math.round((processed / total) * 100));
        self.postMessage({
          type: 'progress',
          processed,
          total,
          percent,
        });

        await new Promise((r) => setTimeout(r, 0));
      }

      if (rawFormsObject) {
        const formRows: PackFormItem[] = [];
        for (const [k, v] of Object.entries(rawFormsObject)) {
          const normKey = normalizeLookupKey(k, languageCode);
          if (!normKey) continue;
          const lemmas = Array.isArray(v)
            ? v.map((x) => normalizeExactSpelling(String(x))).filter(Boolean)
            : typeof v === 'string'
            ? v.split(/[;|]/).map((x) => normalizeExactSpelling(x)).filter(Boolean)
            : [];
          if (lemmas.length > 0) {
            formRows.push({ languageCode, form: normKey, lemmas });
          }
        }
        for (let i = 0; i < formRows.length; i += 2000) {
          await workerDb.packForms.bulkPut(formRows.slice(i, i + 2000));
        }
      }

      // Save import record in imports table (Requirement 1)
      const importRecord: ImportRecord = {
        importId,
        languageCode,
        kind,
        fileName: effectiveFileName,
        fileSize: sizeBytes,
        fingerprint,
        date: Date.now(),
        entryCount: total,
        version: parsedVersion,
        hasNonEnglishGlosses: hasNonEnglishFound,
      };
      await workerDb.imports.put(importRecord);

      self.postMessage({
        type: 'complete',
        importId,
        fileName: effectiveFileName,
        count: total,
        version: importRecord.version,
        sizeBytes: importRecord.fileSize,
        hasNonEnglishGlosses: hasNonEnglishFound,
        kind,
        languageCode,
      });
    } catch (err: any) {
      self.postMessage({
        type: 'error',
        error: err?.message || String(err),
      });
    }
  }
});
