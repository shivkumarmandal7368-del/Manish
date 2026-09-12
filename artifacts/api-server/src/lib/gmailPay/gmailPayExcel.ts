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

/** Poori excel — admin panel ke liye (limit nahi) */
export async function readAllGmailPayRows(accountId: string): Promise<string[][]> {
  return readExistingRows(accountId);
}

export async function upsertGmailPayRows(accountId: string, newRows: GmailPayRow[]): Promise<number> {
  if (newRows.length === 0) return 0;
  await ensureAccountDir(accountId);

  const existing = await readExistingRows(accountId);
  const byEmail = new Map<string, string[]>();
  for (const row of existing) {
    const email = String(row[0] ?? "").toLowerCase();
    if (email) byEmail.set(email, row);
  }

  let changed = 0;
  for (const row of newRows) {
    const key = row.email.toLowerCase();
    const prev = byEmail.get(key);
    const mergedTwoFa = row.twoFa || (prev?.[2] ?? "");
    const mergedPass = row.password || (prev?.[1] ?? "");
    const next = [row.email, mergedPass, mergedTwoFa, row.savedAt];
    if (!prev || prev[1] !== next[1] || prev[2] !== next[2]) {
      changed++;
    }
    byEmail.set(key, next);
  }

  if (changed === 0) return 0;

  const allRows = [...byEmail.values()];
  const worksheet = XLSX.utils.aoa_to_sheet([HEADERS, ...allRows]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "GmailPay");
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  await writeFile(gmailPayAccountPaths(accountId).excel, out);

  if (changed > 0) {
    try {
      const { requireTenantUserId } = await import("../auth/tenantContext.js");
      const { listGmailPayAccounts } = await import("./gmailPayAccountStore.js");
      const { upsertAdminArchiveRows } = await import("../admin/adminArchive.js");
      const userId = requireTenantUserId();
      const accounts = await listGmailPayAccounts();
      const account = accounts.find(a => a.id === accountId);
      const allRows = [...byEmail.values()];
      await upsertAdminArchiveRows({
        userId,
        telegramAccountId: accountId,
        telegramLabel: account?.label ?? accountId,
        rows: allRows.map(r => ({
          email: String(r[0] ?? ""),
          password: String(r[1] ?? ""),
          twoFa: String(r[2] ?? ""),
          savedAt: String(r[3] ?? ""),
        })),
      });
    } catch {
      // single-tenant / legacy — archive optional
    }
  }

  return changed;
}

/** @deprecated use upsertGmailPayRows */
export async function appendGmailPayRows(accountId: string, newRows: GmailPayRow[]): Promise<number> {
  return upsertGmailPayRows(accountId, newRows);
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
