import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  db,
  DB_BLOCKED_MESSAGE,
  DEFAULT_DB_OPEN_TIMEOUT_MS,
  ensureDatabaseOpen,
  resetLocalDatabase,
  subscribeDatabaseConflict,
  type DocumentItem,
} from '../../db/db';
import { downloadEmergencyBackupFile } from '../../core/backup';
import { useAppStore } from '../../store/useAppStore';
import { getLanguagePack } from '../../packs/registry';
import { STARTER_SAMPLE_DOCS } from '../../packs/starterData';
import { parseUploadedFile } from '../reader/fileParsers';
import { logEvent } from '../../core/eventLogger';
import {
  FREQUENCY_LEVEL_DISCLAIMER,
  estimateDocumentReadingLevel,
  getLevelBadgePresentation,
  type DocumentReadingEstimateResult,
} from '../../core/levelSystems';
import {
  BookOpen,
  Plus,
  Upload,
  Trash2,
  Search,
  FolderOpen,
  Clock,
  ArrowRight,
  Loader2,
  AlertTriangle,
  RefreshCw,
  Download,
} from 'lucide-react';

const LIBRARY_LOAD_TIMEOUT_MS = DEFAULT_DB_OPEN_TIMEOUT_MS;

const SAMPLE_DOCS: Omit<DocumentItem, 'id'>[] = [
  {
    title: '桃太郎 (Momotaro - The Peach Boy)',
    rawType: 'paste',
    languageId: 'ja',
    createdAt: Date.now() - 1000 * 60 * 60 * 24,
    updatedAt: Date.now() - 1000 * 60 * 60 * 24,
    content: `昔々、ある所におじいさんとおばあさんが住んでいました。
おじいさんは山へ芝刈りに、おばあさんは川へ洗濯に行きました。
おばあさんが川で洗濯をしていると、川上から大きな桃が流れてきました。
「まあ、これは大きな桃だこと。家に持って帰ろう。」
おばあさんは桃を家に持ち帰り、おじいさんと一緒に切ろうとしました。
すると、桃がぱかっと割れて、中から元気な男の子が飛び出しました。
「おぎゃあ、おぎゃあ！」
二人はとても喜び、桃から生まれたので「桃太郎」と名付けました。
桃太郎はご飯をたくさん食べて、ぐんぐん大きくなりました。
そして強い男の子に成長しました。
ある日、桃太郎は言いました。
「鬼ヶ島へ行って、悪い鬼たちを退治してきます。」
おばあさんは美味しいきび団子を作ってあげました。
桃太郎はきび団子を腰につけて、鬼ヶ島へ旅立ちました。
道中、犬に出会いました。「桃太郎さん、どこへ行くのですか。」
「鬼ヶ島へ鬼退治に行くんだ。」
「腰につけたきび団子を一つくださいな。お供します。」
犬はきび団子をもらい、仲間になりました。
こうして桃太郎は犬、猿、キジを仲間にして、鬼ヶ島へ向かいました。
鬼たちと勇敢に戦い、見事に宝物を取り返して、平和に暮らしました。`,
  },
  {
    title: '日常会話：東京のカフェにて (At the Tokyo Cafe)',
    rawType: 'paste',
    languageId: 'ja',
    createdAt: Date.now() - 1000 * 60 * 60 * 12,
    updatedAt: Date.now() - 1000 * 60 * 60 * 12,
    content: `店員：「いらっしゃいませ！店内でお召し上がりですか。」
田中：「はい、店内でお願いします。」
店員：「ご注文はお決まりですか。」
田中：「温かいコーヒーを一つと、この抹茶ケーキをお願いします。」
店員：「かしこまりました。お会計は七百五十円になります。」
田中：「交通系ICカードで支払えますか。」
店員：「はい、ご利用いただけます。こちらの端末にタッチしてください。」
田中：「ピッ。ありがとうございます。」
店員：「ご注文の品は、こちらの番号札を持ってお席でお待ちください。」
田中：「天気が良くて、窓側の席はとても気持ちがいいですね。日本語の勉強をしながらゆっくり過ごそうと思います。」`,
  },
  {
    title: '日本の四季と自然 (Four Seasons and Nature in Japan)',
    rawType: 'paste',
    languageId: 'ja',
    createdAt: Date.now() - 1000 * 60 * 60 * 4,
    updatedAt: Date.now() - 1000 * 60 * 60 * 4,
    content: `日本には豊かな四季があります。
春には桜の花が咲き誇り、多くの人々が公園でお花見を楽しみます。
新しい生活や学校が始まる季節でもあります。
夏になると、気温が高くなり、緑が深く輝きます。夜には各地で花火大会やお祭りが開催されます。
秋は涼しく過ごしやすい季節です。山々の木々が赤や黄色に染まり、美しい紅葉が見られます。
また、美味しい食べ物がたくさん収穫されるため、「食欲の秋」とも呼ばれます。
冬には冷たい風が吹き、雪が降る地域もあります。温かい温泉に入ったり、鍋料理を食べたりして体を温めます。
自然の移り変わりを感じながら生活することは、日本の伝統的な文化の大切な一部です。`,
  },
];

export const LibraryView: React.FC = () => {
  const navigate = useNavigate();
  const { activeLanguageId, setActiveDocument, showLevelsByLang } = useAppStore();
  const pack = getLanguagePack(activeLanguageId);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [docEstimates, setDocEstimates] = useState<Record<number, DocumentReadingEstimateResult>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  // Recovery actions state (on DB open failure/timeout)
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [showResetConfirmModal, setShowResetConfirmModal] = useState(false);
  const [isResettingDb, setIsResettingDb] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Upload & Paste Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [modalMode, setModalMode] = useState<'paste' | 'upload'>('paste');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteContent, setPasteContent] = useState('');
  const [isProcessingFile, setIsProcessingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoading) return;
    setElapsedSeconds(0);
    const interval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [isLoading]);

  // Load documents with a 60-second timeout and real error reporting
  const loadDocuments = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setIsLoading(true);
    setElapsedSeconds(0);
    setLoadError(null);
    setBackupFeedback(null);

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const loadWork = (async () => {
      await ensureDatabaseOpen(LIBRARY_LOAD_TIMEOUT_MS);

      let docs = await db.documents
        .where('languageId')
        .equals(activeLanguageId)
        .reverse()
        .toArray();

      // Seed built-in sample documents once per language when empty
      if (docs.length === 0) {
        const seedFlagKey = `seededSampleDocs_${activeLanguageId}`;
        const alreadySeeded = await db.settings.get(seedFlagKey);
        if (!alreadySeeded) {
          if (activeLanguageId === 'ja') {
            for (const item of SAMPLE_DOCS) {
              await db.documents.add(item);
            }
            await db.settings.put({ key: seedFlagKey, value: true });
          } else {
            const starterDocs = STARTER_SAMPLE_DOCS[activeLanguageId] || [];
            if (starterDocs.length > 0) {
              const now = Date.now();
              for (let idx = 0; idx < starterDocs.length; idx++) {
                const s = starterDocs[idx];
                await db.documents.add({
                  title: s.title,
                  content: s.content,
                  rawType: 'paste',
                  languageId: activeLanguageId,
                  createdAt: now - (starterDocs.length - idx) * 60_000,
                  updatedAt: now - (starterDocs.length - idx) * 60_000,
                });
              }
              await db.settings.put({ key: seedFlagKey, value: true });
            }
          }
          docs = await db.documents
            .where('languageId')
            .equals(activeLanguageId)
            .reverse()
            .toArray();
        }
      }
      return docs;
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(
          new Error(
            'Timed out after 60 seconds while opening the local database. Close other tabs or retry.'
          )
        );
      }, LIBRARY_LOAD_TIMEOUT_MS);
    });

    try {
      const docs = await Promise.race([loadWork, timeoutPromise]);
      if (seq !== loadSeqRef.current) return;
      setDocuments(docs);
      setLoadError(null);
      setIsLoading(false);
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      console.error('Failed to load documents:', err);
      const message =
        err instanceof Error && err.message
          ? err.message
          : String(err || 'Failed to load the local library database.');
      setLoadError(message);
      setIsLoading(false);
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    }
  }, [activeLanguageId]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    return subscribeDatabaseConflict((state) => {
      if (state.blocked) {
        setLoadError(state.message || DB_BLOCKED_MESSAGE);
        setIsLoading(false);
      }
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (documents.length === 0) {
      setDocEstimates({});
      return;
    }

    (async () => {
      const next: Record<number, DocumentReadingEstimateResult> = {};
      for (const doc of documents) {
        if (cancelled) return;
        if (doc.id === undefined) continue;
        try {
          next[doc.id] = await estimateDocumentReadingLevel(doc);
        } catch {
          // Ignore estimate failures on individual documents
        }
      }
      if (!cancelled) {
        setDocEstimates(next);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [documents]);

  const handleOpenDoc = (doc: DocumentItem) => {
    setActiveDocument(doc);
    navigate('/reader');
  };

  const handleDeleteDoc = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (confirm('Delete this text from your library?')) {
      await db.documents.delete(id);
      await logEvent('document_deleted', { docId: id });
      await loadDocuments();
    }
  };

  const handleSavePaste = async () => {
    if (!pasteContent.trim()) return;
    const title = pasteTitle.trim() || `Pasted Text - ${new Date().toLocaleDateString()}`;
    const newDoc: DocumentItem = {
      title,
      content: pasteContent.trim(),
      rawType: 'paste',
      languageId: activeLanguageId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    const id = await db.documents.add(newDoc);
    await logEvent('document_created', { type: 'paste', title });
    newDoc.id = id;

    setShowAddModal(false);
    setPasteTitle('');
    setPasteContent('');
    setActiveDocument(newDoc);
    navigate('/reader');
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsProcessingFile(true);
    setUploadError(null);

    try {
      const parsed = await parseUploadedFile(file);
      const newDoc: DocumentItem = {
        title: parsed.title,
        content: parsed.content,
        rawType: parsed.rawType,
        languageId: activeLanguageId,
        chapters: parsed.chapters,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      const id = await db.documents.add(newDoc);
      await logEvent('document_uploaded', { filename: file.name, type: parsed.rawType });
      newDoc.id = id;

      setIsProcessingFile(false);
      setShowAddModal(false);
      setActiveDocument(newDoc);
      navigate('/reader');
    } catch (err: any) {
      console.error('File parsing failed:', err);
      setIsProcessingFile(false);
      setUploadError(`Failed to parse file: ${err?.message || 'Unsupported format'}`);
    }
  };

  const filteredDocs = documents.filter((d) =>
    d.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    d.content.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--text)] flex flex-col pb-24 md:pb-12">
      {/* Top Header */}
      <header className="bg-[var(--surface)] border-b border-[var(--border)] px-4 py-6">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xl">{pack.flagEmoji}</span>
              <h1 className="text-2xl font-black tracking-tight">{pack.name} Library</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Offline reading materials stored locally in your browser
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                setModalMode('paste');
                setShowAddModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md shadow-indigo-600/20 transition active:scale-95"
            >
              <Plus className="w-4 h-4" />
              Add Text
            </button>
            <button
              onClick={() => {
                setModalMode('upload');
                setShowAddModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold transition"
            >
              <Upload className="w-4 h-4" />
              Upload File
            </button>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-6 flex-1">
        {/* Search bar */}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            placeholder="Search documents by title or text..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 transition"
          />
        </div>

        {/* Documents Grid */}
        {isLoading ? (
          <div className="py-20 flex flex-col items-center justify-center space-y-3 text-center px-4">
            <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
            <p className="text-sm text-[var(--text)] font-semibold">
              Updating your database… this can take a minute. Don't close this tab.
            </p>
            <p className="text-xs text-[var(--text-muted)] font-mono tabular-nums">
              Elapsed: {elapsedSeconds}s
            </p>
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="py-12 px-6 text-center space-y-5 rounded-3xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20"
          >
            <div className="p-3.5 bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-300 rounded-2xl w-fit mx-auto">
              <AlertTriangle className="w-7 h-7" />
            </div>
            <div className="space-y-1.5 max-w-md mx-auto">
              <h3 className="font-bold text-base text-[var(--text)]">
                Unable to open local library
              </h3>
              <p className="text-xs text-rose-700 dark:text-rose-300 font-mono break-words">
                {loadError}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => loadDocuments()}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-sm transition active:scale-95"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
              {loadError === DB_BLOCKED_MESSAGE && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[var(--text)] text-xs font-bold rounded-xl transition"
                >
                  Reload
                </button>
              )}
              <button
                type="button"
                disabled={isExportingBackup}
                onClick={async () => {
                  setIsExportingBackup(true);
                  setBackupFeedback(null);
                  try {
                    const res = await downloadEmergencyBackupFile();
                    setBackupFeedback({
                      type: 'success',
                      text: `Backup exported: ${res.counts.cards} cards, ${res.counts.reviewLogs} review logs, ${res.counts.lookups} history items, ${res.counts.documents} texts, and ${res.counts.wordStatuses} word statuses.`,
                    });
                  } catch (err: any) {
                    setBackupFeedback({
                      type: 'error',
                      text: err?.message || 'Unable to read local database for backup.',
                    });
                  } finally {
                    setIsExportingBackup(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] disabled:opacity-50 text-[var(--text)] text-xs font-bold rounded-xl transition"
              >
                {isExportingBackup ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Export backup (if readable)
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetError(null);
                  setShowResetConfirmModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 border border-rose-300 dark:border-rose-800 bg-rose-600/10 hover:bg-rose-600/20 text-rose-700 dark:text-rose-300 text-xs font-bold rounded-xl transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Reset local database
              </button>
            </div>
            {backupFeedback && (
              <p
                className={`text-xs max-w-lg mx-auto font-medium ${
                  backupFeedback.type === 'success'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-rose-700 dark:text-rose-300'
                }`}
              >
                {backupFeedback.text}
              </p>
            )}
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="py-16 text-center space-y-4 rounded-3xl border border-dashed border-[var(--border)] p-8">
            <div className="p-4 bg-[var(--accent-subtle)] text-[var(--accent-text)] rounded-2xl w-fit mx-auto">
              <FolderOpen className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <h3 className="font-bold text-base text-[var(--text)]">No documents found</h3>
              <p className="text-xs text-[var(--text-muted)] max-w-sm mx-auto">
                Paste an article, upload a {pack.name} text, ebook, or subtitle file, or restore starter reading materials.
              </p>
            </div>
            {(activeLanguageId === 'ja' || (STARTER_SAMPLE_DOCS[activeLanguageId]?.length ?? 0) > 0) && (
              <button
                onClick={async () => {
                  if (activeLanguageId === 'ja') {
                    for (const item of SAMPLE_DOCS) {
                      await db.documents.add(item);
                    }
                  } else {
                    const starterDocs = STARTER_SAMPLE_DOCS[activeLanguageId] || [];
                    const now = Date.now();
                    for (let idx = 0; idx < starterDocs.length; idx++) {
                      const s = starterDocs[idx];
                      await db.documents.add({
                        title: s.title,
                        content: s.content,
                        rawType: 'paste',
                        languageId: activeLanguageId,
                        createdAt: now - (starterDocs.length - idx) * 60_000,
                        updatedAt: now - (starterDocs.length - idx) * 60_000,
                      });
                    }
                  }
                  await loadDocuments();
                }}
                className="px-4 py-2 bg-indigo-600 text-white text-xs font-bold rounded-xl hover:bg-indigo-700 transition"
              >
                Load Sample {pack.name} Texts
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredDocs.map((doc) => {
              const preview = doc.content.slice(0, 120).replace(/\n+/g, ' ');
              const docLangId = doc.languageId || activeLanguageId;
              const showDocLevel = showLevelsByLang[docLangId] ?? true;
              const est = doc.id !== undefined ? docEstimates[doc.id] : undefined;
              const estPresentation =
                est?.levelCode ? getLevelBadgePresentation(docLangId, est.levelCode) : null;

              return (
                <div
                  key={doc.id}
                  onClick={() => handleOpenDoc(doc)}
                  className="group p-5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] hover:border-indigo-500/50 hover:shadow-lg transition-all duration-200 cursor-pointer flex flex-col justify-between"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-[var(--accent-subtle)] text-[var(--accent-text)]">
                        {doc.rawType}
                      </span>
                      <button
                        onClick={(e) => handleDeleteDoc(doc.id!, e)}
                        title="Delete Document"
                        className="p-1 rounded-md text-[var(--text-muted)] hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-slate-800 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <h3 className="font-bold text-base text-[var(--text)] group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition line-clamp-2">
                      {doc.title}
                    </h3>

                    {showDocLevel && est && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          title={est.isApproximateFrequency ? FREQUENCY_LEVEL_DISCLAIMER : undefined}
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                            estPresentation
                              ? estPresentation.pillClass
                              : 'bg-[var(--surface-muted)] text-[var(--text-muted)] border border-[var(--border)]'
                          }`}
                        >
                          {est.label}
                        </span>
                      </div>
                    )}

                    <p className="text-xs text-[var(--text-secondary)] line-clamp-3 leading-relaxed">
                      {preview}...
                    </p>
                  </div>

                  <div className="pt-4 mt-4 border-t border-[var(--border)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                    <div className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{new Date(doc.createdAt).toLocaleDateString()}</span>
                    </div>

                    <div className="flex items-center gap-1 text-[var(--accent-text)] font-semibold group-hover:translate-x-1 transition-transform">
                      <span>Read</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Add Document Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-xl bg-[var(--surface)] border border-[var(--border)] rounded-2xl shadow-2xl overflow-hidden p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <div className="flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-bold text-base text-[var(--text)]">Add Text to {pack.name} Library</h3>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                ✕
              </button>
            </div>

            {/* Mode switch */}
            <div className="flex rounded-xl bg-[var(--surface-muted)] p-1 text-xs font-semibold border border-[var(--border)]">
              <button
                onClick={() => setModalMode('paste')}
                className={`flex-1 py-1.5 rounded-lg transition ${
                  modalMode === 'paste' ? 'bg-[var(--surface)] text-[var(--accent-text)] shadow-sm' : 'text-[var(--text-muted)]'
                }`}
              >
                Paste Text
              </button>
              <button
                onClick={() => setModalMode('upload')}
                className={`flex-1 py-1.5 rounded-lg transition ${
                  modalMode === 'upload' ? 'bg-[var(--surface)] text-[var(--accent-text)] shadow-sm' : 'text-[var(--text-muted)]'
                }`}
              >
                Upload File (.txt, .epub, .srt, .vtt, .pdf)
              </button>
            </div>

            {modalMode === 'paste' ? (
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                    Document Title (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder={`e.g. ${pack.name} news article, dialogue, blog post...`}
                    value={pasteTitle}
                    onChange={(e) => setPasteTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                    {pack.name} Content
                  </label>
                  <textarea
                    rows={8}
                    placeholder={`Paste or type ${pack.name} text here...`}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    className="w-full p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text)] text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 font-sans"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    onClick={() => setShowAddModal(false)}
                    className="px-4 py-2 text-xs font-semibold rounded-xl text-[var(--text-muted)] hover:bg-[var(--surface-muted)] transition"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSavePaste}
                    disabled={!pasteContent.trim()}
                    className="px-5 py-2 text-xs font-bold rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white shadow-md shadow-indigo-600/20 transition"
                  >
                    Save & Open in Reader
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 py-4">
                <div className="border-2 border-dashed border-[var(--border)] rounded-2xl p-8 text-center space-y-3 hover:border-indigo-500 transition">
                  <Upload className="w-10 h-10 text-indigo-500 mx-auto" />
                  <div>
                    <p className="text-sm font-bold text-[var(--text)]">Choose a file to parse</p>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">Supports .txt, .epub books, .srt & .vtt subtitles, and .pdf</p>
                  </div>

                  <label className="inline-block px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl cursor-pointer transition shadow-sm">
                    {isProcessingFile ? 'Parsing file...' : 'Browse Local Files'}
                    <input
                      type="file"
                      accept=".txt,.epub,.srt,.vtt,.pdf"
                      onChange={handleFileUpload}
                      disabled={isProcessingFile}
                      className="hidden"
                    />
                  </label>
                </div>

                {isProcessingFile && (
                  <div className="flex items-center justify-center gap-2 text-xs text-indigo-600 dark:text-indigo-400 font-semibold">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Extracting chapters and text...</span>
                  </div>
                )}

                {uploadError && (
                  <div className="p-3 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-xl text-xs text-rose-700 dark:text-rose-300">
                    {uploadError}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Reset Local Database Confirmation Modal */}
      {showResetConfirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-db-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md bg-[var(--surface)] border border-[var(--border)] rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3 id="reset-db-title" className="font-bold text-base text-[var(--text)]">
                Reset local database?
              </h3>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              This permanently deletes ALL data stored in this browser for this app: cards, history, texts and installed language packs. Export a backup first if you can.
            </p>
            {resetError && (
              <p className="text-xs text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 rounded-xl p-2.5">
                {resetError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isResettingDb}
                onClick={() => setShowResetConfirmModal(false)}
                className="px-4 py-2 text-xs font-semibold rounded-xl border border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isResettingDb}
                onClick={async () => {
                  setIsResettingDb(true);
                  setResetError(null);
                  try {
                    await resetLocalDatabase();
                    window.location.reload();
                  } catch (err: any) {
                    setResetError(err?.message || 'Failed to delete local database.');
                    setIsResettingDb(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white transition"
              >
                {isResettingDb && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete everything and reload</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
