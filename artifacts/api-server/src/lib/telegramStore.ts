import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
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

export async function clearProcessedIds(): Promise<void> {
  await writeJsonFile(TELEGRAM_PATHS.processedIds, []);
}

export function excelExists(): Promise<boolean> {
  return readFile(TELEGRAM_PATHS.excel)
    .then(() => true)
    .catch(() => false);
}

export { TELEGRAM_PATHS };
