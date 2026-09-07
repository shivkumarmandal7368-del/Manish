import { safeDisconnect } from "../telegramErrors.js";
import { toMessageItems } from "../telegramMessageParser.js";
import { GMAIL_PAY_BOT_USERNAME } from "./gmailPayConstants.js";
import {
  appendAccountProcessedIds,
  appendAccountSavedEmails,
  clearAccountProcessedIds,
  clearAccountSavedEmails,
  getActiveAccountId,
  isAccountLoggedIn,
  listGmailPayAccounts,
  loadAccountProcessedIds,
  loadAccountSavedEmails,
  setActiveAccountId,
  accountExcelExists,
} from "./gmailPayAccountStore.js";
import { buildGmailPayClient } from "./gmailPayAuthService.js";
import { appendGmailPayRows, clearGmailPayExcel, readGmailPayPreview, readGmailPayExcelBuffer } from "./gmailPayExcel.js";
import { parseGmailPayCompletions } from "./gmailPayParser.js";
import { GMAIL_PAY_PARSER_VERSION } from "./gmailPayParserVersion.js";
import { loadGmailPayConfig, saveGmailPayConfig, type GmailPayConfig } from "./gmailPayStore.js";

const POLL_MESSAGE_LIMIT = 500;

export async function ensureGmailPaySetup(): Promise<{ chatTarget: string }> {
  await saveGmailPayConfig({ chatTarget: GMAIL_PAY_BOT_USERNAME });
  return { chatTarget: GMAIL_PAY_BOT_USERNAME };
}

async function requireActiveAccountId(): Promise<string> {
  const activeId = await getActiveAccountId();
  if (!activeId) throw new Error("Pehle Telegram account login karo (Gmail Pay section)");
  if (!(await isAccountLoggedIn(activeId))) {
    throw new Error("Active Telegram account logged out hai — dubara login karo");
  }
  return activeId;
}

export async function getGmailPayStatus() {
  await ensureGmailPaySetup();
  const gpConfig = await loadGmailPayConfig();
  const accounts = await listGmailPayAccounts();
  const activeAccountId = await getActiveAccountId();

  const accountStatuses = await Promise.all(
    accounts.map(async (account) => {
      const loggedIn = await isAccountLoggedIn(account.id);
      let excelRowCount = 0;
      if (await accountExcelExists(account.id)) {
        excelRowCount = (await readGmailPayPreview(account.id, 1)).total;
      }
      return {
        id: account.id,
        phone: account.phone,
        label: account.label,
        loggedIn,
        excelRowCount,
        isActive: account.id === activeAccountId,
      };
    }),
  );

  let preview = { total: 0, rows: [] as string[][] };
  let processedCount = 0;
  let activeLoggedIn = false;

  if (activeAccountId) {
    activeLoggedIn = await isAccountLoggedIn(activeAccountId);
    if (await accountExcelExists(activeAccountId)) {
      preview = await readGmailPayPreview(activeAccountId, 8);
    }
    processedCount = (await loadAccountProcessedIds(activeAccountId)).size;
  }

  return {
    parserVersion: GMAIL_PAY_PARSER_VERSION,
    configured: Boolean(gpConfig?.chatTarget),
    chatTarget: gpConfig?.chatTarget ?? GMAIL_PAY_BOT_USERNAME,
    botUsername: GMAIL_PAY_BOT_USERNAME,
    activeAccountId,
    activeLoggedIn,
    telegramReady: activeLoggedIn,
    accounts: accountStatuses,
    excelRowCount: preview.total,
    processedMessageCount: processedCount,
    recentRows: preview.rows,
  };
}

export async function switchGmailPayAccount(accountId: string): Promise<void> {
  const accounts = await listGmailPayAccounts();
  if (!accounts.some(a => a.id === accountId)) {
    throw new Error("Ye Telegram account saved nahi hai");
  }
  if (!(await isAccountLoggedIn(accountId))) {
    throw new Error("Is account ka login pending hai — pehle login complete karo");
  }
  await setActiveAccountId(accountId);
}

export async function pollGmailPayAndSave(): Promise<{
  appended: number;
  parsed: number;
  scanned: number;
  excelRowCount: number;
  parserVersion: number;
  accountId: string;
}> {
  const gpConfig = await loadGmailPayConfig();
  if (!gpConfig?.chatTarget) throw new Error("Gmail Pay bot setup missing");

  const accountId = await requireActiveAccountId();
  const client = await buildGmailPayClient(accountId);

  try {
    const entity = await client.getEntity(gpConfig.chatTarget);
    const messages: Awaited<ReturnType<typeof client.getMessages>> = [];
    let offsetId: number | undefined;
    const batchSize = 100;

    while (messages.length < POLL_MESSAGE_LIMIT) {
      const batch = await client.getMessages(entity, {
        limit: Math.min(batchSize, POLL_MESSAGE_LIMIT - messages.length),
        ...(offsetId ? { offsetId } : {}),
      });
      if (!batch.length) break;
      messages.push(...batch);
      const oldest = batch[batch.length - 1];
      if (!oldest?.id || batch.length < batchSize) break;
      offsetId = oldest.id;
    }

    const me = await client.getMe();
    const items = toMessageItems(messages, { myUserId: me.id?.toString() ?? "" });
    const processedIds = await loadAccountProcessedIds(accountId);
    const savedEmails = await loadAccountSavedEmails(accountId);

    const parsedRows = parseGmailPayCompletions(items, processedIds, savedEmails);
    const now = new Date().toISOString();
    const appended = await appendGmailPayRows(
      accountId,
      parsedRows.map(r => ({
        email: r.email,
        password: r.password,
        twoFa: r.twoFa,
        appPassword: r.appPassword,
        messageIds: r.messageIds,
        savedAt: now,
      })),
    );

    if (parsedRows.length > 0) {
      await appendAccountProcessedIds(accountId, parsedRows.flatMap(r => r.messageIds));
      await appendAccountSavedEmails(accountId, parsedRows.map(r => r.email));
    }

    const preview = await readGmailPayPreview(accountId, 1);

    return {
      appended,
      parsed: parsedRows.length,
      scanned: messages.length,
      excelRowCount: preview.total,
      parserVersion: GMAIL_PAY_PARSER_VERSION,
      accountId,
    };
  } finally {
    await safeDisconnect(client);
  }
}

export async function resetGmailPaySave(accountId?: string): Promise<void> {
  const targetId = accountId ?? await requireActiveAccountId();
  await clearGmailPayExcel(targetId);
  await clearAccountProcessedIds(targetId);
  await clearAccountSavedEmails(targetId);
}

export async function getGmailPayExcelForAccount(accountId: string): Promise<Buffer> {
  if (!(await accountExcelExists(accountId))) {
    throw new Error("Excel abhi nahi bani");
  }
  return readGmailPayExcelBuffer(accountId);
}

export type { GmailPayConfig };
