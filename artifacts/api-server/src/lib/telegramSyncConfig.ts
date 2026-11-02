/** Default Telegram history depth per SYNC (newest → oldest). */
export const TELEGRAM_SYNC_DEFAULT_LIMIT = 15_000;

/** Hard cap — API rejects higher values. */
export const TELEGRAM_SYNC_MAX_LIMIT = 20_000;

/** Har SYNC mein max kitne task blocks process karein */
export const TELEGRAM_SYNC_MAX_TASKS_PER_RUN = 400;

/** Parallel QR download + decode (Telegram / CPU bound). */
/** 2 parallel — 4 CPU QR decodes were freezing the whole API (SMTP + page). */
export const TELEGRAM_SYNC_TASK_CONCURRENCY = 2;

/** Excel + processed-ids disk flush interval (live UI + crash safety). */
export const TELEGRAM_SYNC_FLUSH_EVERY_ROWS = 10;

export function clampSyncLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return TELEGRAM_SYNC_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), TELEGRAM_SYNC_MAX_LIMIT);
}

export function clampTasksPerRun(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return TELEGRAM_SYNC_MAX_TASKS_PER_RUN;
  return Math.min(Math.floor(n), TELEGRAM_SYNC_MAX_TASKS_PER_RUN);
}
