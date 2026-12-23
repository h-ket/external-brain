import type { DatabaseSync } from 'node:sqlite';
import { getDb } from './db';
import {
  OrganizerError,
  activeProviderName,
  activeProviderModel,
  openCodeSessionId,
  organizeWithProvider,
  LOCAL_PROMPT_VERSION,
  PROMPT_VERSION,
  SCHEMA_VERSION,
} from './organizer';
import {
  applyGeneratedMetadata,
  appTimezone,
  getCardRow,
  getRawForCard,
  recordAiRun,
  utcNow,
} from './store';
import { currentNow } from './time';

type WorkerGlobal = typeof globalThis & {
  __ebWorkerTimer?: ReturnType<typeof setInterval>;
  __ebWorkerProcessing?: boolean;
};

function friendlyError(error: unknown): string {
  if (error instanceof OrganizerError) return error.message;
  if (error instanceof Error) return error.message.slice(0, 240) || '整理失败';
  return '整理失败';
}

/**
 * Claims and runs at most one queued generation job. Exported so tests and
 * maintenance scripts can drive the worker deterministically without timers.
 */
export async function processNextJob(db: DatabaseSync = getDb()): Promise<boolean> {
  const globalWorker = globalThis as WorkerGlobal;
  if (globalWorker.__ebWorkerProcessing) return false;
  const now = utcNow();
  const job = db
    .prepare("SELECT * FROM jobs WHERE status = 'queued' AND run_after <= ? ORDER BY created_at ASC LIMIT 1")
    .get(now) as Record<string, any> | undefined;
  if (!job) return false;
  const claimed = db
    .prepare("UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'")
    .run(now, now, job.id);
  if (Number(claimed.changes) === 0) return false;

  globalWorker.__ebWorkerProcessing = true;
  const cardId = String(job.card_id);
  let providerName = 'local';
  let model = 'local-rules-v0';
  let promptVersion = LOCAL_PROMPT_VERSION;
  const started = Date.now();
  try {
    providerName = activeProviderName(db);
    model = activeProviderModel(db);
    promptVersion = providerName === 'local' ? LOCAL_PROMPT_VERSION : PROMPT_VERSION;
    let card: Record<string, any>;
    let rawText: string;
    try {
      card = getCardRow(db, cardId);
      rawText = getRawForCard(db, cardId).text;
    } catch {
      // Card was permanently deleted while the job was queued.
      db.prepare("UPDATE jobs SET status = 'done', locked_at = NULL, updated_at = ? WHERE id = ?").run(utcNow(), job.id);
      return true;
    }
    if (card.trashed_at) {
      db.prepare("UPDATE jobs SET status = 'done', locked_at = NULL, updated_at = ? WHERE id = ?").run(utcNow(), job.id);
      return true;
    }
    const result = await organizeWithProvider(rawText, currentNow(), appTimezone(), {
      sessionId: openCodeSessionId(cardId),
      db,
    });
    // If the user moved the card to trash during the network call, finish the
    // job without resurrecting metadata work on a deleted card.
    const fresh = db.prepare('SELECT trashed_at FROM cards WHERE id = ?').get(cardId) as { trashed_at: string | null } | undefined;
    if (!fresh) {
      db.prepare("UPDATE jobs SET status = 'done', locked_at = NULL, updated_at = ? WHERE id = ?").run(utcNow(), job.id);
      return true;
    }
    if (fresh.trashed_at) {
      db.prepare("UPDATE jobs SET status = 'done', locked_at = NULL, updated_at = ? WHERE id = ?").run(utcNow(), job.id);
      return true;
    }
    const runId = recordAiRun(db, {
      cardId,
      provider: result.provider,
      model: result.model,
      promptVersion: result.promptVersion,
      schemaVersion: result.schemaVersion,
      rawOutput: result.rawOutput,
      parsedJson: JSON.stringify(result.payload),
      validationOk: true,
      latencyMs: result.latencyMs,
    });
    // A concurrent retry/reset could have happened; only apply if this job
    // is still the running attempt for the card.
    const freshJob = db.prepare('SELECT status, attempts FROM jobs WHERE id = ?').get(job.id) as Record<string, any> | undefined;
    if (freshJob?.status === 'running') {
      applyGeneratedMetadata(db, cardId, result.payload, {
        provider: result.provider,
        promptVersion: result.promptVersion,
        schemaVersion: result.schemaVersion,
        aiRunId: runId,
      });
    }
  } catch (error) {
    try {
      const org = error instanceof OrganizerError ? error : null;
      recordAiRun(db, {
        cardId,
        provider: providerName,
        model,
        promptVersion,
        schemaVersion: SCHEMA_VERSION,
        rawOutput: org?.rawOutput ?? null,
        parsedJson: org?.parsedJson ?? null,
        validationOk: false,
        errorKind: org?.kind ?? 'unknown',
        errorMessage: friendlyError(error),
        latencyMs: Date.now() - started,
      });
      const current = db.prepare('SELECT attempts, max_attempts FROM jobs WHERE id = ?').get(job.id) as { attempts: number; max_attempts: number } | undefined;
      if (!current) return true;
      const exhausted = org?.fatal || Number(current.attempts) >= Number(current.max_attempts);
      if (exhausted) {
        db.prepare("UPDATE jobs SET status = 'failed', last_error = ?, locked_at = NULL, updated_at = ? WHERE id = ?").run(
          friendlyError(error).slice(0, 300), utcNow(), job.id,
        );
      } else {
        const baseDelay = Math.max(20, Number(process.env.EB_RETRY_BASE_MS || 800));
        const retryAt = new Date(Date.now() + baseDelay * Number(current.attempts)).toISOString();
        db.prepare("UPDATE jobs SET status = 'queued', last_error = ?, run_after = ?, locked_at = NULL, updated_at = ? WHERE id = ?").run(
          friendlyError(error).slice(0, 300), retryAt, utcNow(), job.id,
        );
      }
    } catch (secondaryError) {
      // Never let a secondary bookkeeping failure swallow the worker lock.
      console.error('[external-brain worker] failed to record job error:', secondaryError instanceof Error ? secondaryError.message : 'unknown');
      try {
        db.prepare("UPDATE jobs SET status = 'failed', last_error = ?, locked_at = NULL, updated_at = ? WHERE id = ?").run(
          friendlyError(error).slice(0, 300), utcNow(), job.id,
        );
      } catch {
        // Database unavailable; the in-memory lock is still released below.
      }
    }
  } finally {
    globalWorker.__ebWorkerProcessing = false;
  }
  return true;
}

export async function drainWorker(db: DatabaseSync = getDb(), maxJobs = 20): Promise<number> {
  let count = 0;
  while (count < maxJobs) {
    const processed = await processNextJob(db);
    if (!processed) break;
    count += 1;
  }
  return count;
}

export function startWorker(): void {
  if (process.env.EB_DISABLE_WORKER === '1') return;
  const globalWorker = globalThis as WorkerGlobal;
  if (globalWorker.__ebWorkerTimer) return;
  // Starting a worker implies initializing the database; build-phase code
  // should not reach here because instrumentation only runs on the server.
  try {
    getDb();
  } catch (error) {
    console.error('[external-brain] worker could not open database', error);
    return;
  }
  let ticking = false;
  const tick = async () => {
    if (ticking) return;
    ticking = true;
    try {
      // Drain one job per interval tick so new captures are not starved by a
      // slow provider call; in-memory guard prevents overlapping calls.
      await processNextJob();
    } catch (error) {
      console.error('[external-brain] worker tick failed', error);
    } finally {
      ticking = false;
    }
  };
  globalWorker.__ebWorkerTimer = setInterval(() => {
    void tick();
  }, Math.max(100, Number(process.env.EB_WORKER_INTERVAL_MS || 450)));
  // Avoid holding a test runner or CLI script open only because of the timer.
  globalWorker.__ebWorkerTimer.unref?.();
  void tick();
}

export function stopWorkerForTests(): void {
  const globalWorker = globalThis as WorkerGlobal;
  if (globalWorker.__ebWorkerTimer) {
    clearInterval(globalWorker.__ebWorkerTimer);
    delete globalWorker.__ebWorkerTimer;
  }
}
