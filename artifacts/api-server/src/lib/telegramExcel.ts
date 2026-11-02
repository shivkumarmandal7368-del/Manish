import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import * as XLSX from "xlsx";
import { TELEGRAM_DATA_DIR, TELEGRAM_PATHS } from "./telegramPaths.js";

export type TelegramExcelRow = {
  email: string;
  password: string;
  twoFa: string;
  messageIds: number[];
};

const HEADERS = ["Gmail", "Pass", "2FA Secret"];

async function ensureDir(): Promise<void> {
  await mkdir(TELEGRAM_DATA_DIR, { recursive: true });
}

async function readExistingRows(): Promise<string[][]> {
  try {
    const buf = await readFile(TELEGRAM_PATHS.excel);
    const workbook = XLSX.read(buf, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    if (!sheet) return [];
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
    if (rows.length <= 1) return [];
    return rows.slice(1).map(row => [
      String(row[0] ?? ""),
      String(row[1] ?? ""),
      String(row[2] ?? ""),
    ]);
  } catch {
    return [];
  }
}

export async function readExistingEmails(): Promise<Set<string>> {
  const existing = await readExistingRows();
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
  const dataRows = await readExistingRows();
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
  await ensureDir();
  const worksheet = XLSX.utils.aoa_to_sheet([HEADERS, ...session.dataRows]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Telegram");
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(TELEGRAM_PATHS.excel, out);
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
  const existing = await readExistingRows();
  return {
    total: existing.length,
    rows: existing.slice(-limit),
  };
}

export async function readExcelBuffer(): Promise<Buffer> {
  return readFile(TELEGRAM_PATHS.excel);
}

export async function clearExcelFile(): Promise<void> {
  try {
    await unlink(TELEGRAM_PATHS.excel);
  } catch {
    // file may not exist
  }
}
