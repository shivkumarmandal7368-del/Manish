import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { TELEGRAM_DATA_DIR, TELEGRAM_PATHS } from "./telegramPaths.js";

export type TelegramLogLevel = "info" | "warn" | "error";

export type TelegramLogEntry = {
  id: number;
  timestamp: number;
  level: TelegramLogLevel;
  step: string;
  message: string;
  detail?: string;
};

const MAX_MEMORY_LOGS = 200;
const memoryLogs: TelegramLogEntry[] = [];
let nextId = 1;

async function ensureDir(): Promise<void> {
  await mkdir(TELEGRAM_DATA_DIR, { recursive: true });
}

function formatLine(entry: TelegramLogEntry): string {
  const time = new Date(entry.timestamp).toISOString();
  const detail = entry.detail ? ` | ${entry.detail}` : "";
  return `[${time}] [${entry.level.toUpperCase()}] [${entry.step}] ${entry.message}${detail}`;
}

export async function telegramLog(
  level: TelegramLogLevel,
  step: string,
  message: string,
  detail?: string,
): Promise<TelegramLogEntry> {
  const entry: TelegramLogEntry = {
    id: nextId++,
    timestamp: Date.now(),
    level,
    step,
    message,
    ...(detail ? { detail } : {}),
  };

  memoryLogs.push(entry);
  if (memoryLogs.length > MAX_MEMORY_LOGS) {
    memoryLogs.splice(0, memoryLogs.length - MAX_MEMORY_LOGS);
  }

  try {
    await ensureDir();
    await appendFile(TELEGRAM_PATHS.logs, `${formatLine(entry)}\n`, "utf8");
  } catch {
    // logging must never break main flow
  }

  return entry;
}

export function getTelegramLogs(limit = 100): TelegramLogEntry[] {
  return memoryLogs.slice(-limit);
}

export async function getTelegramLogsText(limit = 100): Promise<string> {
  const fromMemory = getTelegramLogs(limit).map(formatLine).join("\n");
  if (fromMemory) return fromMemory;

  try {
    const raw = await readFile(TELEGRAM_PATHS.logs, "utf8");
    const lines = raw.trim().split("\n");
    return lines.slice(-limit).join("\n");
  } catch {
    return "";
  }
}

export async function clearTelegramLogs(): Promise<void> {
  memoryLogs.length = 0;
  try {
    await ensureDir();
    await writeFile(TELEGRAM_PATHS.logs, "", "utf8");
  } catch {
    // ignore
  }
}
