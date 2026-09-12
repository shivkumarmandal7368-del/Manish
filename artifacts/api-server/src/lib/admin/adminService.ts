import { listUsers } from "../auth/userStore.js";
import { runWithTenantAsync } from "../auth/tenantContext.js";
import { listGmailPayAccounts } from "../gmailPay/gmailPayAccountStore.js";
import { readAllGmailPayRows } from "../gmailPay/gmailPayExcel.js";
import { loadLiveSaveEnabled } from "../gmailPay/gmailPayStore.js";
import { isAccountLoggedIn } from "../gmailPay/gmailPayAccountStore.js";
import { listAdminArchiveRows } from "./adminArchive.js";

export type AdminUserSummary = {
  id: string;
  name: string;
  username: string;
  role: "user" | "admin";
  createdAt: string;
  telegramAccountCount: number;
  loggedInTelegramCount: number;
  savedRowCount: number;
  liveSaveEnabled: boolean;
  telegramAccounts: Array<{ id: string; label: string; rowCount: number }>;
};

export type AdminSavedRow = {
  userId: string;
  userName: string;
  username: string;
  telegramAccountId: string;
  telegramLabel: string;
  email: string;
  password: string;
  twoFa: string;
  savedAt: string;
};

export type AdminTelegramExcelSheet = {
  telegramAccountId: string;
  telegramLabel: string;
  headers: ["Gmail", "Pass", "2FA Secret", "Saved At"];
  rows: Array<{ email: string; password: string; twoFa: string; savedAt: string }>;
};

export type AdminUserExcelSheets = {
  userId: string;
  name: string;
  username: string;
  role: "user" | "admin";
  liveSaveEnabled: boolean;
  telegramSheets: AdminTelegramExcelSheet[];
};

export async function getAdminUserSummaries(): Promise<AdminUserSummary[]> {
  const users = await listUsers();
  const summaries: AdminUserSummary[] = [];

  for (const user of users) {
    const summary = await runWithTenantAsync(
      { userId: user.id, role: user.role },
      async () => {
        const accounts = await listGmailPayAccounts();
        let loggedInTelegramCount = 0;
        let savedRowCount = 0;
        const telegramAccounts: AdminUserSummary["telegramAccounts"] = [];
        for (const account of accounts) {
          const accountRows = await readAllGmailPayRows(account.id);
          if (await isAccountLoggedIn(account.id)) loggedInTelegramCount++;
          savedRowCount += accountRows.length;
          telegramAccounts.push({
            id: account.id,
            label: account.label,
            rowCount: accountRows.length,
          });
        }
        return {
          id: user.id,
          name: user.name,
          username: user.username,
          role: user.role,
          createdAt: user.createdAt,
          telegramAccountCount: accounts.length,
          loggedInTelegramCount,
          savedRowCount,
          liveSaveEnabled: await loadLiveSaveEnabled(),
          telegramAccounts,
        };
      },
    );
    summaries.push(summary);
  }

  return summaries.sort((a, b) => a.name.localeCompare(b.name));
}

/** Permanent admin archive — user reset se delete nahi hota */
export async function getAllAdminSavedRows(): Promise<AdminSavedRow[]> {
  const archiveRows = await listAdminArchiveRows();
  return archiveRows.map(r => ({
    userId: r.userId,
    userName: r.userName,
    username: r.username,
    telegramAccountId: r.telegramAccountId,
    telegramLabel: r.telegramLabel,
    email: r.email,
    password: r.password,
    twoFa: r.twoFa,
    savedAt: r.savedAt,
  }));
}

const EXCEL_HEADERS: AdminTelegramExcelSheet["headers"] = ["Gmail", "Pass", "2FA Secret", "Saved At"];

/** Har user ke liye Telegram-wise Excel sheets — admin panel display ke liye */
export async function getAdminUserExcelSheets(): Promise<AdminUserExcelSheets[]> {
  const users = await listUsers();
  const archiveRows = await listAdminArchiveRows();
  const sheetsByUser = new Map<string, AdminUserExcelSheets>();

  for (const user of users) {
    if (user.role === "admin") continue;

    const summary = await runWithTenantAsync(
      { userId: user.id, role: user.role },
      async () => {
        const accounts = await listGmailPayAccounts();
        return {
          liveSaveEnabled: await loadLiveSaveEnabled(),
          accounts,
        };
      },
    );

    const telegramSheets: AdminTelegramExcelSheet[] = [];
    const archiveForUser = archiveRows.filter(r => r.userId === user.id);
    const accountIds = new Set<string>();

    for (const account of summary.accounts) {
      accountIds.add(account.id);
      const rows = archiveForUser
        .filter(r => r.telegramAccountId === account.id)
        .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
        .map(r => ({
          email: r.email,
          password: r.password,
          twoFa: r.twoFa,
          savedAt: r.savedAt,
        }));
      telegramSheets.push({
        telegramAccountId: account.id,
        telegramLabel: account.label,
        headers: EXCEL_HEADERS,
        rows,
      });
    }

    for (const row of archiveForUser) {
      if (accountIds.has(row.telegramAccountId)) continue;
      accountIds.add(row.telegramAccountId);
      telegramSheets.push({
        telegramAccountId: row.telegramAccountId,
        telegramLabel: row.telegramLabel,
        headers: EXCEL_HEADERS,
        rows: archiveForUser
          .filter(r => r.telegramAccountId === row.telegramAccountId)
          .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
          .map(r => ({
            email: r.email,
            password: r.password,
            twoFa: r.twoFa,
            savedAt: r.savedAt,
          })),
      });
    }

    sheetsByUser.set(user.id, {
      userId: user.id,
      name: user.name,
      username: user.username,
      role: user.role,
      liveSaveEnabled: summary.liveSaveEnabled,
      telegramSheets,
    });
  }

  return [...sheetsByUser.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function getAdminUsersPublic() {
  return listUsers().then(users => users.map(u => ({
    id: u.id,
    name: u.name,
    username: u.username,
    role: u.role,
    createdAt: u.createdAt,
  })));
}
