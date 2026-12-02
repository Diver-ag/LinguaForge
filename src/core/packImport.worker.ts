import { db } from '../db/db';
import {
  FAST_IMPORT_BATCH_SIZE,
  executeFastNonJapaneseImport,
  type FastPackImportRequest,
  type FastPackImportResult,
  type ImportProgressMeta,
} from './packImportEngine';

export interface WorkerImportStartMessage {
  type: 'start';
  request: FastPackImportRequest;
}

export interface WorkerImportAbortMessage {
  type: 'abort';
}

export type WorkerImportInMessage = WorkerImportStartMessage | WorkerImportAbortMessage;

export interface WorkerImportReadyMessage {
  type: 'ready';
}

export interface WorkerImportProgressMessage {
  type: 'progress';
  percent: number;
  stage: string;
  meta?: ImportProgressMeta;
}

export interface WorkerImportDoneMessage {
  type: 'done';
  result: FastPackImportResult;
}

export interface WorkerImportErrorMessage {
  type: 'error';
  message: string;
  isAbort?: boolean;
}

export type WorkerImportOutMessage =
  | WorkerImportReadyMessage
  | WorkerImportProgressMessage
  | WorkerImportDoneMessage
  | WorkerImportErrorMessage;

let activeAbortController: AbortController | null = null;

const isDedicatedWorker =
  typeof document === 'undefined' &&
  typeof window === 'undefined' &&
  typeof self !== 'undefined' &&
  typeof (self as any).postMessage === 'function';

if (isDedicatedWorker) {
  const postWorkerMessage = (msg: WorkerImportOutMessage) => {
    (self as unknown as Worker).postMessage(msg);
  };

  self.addEventListener('error', (ev: ErrorEvent) => {
    postWorkerMessage({
      type: 'error',
      message: ev?.message || 'Import worker uncaught error',
      isAbort: false,
    });
  });

  self.addEventListener('unhandledrejection', (ev: PromiseRejectionEvent) => {
    const reason = ev?.reason;
    postWorkerMessage({
      type: 'error',
      message: reason instanceof Error ? reason.message : String(reason || 'Import worker rejected'),
      isAbort: false,
    });
  });

  // Notify parent immediately that worker script booted and message handler is ready
  postWorkerMessage({ type: 'ready' });

  self.onmessage = async (event: MessageEvent<WorkerImportInMessage>) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'abort') {
      activeAbortController?.abort();
      return;
    }

    if (msg.type === 'start') {
      activeAbortController = new AbortController();
      try {
        postWorkerMessage({
          type: 'progress',
          percent: 0,
          stage: 'Importing entries...',
          meta: { phase: 'importing' },
        });
        await db.open();
        const result = await executeFastNonJapaneseImport(db, msg.request, {
          signal: activeAbortController.signal,
          batchSize: FAST_IMPORT_BATCH_SIZE,
          yieldBetweenBatches: false,
          executionThread: 'worker',
          onProgress: (percent, stage, meta) => {
            postWorkerMessage({
              type: 'progress',
              percent,
              stage,
              meta,
            });
          },
        });
        postWorkerMessage({
          type: 'done',
          result,
        });
      } catch (err: any) {
        const isAbort =
          err?.name === 'AbortError' ||
          activeAbortController?.signal.aborted === true;
        postWorkerMessage({
          type: 'error',
          message: err?.message || String(err || 'Import worker failed'),
          isAbort,
        });
      } finally {
        activeAbortController = null;
      }
    }
  };
}
