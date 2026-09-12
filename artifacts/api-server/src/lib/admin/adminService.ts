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

export async function getAdminUsersPublic() {
  return listUsers().then(users => users.map(u => ({
    id: u.id,
    name: u.name,
    username: u.username,
    role: u.role,
    createdAt: u.createdAt,
  })));
}
