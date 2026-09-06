import { mkdir, readFile, writeFile } from "node:fs/promises";
import { GMAIL_PAY_DATA_DIR, GMAIL_PAY_PATHS } from "./gmailPayPaths.js";

export type GmailPayConfig = {
  chatTarget: string;
};

async function ensureDir(): Promise<void> {
  await mkdir(GMAIL_PAY_DATA_DIR, { recursive: true });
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
  await ensureDir();
  await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

export async function loadGmailPayConfig(): Promise<GmailPayConfig | null> {
  const data = await readJsonFile<Partial<GmailPayConfig> | null>(GMAIL_PAY_PATHS.config, null);
  if (!data?.chatTarget) return null;
  return { chatTarget: String(data.chatTarget).trim().replace(/^@/, "") };
}

export async function saveGmailPayConfig(config: GmailPayConfig): Promise<void> {
  await writeJsonFile(GMAIL_PAY_PATHS.config, {
    chatTarget: config.chatTarget.trim().replace(/^@/, ""),
  });
}

export async function loadGmailPayProcessedIds(): Promise<Set<number>> {
  const ids = await readJsonFile<number[]>(GMAIL_PAY_PATHS.processedIds, []);
  return new Set(ids.filter(id => Number.isFinite(id)));
}

export async function appendGmailPayProcessedIds(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const current = await loadGmailPayProcessedIds();
  for (const id of ids) current.add(id);
  await writeJsonFile(GMAIL_PAY_PATHS.processedIds, [...current].sort((a, b) => a - b));
}

export async function clearGmailPayProcessedIds(): Promise<void> {
  await writeJsonFile(GMAIL_PAY_PATHS.processedIds, []);
}

export async function loadSavedEmails(): Promise<Set<string>> {
  const emails = await readJsonFile<string[]>(GMAIL_PAY_PATHS.savedEmails, []);
  return new Set(emails.map(e => e.toLowerCase()).filter(Boolean));
}

export async function appendSavedEmails(emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const current = await loadSavedEmails();
  for (const e of emails) current.add(e.toLowerCase());
  await writeJsonFile(GMAIL_PAY_PATHS.savedEmails, [...current].sort());
}

export async function clearSavedEmails(): Promise<void> {
  await writeJsonFile(GMAIL_PAY_PATHS.savedEmails, []);
}

export async function gmailPayExcelExists(): Promise<boolean> {
  return readFile(GMAIL_PAY_PATHS.excel).then(() => true).catch(() => false);
}
