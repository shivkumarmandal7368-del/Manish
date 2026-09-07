import path from "node:path";
import { fileURLToPath } from "node:url";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const GMAIL_PAY_DATA_DIR = process.env.GMAIL_PAY_DATA_DIR
  ?? path.join(API_SERVER_ROOT, "data", "gmail-pay");

export const GMAIL_PAY_PATHS = {
  config: path.join(GMAIL_PAY_DATA_DIR, "config.json"),
  accountsRegistry: path.join(GMAIL_PAY_DATA_DIR, "accounts.json"),
} as const;

export function gmailPayAccountDir(accountId: string): string {
  return path.join(GMAIL_PAY_DATA_DIR, "accounts", accountId);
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
