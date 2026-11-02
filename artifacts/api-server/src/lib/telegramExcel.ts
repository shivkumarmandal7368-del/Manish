import { unlink } from "node:fs/promises";
import type { TelegramExcelRow } from "./telegramExcelTypes.js";
import {
  CRED_HEADERS,
  readExcelBuffer,
  readTelegramWorkbook,
  writeTelegramWorkbook,
} from "./telegramWorkbook.js";
import { TELEGRAM_PATHS } from "./telegramPaths.js";

export type { TelegramExcelRow } from "./telegramExcelTypes.js";
export { readExcelBuffer } from "./telegramWorkbook.js";

async function readTelegramCredentialRows(): Promise<string[][]> {
  const wb = await readTelegramWorkbook();
  return wb.telegram;
}

export async function readExistingEmails(): Promise<Set<string>> {
  const existing = await readTelegramCredentialRows();
  return new Set(
    existing.map(r => String(r[0] ?? "").toLowerCase()).filter(Boolean),
  );
}

/** In-memory Excel buffer — disk par sirf flush par likho (sync fast + accurate). */
export type TelegramExcelSession = {
  emailSet: Set<string>;
  dataRows: string[][];
  dirty: boolean;
};

export async function openTelegramExcelSession(): Promise<TelegramExcelSession> {
  const dataRows = await readTelegramCredentialRows();
  return {
    dataRows,
    emailSet: new Set(
      dataRows.map(r => String(r[0] ?? "").toLowerCase()).filter(Boolean),
    ),
    dirty: false,
  };
}

export function appendRowToExcelSession(
  session: TelegramExcelSession,
  row: TelegramExcelRow,
): boolean {
  const email = row.email.toLowerCase();
  if (!email || session.emailSet.has(email)) return false;
  session.emailSet.add(email);
  session.dataRows.push([row.email, row.password, row.twoFa]);
  session.dirty = true;
  return true;
}

export async function flushTelegramExcelSession(session: TelegramExcelSession): Promise<void> {
  if (!session.dirty) return;
  const wb = await readTelegramWorkbook();
  wb.telegram = session.dataRows;
  await writeTelegramWorkbook(wb);
  session.dirty = false;
}

export function excelSessionRowCount(session: TelegramExcelSession): number {
  return session.dataRows.length;
}

export async function appendRowsToExcel(newRows: TelegramExcelRow[]): Promise<number> {
  if (newRows.length === 0) return 0;
  const session = await openTelegramExcelSession();
  let added = 0;
  for (const row of newRows) {
    if (appendRowToExcelSession(session, row)) added += 1;
  }
  await flushTelegramExcelSession(session);
  return added;
}

export async function readExcelPreview(limit = 50): Promise<{ total: number; rows: string[][] }> {
  const existing = await readTelegramCredentialRows();
  return {
    total: existing.length,
    rows: existing.slice(-limit),
  };
}

/** Sirf Telegram credentials sheet — Live/Invalid cumulative rehte hain. */
export async function clearTelegramCredentialSheet(): Promise<void> {
  const wb = await readTelegramWorkbook();
  wb.telegram = [];
  await writeTelegramWorkbook(wb);
}

export async function clearExcelFile(): Promise<void> {
  try {
    await unlink(TELEGRAM_PATHS.excel);
  } catch {
    await clearTelegramCredentialSheet();
  }
}
