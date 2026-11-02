export type TelegramSyncPhase =
  | "idle"
  | "fetching"
  | "analyzing"
  | "parsing"
  | "smtp"
  | "done"
  | "error";

export type TelegramSyncProgress = {
  active: boolean;
  phase: TelegramSyncPhase;
  startedAt: number;
  message?: string;
  scanned?: number;
  tasksDone?: number;
  tasksTotal?: number;
  appendedThisRun?: number;
  excelRowCount?: number;
  smtpValid?: number;
  smtpInvalid?: number;
  totalValid?: number;
  totalInvalid?: number;
  error?: string;
};

let progress: TelegramSyncProgress = {
  active: false,
  phase: "idle",
  startedAt: 0,
};

export function getTelegramSyncProgress(): TelegramSyncProgress {
  return { ...progress };
}

export function patchTelegramSyncProgress(patch: Partial<TelegramSyncProgress>): void {
  progress = { ...progress, ...patch };
}

export function beginTelegramSync(message?: string): void {
  progress = {
    active: true,
    phase: "fetching",
    startedAt: Date.now(),
    message: message ?? "Telegram messages fetch ho rahe hain...",
    appendedThisRun: 0,
    tasksDone: 0,
    tasksTotal: 0,
    excelRowCount: progress.excelRowCount,
  };
}

export function finishTelegramSync(ok: boolean, message?: string, error?: string): void {
  progress = {
    ...progress,
    active: false,
    phase: ok ? "done" : "error",
    message: message ?? progress.message,
    error,
  };
}

export function resetTelegramSyncProgress(): void {
  progress = { active: false, phase: "idle", startedAt: 0 };
}
