import { listUsers, publicUser } from "../auth/userStore.js";
import { runWithTenantAsync } from "../auth/tenantContext.js";
import { listGmailPayAccounts } from "../gmailPay/gmailPayAccountStore.js";
import { readGmailPayPreview } from "../gmailPay/gmailPayExcel.js";
import { loadLiveSaveEnabled } from "../gmailPay/gmailPayStore.js";
import { isAccountLoggedIn } from "../gmailPay/gmailPayAccountStore.js";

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
        for (const account of accounts) {
          if (await isAccountLoggedIn(account.id)) loggedInTelegramCount++;
          savedRowCount += (await readGmailPayPreview(account.id, 1)).total;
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
        };
      },
    );
    summaries.push(summary);
  }

  return summaries.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getAllAdminSavedRows(limitPerAccount = 500): Promise<AdminSavedRow[]> {
  const users = await listUsers();
  const rows: AdminSavedRow[] = [];

  for (const user of users) {
    await runWithTenantAsync({ userId: user.id, role: user.role }, async () => {
      const accounts = await listGmailPayAccounts();
      for (const account of accounts) {
        const preview = await readGmailPayPreview(account.id, limitPerAccount);
        for (const row of preview.rows) {
          rows.push({
            userId: user.id,
            userName: user.name,
            username: user.username,
            telegramAccountId: account.id,
            telegramLabel: account.label,
            email: String(row[0] ?? ""),
            password: String(row[1] ?? ""),
            twoFa: String(row[2] ?? ""),
            savedAt: String(row[3] ?? ""),
          });
        }
      }
    });
  }

  return rows.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function getAdminUsersPublic() {
  return listUsers().then(users => users.map(publicUser));
}
