import { loadConfig, loadSession, loadAuthState, saveConfig } from "../telegramStore.js";
import { saveTelegramConfig } from "../telegramService.js";
import { getTelegramLibs, type TelegramClient } from "../telegramLoader.js";
import { safeDisconnect } from "../telegramErrors.js";
import { toMessageItems } from "../telegramMessageParser.js";
import {
  GMAIL_PAY_BOT_USERNAME,
  GMAIL_PAY_DEFAULT_API_HASH,
  GMAIL_PAY_DEFAULT_API_ID,
  GMAIL_PAY_PHONE_PREFIX,
} from "./gmailPayConstants.js";
import {
  appendGmailPayProcessedIds,
  appendSavedEmails,
  clearGmailPayProcessedIds,
  clearSavedEmails,
  gmailPayExcelExists,
  loadGmailPayConfig,
  loadGmailPayProcessedIds,
  loadSavedEmails,
  saveGmailPayConfig,
  type GmailPayConfig,
} from "./gmailPayStore.js";
import { appendGmailPayRows, clearGmailPayExcel, readGmailPayPreview } from "./gmailPayExcel.js";
import { parseGmailPayCompletions } from "./gmailPayParser.js";
import { GMAIL_PAY_PARSER_VERSION } from "./gmailPayParserVersion.js";

const POLL_MESSAGE_LIMIT = 500;

/** Bot + API credentials set karo. Farmer bot ka chatTarget overwrite nahi hota. */
export async function ensureGmailPaySetup(): Promise<{ chatTarget: string }> {
  await saveGmailPayConfig({ chatTarget: GMAIL_PAY_BOT_USERNAME });
  const existing = await loadConfig();
  await saveConfig({
    apiId: existing?.apiId ?? GMAIL_PAY_DEFAULT_API_ID,
    apiHash: existing?.apiHash ?? GMAIL_PAY_DEFAULT_API_HASH,
    chatTarget: existing?.chatTarget ?? GMAIL_PAY_BOT_USERNAME,
    ...(existing?.phone ? { phone: existing.phone } : {}),
  });
  return { chatTarget: GMAIL_PAY_BOT_USERNAME };
}

export async function prepareGmailPayLogin(phoneDigits: string): Promise<{ phone: string }> {
  const digits = String(phoneDigits).replace(/\D/g, "");
  if (!/^\d{10}$/.test(digits)) {
    throw new Error("10 digit mobile number daalo (sirf number, +91 alag se hai)");
  }
  const phone = `${GMAIL_PAY_PHONE_PREFIX}${digits}`;
  await ensureGmailPaySetup();
  const existing = await loadConfig();
  if (!existing) throw new Error("Gmail Pay setup fail — dubara try karo");
  await saveTelegramConfig({
    apiId: existing.apiId,
    apiHash: existing.apiHash,
    chatTarget: existing.chatTarget,
    phone,
  });
  return { phone };
}

async function buildSharedClient(): Promise<TelegramClient> {
  await ensureGmailPaySetup();
  const config = await loadConfig();
  if (!config) throw new Error("Gmail Pay setup fail — page refresh karo");

  const authState = await loadAuthState();
  const session = await loadSession();
  if (authState.step !== "ready" || !session) {
    throw new Error("Telegram login pending — Gmail Pay section se SEND CODE karo");
  }

  const { TelegramClient, StringSession } = getTelegramLibs();
  const client = new TelegramClient(
    new StringSession(session),
    config.apiId,
    config.apiHash,
    { connectionRetries: 5, timeout: 20 },
  );
  await client.connect();
  return client;
}

export async function getGmailPayStatus() {
  await ensureGmailPaySetup();
  const gpConfig = await loadGmailPayConfig();
  const tgConfig = await loadConfig();
  const authState = await loadAuthState();
  const session = await loadSession();
  const hasExcel = await gmailPayExcelExists();
  let preview = { total: 0, rows: [] as string[][] };
  if (hasExcel) {
    preview = await readGmailPayPreview(8);
  }
  const processedCount = (await loadGmailPayProcessedIds()).size;

  return {
    parserVersion: GMAIL_PAY_PARSER_VERSION,
    configured: Boolean(gpConfig?.chatTarget),
    chatTarget: gpConfig?.chatTarget ?? GMAIL_PAY_BOT_USERNAME,
    botUsername: GMAIL_PAY_BOT_USERNAME,
    telegramReady: authState.step === "ready" && session.length > 0,
    authStep: authState.step,
    phone: tgConfig?.phone ?? null,
    excelRowCount: preview.total,
    processedMessageCount: processedCount,
    recentRows: preview.rows,
  };
}

export async function saveGmailPayBotConfig(chatTarget: string): Promise<void> {
  await saveGmailPayConfig({ chatTarget });
}

export async function pollGmailPayAndSave(): Promise<{
  appended: number;
  parsed: number;
  scanned: number;
  excelRowCount: number;
  parserVersion: number;
}> {
  const gpConfig = await loadGmailPayConfig();
  if (!gpConfig?.chatTarget) {
    throw new Error("Gmail Pay bot username set karo (e.g. GmailPayBot)");
  }

  const client = await buildSharedClient();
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
    const processedIds = await loadGmailPayProcessedIds();
    const savedEmails = await loadSavedEmails();

    const parsedRows = parseGmailPayCompletions(items, processedIds, savedEmails);
    const now = new Date().toISOString();
    const appended = await appendGmailPayRows(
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
      await appendGmailPayProcessedIds(parsedRows.flatMap(r => r.messageIds));
      await appendSavedEmails(parsedRows.map(r => r.email));
    }

    const preview = await readGmailPayPreview(1);

    return {
      appended,
      parsed: parsedRows.length,
      scanned: messages.length,
      excelRowCount: preview.total,
      parserVersion: GMAIL_PAY_PARSER_VERSION,
    };
  } finally {
    await safeDisconnect(client);
  }
}

export async function resetGmailPaySave(): Promise<void> {
  await clearGmailPayExcel();
  await clearGmailPayProcessedIds();
  await clearSavedEmails();
}

export type { GmailPayConfig };
