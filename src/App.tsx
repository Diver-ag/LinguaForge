import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { Navbar } from './ui/Navbar';
import { OfflineIndicator } from './ui/OfflineIndicator';
import { PWAUpdateBanner } from './ui/PWAUpdateBanner';
import { ReaderView } from './features/reader/ReaderView';
import { LibraryView } from './features/library/LibraryView';
import { HistoryView } from './features/history/HistoryView';
import { LanguagePacksView } from './features/packs/LanguagePacksView';
import { SettingsView } from './features/settings/SettingsView';
import { CardsView } from './features/cards/CardsView';
import { ImportCardsView } from './features/cards/ImportCardsView';
import { ExportView } from './features/cards/ExportView';
import { ReviewView } from './features/review/ReviewView';
import { StatsView } from './features/stats/StatsView';

import {
  backfillFlashcards,
  DB_BLOCKED_MESSAGE,
  DEFAULT_DB_OPEN_TIMEOUT_MS,
  ensureDatabaseOpen,
  getDatabaseConflictState,
  subscribeDatabaseConflict,
  type DatabaseConflictState,
} from './db/db';
import { runDbOptimizationJob } from './core/dbOptimizer';
import { DbOptimizationBanner } from './ui/DbOptimizationBanner';
import { ensureAllDefaultDecks } from './db/cards';
import { tokenizeJapanese } from './packs/japanese/tokenizer';

export default function App() {
  const { loadInitialSettings } = useAppStore();
  const [dbConflict, setDbConflict] = useState<DatabaseConflictState>(() =>
    getDatabaseConflictState()
  );

  useEffect(() => {
    const unsubscribe = subscribeDatabaseConflict(setDbConflict);
    let cancelled = false;

    (async () => {
      try {
        await ensureDatabaseOpen(DEFAULT_DB_OPEN_TIMEOUT_MS);
        if (cancelled) return;
        await loadInitialSettings();
        if (cancelled) return;
        await ensureAllDefaultDecks().catch(console.error);
        if (cancelled) return;
        // Resumable post-open background optimization & backfill (2,000-row batches)
        runDbOptimizationJob()
          .then(() => {
            if (!cancelled) {
              backfillFlashcards(tokenizeJapanese).catch(console.error);
            }
          })
          .catch(console.error);
      } catch (err) {
        console.error('Database startup check failed:', err);
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [loadInitialSettings]);

  return (
    <BrowserRouter>
      <div className="min-h-screen bg-[var(--background)] text-[var(--text)] font-sans antialiased flex flex-col selection:bg-indigo-500 selection:text-white transition-colors duration-150">
        <Navbar />
        {dbConflict.blocked && (
          <div
            role="alert"
            className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800 px-4 py-3"
          >
            <div className="max-w-5xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>{dbConflict.message || DB_BLOCKED_MESSAGE}</span>
              </div>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 self-start sm:self-auto transition"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reload
              </button>
            </div>
          </div>
        )}
        <div className="flex-1">
          <Routes>
            <Route path="/" element={<Navigate to="/library" replace />} />
            <Route path="/library" element={<LibraryView />} />
            <Route path="/reader" element={<ReaderView />} />
            <Route path="/cards" element={<CardsView />} />
            <Route path="/cards/import" element={<ImportCardsView />} />
            <Route path="/import" element={<Navigate to="/cards/import" replace />} />
            <Route path="/export" element={<ExportView />} />
            <Route path="/review" element={<ReviewView />} />
            <Route path="/stats" element={<StatsView />} />
            <Route path="/history" element={<HistoryView />} />
            <Route path="/packs" element={<LanguagePacksView />} />
            <Route path="/settings" element={<SettingsView />} />
            <Route path="*" element={<Navigate to="/library" replace />} />
          </Routes>
        </div>
        <DbOptimizationBanner />
        <OfflineIndicator />
        <PWAUpdateBanner />
      </div>
    </BrowserRouter>
  );
}
