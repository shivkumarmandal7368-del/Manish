/** Default Telegram history depth per SYNC (newest → oldest). */
export const TELEGRAM_SYNC_DEFAULT_LIMIT = 15_000;

/** Hard cap — API rejects higher values. */
export const TELEGRAM_SYNC_MAX_LIMIT = 20_000;

export function clampSyncLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return TELEGRAM_SYNC_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), TELEGRAM_SYNC_MAX_LIMIT);
}
