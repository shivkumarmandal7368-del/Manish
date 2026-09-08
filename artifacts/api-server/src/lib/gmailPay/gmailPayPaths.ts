import path from "node:path";
import { fileURLToPath } from "node:url";
import { getTenantContext } from "../auth/tenantContext.js";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const GMAIL_PAY_BASE_DIR = process.env.GMAIL_PAY_DATA_DIR
  ?? path.join(API_SERVER_ROOT, "data", "gmail-pay");

/** Per-user Gmail Pay data root (multi-tenant). */
export function getGmailPayDataDir(): string {
  const ctx = getTenantContext();
  if (ctx?.userId) {
    return path.join(GMAIL_PAY_BASE_DIR, "users", ctx.userId);
  }
  return GMAIL_PAY_BASE_DIR;
}

export function getGmailPayConfigPath(): string {
  return path.join(getGmailPayDataDir(), "config.json");
}

export function getGmailPayAccountsRegistryPath(): string {
  return path.join(getGmailPayDataDir(), "accounts.json");
}

export function gmailPayAccountDir(accountId: string): string {
  return path.join(getGmailPayDataDir(), "accounts", accountId);
}

export function gmailPayAccountPaths(accountId: string) {
  const dir = gmailPayAccountDir(accountId);
  return {
    session: path.join(dir, "session.txt"),
    authState: path.join(dir, "auth_state.json"),
    processedIds: path.join(dir, "processed_ids.json"),
    savedEmails: path.join(dir, "saved_emails.json"),
    excel: path.join(dir, "export.xlsx"),
  } as const;
}

export function phoneToAccountId(phone: string): string {
  return phone.replace(/\D/g, "");
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length >= 4) return `••••${digits.slice(-4)}`;
  return phone;
}

/** @deprecated use getGmailPayDataDir() */
export const GMAIL_PAY_DATA_DIR = GMAIL_PAY_BASE_DIR;

/** @deprecated use getGmailPayConfigPath() */
export const GMAIL_PAY_PATHS = {
  get config() {
    return getGmailPayConfigPath();
  },
  get accountsRegistry() {
    return getGmailPayAccountsRegistryPath();
  },
};
