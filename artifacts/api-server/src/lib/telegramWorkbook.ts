import { readFile, writeFile, mkdir } from "node:fs/promises";
import * as XLSX from "xlsx";
import { TELEGRAM_DATA_DIR, TELEGRAM_PATHS } from "./telegramPaths.js";

export const SHEET_TELEGRAM = "Telegram";
export const SHEET_LIVE = "Live";
export const SHEET_INVALID = "Invalid";

export const CRED_HEADERS = ["Gmail", "Pass", "2FA Secret"] as const;
export const SMTP_DETAIL_HEADERS = ["Gmail", "Pass", "2FA Secret", "Reason"] as const;

export type TelegramWorkbookData = {
  telegram: string[][];
  live: string[][];
  invalid: string[][];
};

async function ensureDir(): Promise<void> {
  await mkdir(TELEGRAM_DATA_DIR, { recursive: true });
}

function sheetRows(sheet: XLSX.WorkSheet | undefined): string[][] {
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
  if (rows.length <= 1) return [];
  return rows.slice(1).map(row => row.map(cell => String(cell ?? "")));
}

function readSheetByName(workbook: XLSX.WorkBook, name: string): string[][] {
  const sheet = workbook.Sheets[name];
  return sheetRows(sheet);
}

export async function readTelegramWorkbook(): Promise<TelegramWorkbookData> {
  try {
    const buf = await readFile(TELEGRAM_PATHS.excel);
    const workbook = XLSX.read(buf, { type: "buffer" });
    return {
      telegram: readSheetByName(workbook, SHEET_TELEGRAM),
      live: readSheetByName(workbook, SHEET_LIVE),
      invalid: readSheetByName(workbook, SHEET_INVALID),
    };
  } catch {
    return { telegram: [], live: [], invalid: [] };
  }
}

export async function writeTelegramWorkbook(data: TelegramWorkbookData): Promise<void> {
  await ensureDir();
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([CRED_HEADERS, ...data.telegram]),
    SHEET_TELEGRAM,
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([SMTP_DETAIL_HEADERS, ...data.live]),
    SHEET_LIVE,
  );
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([SMTP_DETAIL_HEADERS, ...data.invalid]),
    SHEET_INVALID,
  );
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(TELEGRAM_PATHS.excel, out);
}

export async function readExcelBuffer(): Promise<Buffer> {
  try {
    return await readFile(TELEGRAM_PATHS.excel);
  } catch {
    await writeTelegramWorkbook({ telegram: [], live: [], invalid: [] });
    return readFile(TELEGRAM_PATHS.excel);
  }
}
