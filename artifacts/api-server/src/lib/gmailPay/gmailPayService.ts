import { getTenantContext } from "../auth/tenantContext.js";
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
import type { TelegramClient } from "../telegramLoader.js";
import { buildGmailPayClient } from "./gmailPayAuthService.js";
import { upsertGmailPayRows, clearGmailPayExcel, readGmailPayPreview, readGmailPayExcelBuffer } from "./gmailPayExcel.js";
import { parseGmailPayTasks } from "./gmailPayParser.js";
import { GMAIL_PAY_PARSER_VERSION } from "./gmailPayParserVersion.js";
import { loadGmailPayConfig, loadLiveSaveEnabled, saveGmailPayConfig, type GmailPayConfig } from "./gmailPayStore.js";

const POLL_MESSAGE_LIMIT = 500;

const pollLocks = new Map<string, Promise<GmailPayAccountPollResult>>();

function pollLockKey(accountId: string): string {
  const ctx = getTenantContext();
  return ctx?.userId ? `${ctx.userId}:${accountId}` : accountId;
}

export type GmailPayAccountPollResult = {
  accountId: string;
  appended: number;
  parsed: number;
  scanned: number;
  excelRowCount: number;
  error?: string;
};

export async function ensureGmailPaySetup(): Promise<{ chatTarget: string }> {
  const existing = await loadGmailPayConfig();
  await saveGmailPayConfig({
    chatTarget: GMAIL_PAY_BOT_USERNAME,
    liveSaveEnabled: existing?.liveSaveEnabled ?? false,
  });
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

async function listLoggedInAccountIds(): Promise<string[]> {
  const accounts = await listGmailPayAccounts();
  const ids: string[] = [];
  for (const account of accounts) {
    if (await isAccountLoggedIn(account.id)) ids.push(account.id);
  }
  return ids;
}

export async function getGmailPayStatus() {
  await ensureGmailPaySetup();
  const gpConfig = await loadGmailPayConfig();
  const accounts = await listGmailPayAccounts();
  const activeAccountId = await getActiveAccountId();
  const liveSaveEnabled = await loadLiveSaveEnabled();
  const { getGmailPayLiveSaveRuntimeStatus } = await import("./gmailPayLiveSave.js");
  const liveSaveRuntime = getGmailPayLiveSaveRuntimeStatus();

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

  const loggedInCount = accountStatuses.filter(a => a.loggedIn).length;
  const totalExcelRows = accountStatuses.reduce((sum, a) => sum + a.excelRowCount, 0);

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
    liveSaveEnabled,
    instantListenerEnabled: liveSaveRuntime.instantListenerEnabled,
    instantListenerCount: liveSaveRuntime.instantListenerCount,
    backupPollIntervalSec: liveSaveRuntime.backupPollIntervalSec,
    loggedInCount,
    totalExcelRows,
    telegramReady: loggedInCount > 0,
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

export async function pollGmailPayAccount(
  accountId: string,
  opts?: { client?: TelegramClient },
): Promise<GmailPayAccountPollResult> {
  const lockKey = pollLockKey(accountId);
  const existing = pollLocks.get(lockKey);
  if (existing) return existing;

  const task = pollGmailPayAccountInner(accountId, opts);
  pollLocks.set(lockKey, task);
  try {
    return await task;
  } finally {
    if (pollLocks.get(lockKey) === task) pollLocks.delete(lockKey);
  }
}

async function pollGmailPayAccountInner(
  accountId: string,
  opts?: { client?: TelegramClient },
): Promise<GmailPayAccountPollResult> {
  const gpConfig = await loadGmailPayConfig();
  if (!gpConfig?.chatTarget) throw new Error("Gmail Pay bot setup missing");
  if (!(await isAccountLoggedIn(accountId))) {
    throw new Error(`Account ${accountId.slice(-4)} logged out hai`);
  }

  let client = opts?.client;
  let shouldDisconnect = false;

  if (!client) {
    if (await loadLiveSaveEnabled()) {
      const { getGmailPayPooledClient } = await import("./gmailPayInstantListener.js");
      client = getGmailPayPooledClient(accountId) ?? undefined;
    }
    if (!client) {
      client = await buildGmailPayClient(accountId);
      shouldDisconnect = true;
    }
  }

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

    const downloadImage = async (messageId: number): Promise<Buffer | null> => {
      try {
        const msg = messages.find(m => m.id === messageId);
        if (!msg) return null;
        const buf = await client.downloadMedia(msg, { workers: 1 });
        return buf ? Buffer.from(buf) : null;
      } catch {
        return null;
      }
    };

    const parsedRows = await parseGmailPayTasks(items, processedIds, savedEmails, downloadImage);
    const now = new Date().toISOString();
    const appended = await upsertGmailPayRows(
      accountId,
      parsedRows.map(r => ({
        email: r.email,
        password: r.password,
        twoFa: r.twoFa,
        messageIds: r.messageIds,
        savedAt: now,
      })),
    );

    if (parsedRows.length > 0) {
      await appendAccountProcessedIds(accountId, parsedRows.map(r => r.completionMessageId));
      await appendAccountSavedEmails(accountId, parsedRows.map(r => r.email));
    }

    const preview = await readGmailPayPreview(accountId, 1);

    return {
      accountId,
      appended,
      parsed: parsedRows.length,
      scanned: messages.length,
      excelRowCount: preview.total,
    };
  } finally {
    if (shouldDisconnect) await safeDisconnect(client);
  }
}

/** Sab logged-in Telegram accounts ek saath poll karo */
export async function pollAllGmailPayAccounts(): Promise<{
  results: GmailPayAccountPollResult[];
  totalAppended: number;
  accountsPolled: number;
  parserVersion: number;
}> {
  const ids = await listLoggedInAccountIds();
  if (ids.length === 0) {
    throw new Error("Koi logged-in Telegram account nahi — pehle login karo");
  }

  const results: GmailPayAccountPollResult[] = [];
  let totalAppended = 0;

  for (const accountId of ids) {
    try {
      const result = await pollGmailPayAccount(accountId);
      results.push(result);
      totalAppended += result.appended;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        accountId,
        appended: 0,
        parsed: 0,
        scanned: 0,
        excelRowCount: 0,
        error: message,
      });
    }
  }

  return {
    results,
    totalAppended,
    accountsPolled: ids.length,
    parserVersion: GMAIL_PAY_PARSER_VERSION,
  };
}

/** Manual poll — pehle jaisa single-call compat (sab accounts) */
export async function pollGmailPayAndSave() {
  return pollAllGmailPayAccounts();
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
