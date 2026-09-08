import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  getGmailPayAccountsRegistryPath,
  getGmailPayDataDir,
  gmailPayAccountDir,
  gmailPayAccountPaths,
  maskPhone,
  phoneToAccountId,
} from "./gmailPayPaths.js";

export type GmailPayAuthStep =
  | "needs_code"
  | "needs_password"
  | "ready";

export type GmailPayAuthState = {
  step: GmailPayAuthStep | "needs_phone";
  phone?: string;
  phoneCodeHash?: string;
  lastError?: string;
};

export type GmailPayAccountRecord = {
  id: string;
  phone: string;
  label: string;
  addedAt: string;
};

type AccountsRegistry = {
  activeAccountId: string | null;
  pendingLoginAccountId: string | null;
  accounts: GmailPayAccountRecord[];
};

async function ensureDataDir(): Promise<void> {
  await mkdir(getGmailPayDataDir(), { recursive: true });
}

async function ensureAccountDir(accountId: string): Promise<void> {
  await mkdir(gmailPayAccountDir(accountId), { recursive: true });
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

async function loadRegistry(): Promise<AccountsRegistry> {
  return readJsonFile<AccountsRegistry>(getGmailPayAccountsRegistryPath(), {
    activeAccountId: null,
    pendingLoginAccountId: null,
    accounts: [],
  });
}

async function saveRegistry(registry: AccountsRegistry): Promise<void> {
  await writeJsonFile(getGmailPayAccountsRegistryPath(), registry);
}

export async function listGmailPayAccounts(): Promise<GmailPayAccountRecord[]> {
  const registry = await loadRegistry();
  return registry.accounts;
}

export async function getActiveAccountId(): Promise<string | null> {
  const registry = await loadRegistry();
  return registry.activeAccountId;
}

export async function getPendingLoginAccountId(): Promise<string | null> {
  const registry = await loadRegistry();
  return registry.pendingLoginAccountId;
}

export async function setActiveAccountId(accountId: string | null): Promise<void> {
  const registry = await loadRegistry();
  registry.activeAccountId = accountId;
  await saveRegistry(registry);
}

export async function setPendingLoginAccountId(accountId: string | null): Promise<void> {
  const registry = await loadRegistry();
  registry.pendingLoginAccountId = accountId;
  await saveRegistry(registry);
}

export async function upsertGmailPayAccount(phone: string): Promise<GmailPayAccountRecord> {
  const id = phoneToAccountId(phone);
  if (!id) throw new Error("Valid phone number chahiye");
  await ensureAccountDir(id);

  const registry = await loadRegistry();
  let account = registry.accounts.find(a => a.id === id);
  if (!account) {
    account = {
      id,
      phone,
      label: maskPhone(phone),
      addedAt: new Date().toISOString(),
    };
    registry.accounts.push(account);
  } else {
    account.phone = phone;
    account.label = maskPhone(phone);
  }
  registry.pendingLoginAccountId = id;
  await saveRegistry(registry);
  return account;
}

export async function markAccountLoginComplete(accountId: string): Promise<void> {
  const registry = await loadRegistry();
  registry.activeAccountId = accountId;
  registry.pendingLoginAccountId = null;
  await saveRegistry(registry);
}

export async function removeGmailPayAccount(accountId: string): Promise<void> {
  const registry = await loadRegistry();
  registry.accounts = registry.accounts.filter(a => a.id !== accountId);
  if (registry.activeAccountId === accountId) registry.activeAccountId = registry.accounts[0]?.id ?? null;
  if (registry.pendingLoginAccountId === accountId) registry.pendingLoginAccountId = null;
  await saveRegistry(registry);
}

export async function loadAccountSession(accountId: string): Promise<string> {
  try {
    return (await readFile(gmailPayAccountPaths(accountId).session, "utf8")).trim();
  } catch {
    return "";
  }
}

export async function saveAccountSession(accountId: string, session: string): Promise<void> {
  await ensureAccountDir(accountId);
  await writeFile(gmailPayAccountPaths(accountId).session, session, "utf8");
}

export async function clearAccountSession(accountId: string): Promise<void> {
  try {
    await writeFile(gmailPayAccountPaths(accountId).session, "", "utf8");
  } catch {
    // ignore
  }
}

export async function loadAccountAuthState(accountId: string): Promise<GmailPayAuthState> {
  return readJsonFile<GmailPayAuthState>(gmailPayAccountPaths(accountId).authState, { step: "needs_phone" });
}

export async function saveAccountAuthState(accountId: string, state: GmailPayAuthState): Promise<void> {
  await ensureAccountDir(accountId);
  await writeJsonFile(gmailPayAccountPaths(accountId).authState, state);
}

export async function isAccountLoggedIn(accountId: string): Promise<boolean> {
  const auth = await loadAccountAuthState(accountId);
  const session = await loadAccountSession(accountId);
  return auth.step === "ready" && session.length > 0;
}

export async function loadAccountProcessedIds(accountId: string): Promise<Set<number>> {
  const ids = await readJsonFile<number[]>(gmailPayAccountPaths(accountId).processedIds, []);
  return new Set(ids.filter(id => Number.isFinite(id)));
}

export async function appendAccountProcessedIds(accountId: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const current = await loadAccountProcessedIds(accountId);
  for (const id of ids) current.add(id);
  await ensureAccountDir(accountId);
  await writeJsonFile(gmailPayAccountPaths(accountId).processedIds, [...current].sort((a, b) => a - b));
}

export async function clearAccountProcessedIds(accountId: string): Promise<void> {
  await ensureAccountDir(accountId);
  await writeJsonFile(gmailPayAccountPaths(accountId).processedIds, []);
}

export async function loadAccountSavedEmails(accountId: string): Promise<Set<string>> {
  const emails = await readJsonFile<string[]>(gmailPayAccountPaths(accountId).savedEmails, []);
  return new Set(emails.map(e => e.toLowerCase()).filter(Boolean));
}

export async function appendAccountSavedEmails(accountId: string, emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const current = await loadAccountSavedEmails(accountId);
  for (const e of emails) current.add(e.toLowerCase());
  await ensureAccountDir(accountId);
  await writeJsonFile(gmailPayAccountPaths(accountId).savedEmails, [...current].sort());
}

export async function clearAccountSavedEmails(accountId: string): Promise<void> {
  await ensureAccountDir(accountId);
  await writeJsonFile(gmailPayAccountPaths(accountId).savedEmails, []);
}

export async function accountExcelExists(accountId: string): Promise<boolean> {
  return readFile(gmailPayAccountPaths(accountId).excel).then(() => true).catch(() => false);
}
