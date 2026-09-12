import { mkdir, readFile, writeFile } from "node:fs/promises";
import { getGmailPayConfigPath, getGmailPayDataDir } from "./gmailPayPaths.js";

export type GmailPayConfig = {
  chatTarget: string;
  liveSaveEnabled?: boolean;
};

async function ensureDir(): Promise<void> {
  await mkdir(getGmailPayDataDir(), { recursive: true });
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
  const data = await readJsonFile<Partial<GmailPayConfig> | null>(getGmailPayConfigPath(), null);
  if (!data?.chatTarget) return null;
  return {
    chatTarget: String(data.chatTarget).trim().replace(/^@/, ""),
    liveSaveEnabled: Boolean(data.liveSaveEnabled),
  };
}

export async function saveGmailPayConfig(config: GmailPayConfig): Promise<void> {
  const existing = await readJsonFile<Partial<GmailPayConfig> | null>(getGmailPayConfigPath(), null);
  await writeJsonFile(getGmailPayConfigPath(), {
    chatTarget: config.chatTarget.trim().replace(/^@/, ""),
    liveSaveEnabled: config.liveSaveEnabled ?? existing?.liveSaveEnabled ?? false,
  });
}

export async function loadLiveSaveEnabled(): Promise<boolean> {
  const config = await loadGmailPayConfig();
  return Boolean(config?.liveSaveEnabled);
}

export async function setLiveSaveEnabled(enabled: boolean): Promise<void> {
  const existing = await loadGmailPayConfig();
  await saveGmailPayConfig({
    chatTarget: existing?.chatTarget ?? "Gmailpaybot",
    liveSaveEnabled: enabled,
  });
}
