import { readFile, writeFile, mkdir } from "node:fs/promises";
import * as XLSX from "xlsx";
import { TELEGRAM_DATA_DIR, TELEGRAM_PATHS } from "./telegramPaths.js";

export const SHEET_TELEGRAM = "Telegram";
export const SHEET_SMTP_VALID = "Smtp Valid";
export const SHEET_SMTP_INVALID = "Smtp Invalid";
export const SHEET_TOTAL_VALID = "Total Valid";
export const SHEET_TOTAL_INVALID = "Total Invalid";

/** Older builds stored the cumulative ledger under these names. */
const LEGACY_LIVE = "Live";
const LEGACY_INVALID = "Invalid";

export const CRED_HEADERS = ["Gmail", "Pass", "2FA Secret"] as const;
export const SMTP_DETAIL_HEADERS = ["Gmail", "Pass", "2FA Secret", "Reason"] as const;

export type TelegramWorkbookData = {
  telegram: string[][];
  smtpValid: string[][];
  smtpInvalid: string[][];
  totalValid: string[][];
  totalInvalid: string[][];
};

export type ExcelPart =
  | "all"
  | "telegram"
  | "smtp-valid"
  | "smtp-invalid"
  | "total-valid"
  | "total-invalid";

const EMPTY: TelegramWorkbookData = {
  telegram: [],
  smtpValid: [],
  smtpInvalid: [],
  totalValid: [],
  totalInvalid: [],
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

function readNamed(workbook: XLSX.WorkBook, name: string, legacy?: string): string[][] {
  if (workbook.SheetNames.includes(name)) return sheetRows(workbook.Sheets[name]);
  if (legacy && workbook.SheetNames.includes(legacy)) return sheetRows(workbook.Sheets[legacy]);
  return [];
}

export async function readTelegramWorkbook(): Promise<TelegramWorkbookData> {
  try {
    const buf = await readFile(TELEGRAM_PATHS.excel);
    const workbook = XLSX.read(buf, { type: "buffer" });
    return {
      telegram: readNamed(workbook, SHEET_TELEGRAM),
      smtpValid: readNamed(workbook, SHEET_SMTP_VALID),
      smtpInvalid: readNamed(workbook, SHEET_SMTP_INVALID),
      totalValid: readNamed(workbook, SHEET_TOTAL_VALID, LEGACY_LIVE),
      totalInvalid: readNamed(workbook, SHEET_TOTAL_INVALID, LEGACY_INVALID),
    };
  } catch {
    return { ...EMPTY };
  }
}

function appendSheet(
  workbook: XLSX.WorkBook,
  name: string,
  headers: readonly string[],
  rows: string[][],
): void {
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([headers, ...rows]),
    name,
  );
}

export async function writeTelegramWorkbook(data: TelegramWorkbookData): Promise<void> {
  await ensureDir();
  const workbook = XLSX.utils.book_new();
  appendSheet(workbook, SHEET_TELEGRAM, CRED_HEADERS, data.telegram);
  appendSheet(workbook, SHEET_SMTP_VALID, SMTP_DETAIL_HEADERS, data.smtpValid);
  appendSheet(workbook, SHEET_SMTP_INVALID, SMTP_DETAIL_HEADERS, data.smtpInvalid);
  appendSheet(workbook, SHEET_TOTAL_VALID, SMTP_DETAIL_HEADERS, data.totalValid);
  appendSheet(workbook, SHEET_TOTAL_INVALID, SMTP_DETAIL_HEADERS, data.totalInvalid);
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(TELEGRAM_PATHS.excel, out);
}

function oneSheetBuffer(name: string, headers: readonly string[], rows: string[][]): Buffer {
  const workbook = XLSX.utils.book_new();
  appendSheet(workbook, name.slice(0, 31), headers, rows);
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;
}

export async function readExcelPart(part: ExcelPart = "all"): Promise<{ filename: string; buffer: Buffer }> {
  const data = await readTelegramWorkbook();
  if (part === "telegram") {
    return { filename: "telegram_download.xlsx", buffer: oneSheetBuffer(SHEET_TELEGRAM, CRED_HEADERS, data.telegram) };
  }
  if (part === "smtp-valid") {
    return { filename: "smtp_valid.xlsx", buffer: oneSheetBuffer(SHEET_SMTP_VALID, SMTP_DETAIL_HEADERS, data.smtpValid) };
  }
  if (part === "smtp-invalid") {
    return { filename: "smtp_invalid.xlsx", buffer: oneSheetBuffer(SHEET_SMTP_INVALID, SMTP_DETAIL_HEADERS, data.smtpInvalid) };
  }
  if (part === "total-valid") {
    return { filename: "total_valid.xlsx", buffer: oneSheetBuffer(SHEET_TOTAL_VALID, SMTP_DETAIL_HEADERS, data.totalValid) };
  }
  if (part === "total-invalid") {
    return { filename: "total_invalid.xlsx", buffer: oneSheetBuffer(SHEET_TOTAL_INVALID, SMTP_DETAIL_HEADERS, data.totalInvalid) };
  }

  await writeTelegramWorkbook(data);
  return { filename: "telegram_export.xlsx", buffer: await readFile(TELEGRAM_PATHS.excel) };
}

export async function readExcelBuffer(): Promise<Buffer> {
  return (await readExcelPart("all")).buffer;
}
