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

export async function appendRowsToExcel(newRows: TelegramExcelRow[]): Promise<number> {
  if (newRows.length === 0) return 0;
  await ensureDir();

  const existingEmails = await readExistingEmails();

  const uniqueNew = newRows.filter(r => !existingEmails.has(r.email.toLowerCase()));
  if (uniqueNew.length === 0) return 0;

  const existing = await readExistingRows();
  const appended = uniqueNew.map(r => [r.email, r.password, r.twoFa]);
  const allRows = [...existing, ...appended];

  const worksheet = XLSX.utils.aoa_to_sheet([HEADERS, ...allRows]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Telegram");
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(TELEGRAM_PATHS.excel, out);

  return appended.length;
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
