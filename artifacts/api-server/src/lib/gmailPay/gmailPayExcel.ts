import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import * as XLSX from "xlsx";
import { gmailPayAccountDir, gmailPayAccountPaths } from "./gmailPayPaths.js";

export type GmailPayRow = {
  email: string;
  password: string;
  twoFa: string;
  messageIds: number[];
  savedAt: string;
};

const HEADERS = ["Gmail", "Pass", "2FA Secret", "Saved At"];

async function ensureAccountDir(accountId: string): Promise<void> {
  await mkdir(gmailPayAccountDir(accountId), { recursive: true });
}

async function readExistingRows(accountId: string): Promise<string[][]> {
  try {
    const buf = await readFile(gmailPayAccountPaths(accountId).excel);
    const workbook = XLSX.read(buf, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
    if (!sheet) return [];
    const rows = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, defval: "" });
    if (rows.length <= 1) return [];
    return rows.slice(1).map(row => {
      if (row.length >= 5) {
        return [
          String(row[0] ?? ""),
          String(row[1] ?? ""),
          String(row[2] ?? ""),
          String(row[4] ?? ""),
        ];
      }
      return [
        String(row[0] ?? ""),
        String(row[1] ?? ""),
        String(row[2] ?? ""),
        String(row[3] ?? ""),
      ];
    });
  } catch {
    return [];
  }
}

export async function readGmailPayPreview(accountId: string, limit = 20): Promise<{ total: number; rows: string[][] }> {
  const existing = await readExistingRows(accountId);
  return {
    total: existing.length,
    rows: existing.slice(-limit),
  };
}

export async function appendGmailPayRows(accountId: string, newRows: GmailPayRow[]): Promise<number> {
  if (newRows.length === 0) return 0;
  await ensureAccountDir(accountId);

  const existing = await readExistingRows(accountId);
  const existingEmails = new Set(existing.map(r => String(r[0] ?? "").toLowerCase()).filter(Boolean));

  const uniqueNew = newRows.filter(r => !existingEmails.has(r.email.toLowerCase()));
  if (uniqueNew.length === 0) return 0;

  const appended = uniqueNew.map(r => [
    r.email,
    r.password,
    r.twoFa,
    r.savedAt,
  ]);
  const allRows = [...existing, ...appended];

  const worksheet = XLSX.utils.aoa_to_sheet([HEADERS, ...allRows]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "GmailPay");
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(gmailPayAccountPaths(accountId).excel, out);

  return appended.length;
}

export async function readGmailPayExcelBuffer(accountId: string): Promise<Buffer> {
  return readFile(gmailPayAccountPaths(accountId).excel);
}

export async function clearGmailPayExcel(accountId: string): Promise<void> {
  try {
    await unlink(gmailPayAccountPaths(accountId).excel);
  } catch {
    // ignore
  }
}
