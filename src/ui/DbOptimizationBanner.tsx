import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import {
  getDbOptimizationProgress,
  subscribeDbOptimizationProgress,
  type DbOptimizationProgress,
} from '../core/dbOptimizer';

export const DbOptimizationBanner: React.FC = () => {
  const [progress, setProgress] = useState<DbOptimizationProgress>(() =>
    getDbOptimizationProgress()
  );
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeDbOptimizationProgress((next) => {
      setProgress(next);
      if (next.status === 'running') {
        setDismissed(false);
      }
    });
    return unsubscribe;
  }, []);

  if (dismissed || progress.status !== 'running') {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-4 z-40 max-w-xs bg-[var(--surface)] border border-[var(--border)] rounded-2xl shadow-lg px-3.5 py-2.5 flex items-center gap-3 pointer-events-auto"
    >
      <Loader2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 animate-spin shrink-0" />
      <div className="min-w-[140px] space-y-1">
        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text)]">
          <span>Optimizing data: {progress.percent}%</span>
        </div>
        <div className="w-full h-1.5 rounded-full bg-[var(--surface-muted)] overflow-hidden">
          <div
            className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all duration-300"
            style={{ width: `${Math.max(4, progress.percent)}%` }}
          />
        </div>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Hide optimization progress"
        className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] transition"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
