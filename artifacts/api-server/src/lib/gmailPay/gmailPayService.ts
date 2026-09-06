import { loadConfig, loadSession, loadAuthState } from "../telegramStore.js";
import { getTelegramLibs, type TelegramClient } from "../telegramLoader.js";
import { safeDisconnect } from "../telegramErrors.js";
import { toMessageItems } from "../telegramMessageParser.js";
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

async function buildSharedClient(): Promise<TelegramClient> {
  const config = await loadConfig();
  if (!config) throw new Error("Pehle TELEGRAM → EXCEL mein login karo (API ID/Hash + SEND CODE)");

  const authState = await loadAuthState();
  const session = await loadSession();
  if (authState.step !== "ready" || !session) {
    throw new Error("Telegram login pending — TELEGRAM → EXCEL tab se login complete karo");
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
    chatTarget: gpConfig?.chatTarget ?? null,
    telegramReady: authState.step === "ready" && session.length > 0,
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
