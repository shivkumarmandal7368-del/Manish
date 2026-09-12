import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getUserById } from "../auth/userStore.js";
import { listGmailPayAccounts } from "../gmailPay/gmailPayAccountStore.js";
import { readAllGmailPayRows } from "../gmailPay/gmailPayExcel.js";
import { runWithTenantAsync } from "../auth/tenantContext.js";
import { listUsers } from "../auth/userStore.js";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ADMIN_DATA_DIR = process.env.ADMIN_DATA_DIR ?? path.join(API_SERVER_ROOT, "data", "admin");
const ARCHIVE_FILE = path.join(ADMIN_DATA_DIR, "gmail_pay_archive.json");

export type AdminArchiveRow = {
  key: string;
  userId: string;
  userName: string;
  username: string;
  telegramAccountId: string;
  telegramLabel: string;
  email: string;
  password: string;
  twoFa: string;
  savedAt: string;
  archivedAt: string;
};

type ArchiveFile = {
  rows: AdminArchiveRow[];
};

function rowKey(userId: string, telegramAccountId: string, email: string): string {
  return `${userId}:${telegramAccountId}:${email.toLowerCase()}`;
}

async function ensureAdminDir(): Promise<void> {
  await mkdir(ADMIN_DATA_DIR, { recursive: true });
}

async function loadArchive(): Promise<ArchiveFile> {
  try {
    const raw = await readFile(ARCHIVE_FILE, "utf8");
    return JSON.parse(raw) as ArchiveFile;
  } catch {
    return { rows: [] };
  }
}

async function saveArchive(data: ArchiveFile): Promise<void> {
  await ensureAdminDir();
  await writeFile(ARCHIVE_FILE, JSON.stringify(data, null, 2), "utf8");
}

/** User excel se admin archive mein merge — purana data delete nahi hota */
export async function upsertAdminArchiveRows(input: {
  userId: string;
  telegramAccountId: string;
  telegramLabel: string;
  rows: Array<{ email: string; password: string; twoFa: string; savedAt: string }>;
}): Promise<void> {
  const user = await getUserById(input.userId);
  if (!user) return;

  const archive = await loadArchive();
  const byKey = new Map(archive.rows.map(r => [r.key, r]));
  const now = new Date().toISOString();

  for (const row of input.rows) {
    if (!row.email) continue;
    const key = rowKey(input.userId, input.telegramAccountId, row.email);
    byKey.set(key, {
      key,
      userId: input.userId,
      userName: user.name,
      username: user.username,
      telegramAccountId: input.telegramAccountId,
      telegramLabel: input.telegramLabel,
      email: row.email,
      password: row.password,
      twoFa: row.twoFa,
      savedAt: row.savedAt || now,
      archivedAt: now,
    });
  }

  archive.rows = [...byKey.values()];
  await saveArchive(archive);
}

/** Saare users ke live excel ko archive mein sync (pehle se saved data bhi aa jaye) */
export async function syncAllUsersExcelToAdminArchive(): Promise<void> {
  const users = await listUsers();
  for (const user of users) {
    await runWithTenantAsync({ userId: user.id, role: user.role }, async () => {
      const accounts = await listGmailPayAccounts();
      for (const account of accounts) {
        const rows = await readAllGmailPayRows(account.id);
        if (rows.length === 0) continue;
        await upsertAdminArchiveRows({
          userId: user.id,
          telegramAccountId: account.id,
          telegramLabel: account.label,
          rows: rows.map(r => ({
            email: String(r[0] ?? ""),
            password: String(r[1] ?? ""),
            twoFa: String(r[2] ?? ""),
            savedAt: String(r[3] ?? ""),
          })),
        });
      }
    });
  }
}

export async function listAdminArchiveRows(): Promise<AdminArchiveRow[]> {
  await syncAllUsersExcelToAdminArchive();
  const archive = await loadArchive();
  return archive.rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function buildAdminMasterExcelBuffer(): Promise<Buffer> {
  const rows = await listAdminArchiveRows();
  const XLSX = await import("xlsx");
  const sheetRows = [
    ["User Naam", "Username", "Telegram", "Gmail", "Pass", "2FA Secret", "Saved At"],
    ...rows.map(r => [
      r.userName,
      r.username,
      r.telegramLabel,
      r.email,
      r.password,
      r.twoFa,
      r.savedAt,
    ]),
  ];
  const worksheet = XLSX.utils.aoa_to_sheet(sheetRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "AllUsers");
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;
}

/** Ek user ke ek Telegram account ka Excel — wahi format jo user dashboard par hai */
export async function buildTelegramSheetExcelBuffer(
  userId: string,
  telegramAccountId: string,
): Promise<Buffer | null> {
  const rows = (await listAdminArchiveRows()).filter(
    r => r.userId === userId && r.telegramAccountId === telegramAccountId,
  );
  if (rows.length === 0) return null;

  const XLSX = await import("xlsx");
  const sheetRows = [
    ["Gmail", "Pass", "2FA Secret", "Saved At"],
    ...rows
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
      .map(r => [r.email, r.password, r.twoFa, r.savedAt]),
  ];
  const worksheet = XLSX.utils.aoa_to_sheet(sheetRows);
  const workbook = XLSX.utils.book_new();
  const safeName = rows[0]?.telegramLabel.replace(/[^\d+]/g, "").slice(-10) || telegramAccountId.slice(-6);
  XLSX.utils.book_append_sheet(workbook, worksheet, `TG${safeName}`.slice(0, 31));
  return XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;
}
