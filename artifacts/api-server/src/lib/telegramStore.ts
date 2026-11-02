import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  TELEGRAM_DEFAULT_API_HASH,
  TELEGRAM_DEFAULT_API_ID,
  TELEGRAM_DEFAULT_CHAT_TARGET,
} from "./telegramConstants.js";
import { TELEGRAM_DATA_DIR, TELEGRAM_PATHS } from "./telegramPaths.js";

export type TelegramConfig = {
  apiId: number;
  apiHash: string;
  /** @username, numeric chat id, or bot username without @ */
  chatTarget: string;
  phone?: string;
};

export type TelegramAuthStep =
  | "needs_config"
  | "needs_phone"
  | "needs_code"
  | "needs_password"
  | "ready";

export type TelegramAuthState = {
  step: TelegramAuthStep;
  phone?: string;
  phoneCodeHash?: string;
  lastError?: string;
};

async function ensureDataDir(): Promise<void> {
  await mkdir(TELEGRAM_DATA_DIR, { recursive: true });
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await ensureDataDir();
  await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

export function getDefaultTelegramConfig(): TelegramConfig {
  return {
    apiId: TELEGRAM_DEFAULT_API_ID,
    apiHash: TELEGRAM_DEFAULT_API_HASH,
    chatTarget: TELEGRAM_DEFAULT_CHAT_TARGET,
  };
}

export async function loadConfig(): Promise<TelegramConfig | null> {
  const data = await readJsonFile<Partial<TelegramConfig> | null>(TELEGRAM_PATHS.config, null);
  if (!data?.apiId || !data.apiHash || !data.chatTarget) return null;
  return {
    apiId: Number(data.apiId),
    apiHash: String(data.apiHash),
    chatTarget: String(data.chatTarget),
    ...(data.phone ? { phone: String(data.phone) } : {}),
  };
}

/** Saved config on disk, else built-in defaults (same as Replit / Gmail Pay). */
export async function resolveTelegramConfig(): Promise<TelegramConfig> {
  return (await loadConfig()) ?? getDefaultTelegramConfig();
}

/** Persist defaults on first use so SEND CODE works with phone only. */
export async function ensureTelegramSetup(): Promise<TelegramConfig> {
  const existing = await loadConfig();
  if (existing) return existing;

  const config = getDefaultTelegramConfig();
  await saveConfig(config);

  const auth = await loadAuthState();
  if (auth.step === "needs_config") {
    await saveAuthState({ step: "needs_phone", lastError: undefined });
  }

  return config;
}

export async function saveConfig(config: TelegramConfig): Promise<void> {
  await writeJsonFile(TELEGRAM_PATHS.config, config);
}

export async function loadSession(): Promise<string> {
  try {
    return (await readFile(TELEGRAM_PATHS.session, "utf8")).trim();
  } catch {
    return "";
  }
}

export async function saveSession(session: string): Promise<void> {
  await ensureDataDir();
  await writeFile(TELEGRAM_PATHS.session, session, "utf8");
}

export async function clearSession(): Promise<void> {
  try {
    await writeFile(TELEGRAM_PATHS.session, "", "utf8");
  } catch {
    // ignore
  }
}

export async function loadAuthState(): Promise<TelegramAuthState> {
  return readJsonFile<TelegramAuthState>(TELEGRAM_PATHS.authState, { step: "needs_config" });
}

export async function saveAuthState(state: TelegramAuthState): Promise<void> {
  await writeJsonFile(TELEGRAM_PATHS.authState, state);
}

export async function loadProcessedIds(): Promise<Set<number>> {
  const ids = await readJsonFile<number[]>(TELEGRAM_PATHS.processedIds, []);
  return new Set(ids.filter(id => Number.isFinite(id)));
}

export async function appendProcessedIds(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const current = await loadProcessedIds();
  for (const id of ids) current.add(id);
  await writeJsonFile(TELEGRAM_PATHS.processedIds, [...current].sort((a, b) => a - b));
}

/** Sync ke dauran memory mein IDs — end/flush par ek baar disk. */
export type ProcessedIdsSession = Set<number>;

export async function openProcessedIdsSession(): Promise<ProcessedIdsSession> {
  return loadProcessedIds();
}

export function mergeProcessedIds(session: ProcessedIdsSession, ids: number[]): void {
  for (const id of ids) {
    if (Number.isFinite(id)) session.add(id);
  }
}

export async function flushProcessedIdsSession(session: ProcessedIdsSession): Promise<void> {
  await writeJsonFile(TELEGRAM_PATHS.processedIds, [...session].sort((a, b) => a - b));
}

export async function clearProcessedIds(): Promise<void> {
  await writeJsonFile(TELEGRAM_PATHS.processedIds, []);
}

export function excelExists(): Promise<boolean> {
  return readFile(TELEGRAM_PATHS.excel)
    .then(() => true)
    .catch(() => false);
}

export { TELEGRAM_PATHS };
