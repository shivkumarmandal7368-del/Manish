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
