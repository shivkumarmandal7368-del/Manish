import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import * as XLSX from "xlsx";
import { GMAIL_PAY_DATA_DIR, GMAIL_PAY_PATHS } from "./gmailPayPaths.js";

export type GmailPayRow = {
  email: string;
  password: string;
  twoFa?: string;
  appPassword: string;
  messageIds: number[];
  savedAt: string;
};

const HEADERS = ["Gmail", "Pass", "2FA Secret", "App Password", "Saved At"];

async function ensureDir(): Promise<void> {
  await mkdir(GMAIL_PAY_DATA_DIR, { recursive: true });
}

async function readExistingRows(): Promise<string[][]> {
  try {
    const buf = await readFile(GMAIL_PAY_PATHS.excel);
    const workbook = XLSX.read(buf, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    if (!sheet) return [];
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
    if (rows.length <= 1) return [];
    return rows.slice(1).map(row => [
      String(row[0] ?? ""),
      String(row[1] ?? ""),
      String(row[2] ?? ""),
      String(row[3] ?? ""),
      String(row[4] ?? ""),
    ]);
  } catch {
    return [];
  }
}

export async function readGmailPayPreview(limit = 20): Promise<{ total: number; rows: string[][] }> {
  const existing = await readExistingRows();
  return {
    total: existing.length,
    rows: existing.slice(-limit),
  };
}

export async function appendGmailPayRows(newRows: GmailPayRow[]): Promise<number> {
  if (newRows.length === 0) return 0;
  await ensureDir();

  const existing = await readExistingRows();
  const existingEmails = new Set(existing.map(r => String(r[0] ?? "").toLowerCase()).filter(Boolean));

  const uniqueNew = newRows.filter(r => !existingEmails.has(r.email.toLowerCase()));
  if (uniqueNew.length === 0) return 0;

  const appended = uniqueNew.map(r => [
    r.email,
    r.password,
    r.twoFa ?? "",
    r.appPassword,
    r.savedAt,
  ]);
  const allRows = [...existing, ...appended];

  const worksheet = XLSX.utils.aoa_to_sheet([HEADERS, ...allRows]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "GmailPay");
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(GMAIL_PAY_PATHS.excel, out);

  return appended.length;
}

export async function readGmailPayExcelBuffer(): Promise<Buffer> {
  return readFile(GMAIL_PAY_PATHS.excel);
}

export async function clearGmailPayExcel(): Promise<void> {
  try {
    await unlink(GMAIL_PAY_PATHS.excel);
  } catch {
    // ignore
  }
}
