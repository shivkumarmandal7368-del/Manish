import { createRequire } from "node:module";
import type { TelegramClient } from "../telegramLoader.js";
import { getTelegramUtils } from "../telegramLoader.js";
import { logger } from "../logger.js";
import { safeDisconnect } from "../telegramErrors.js";
import { messageText } from "../telegramMessageParser.js";
import { buildGmailPayClient } from "./gmailPayAuthService.js";
import { GMAIL_PAY_BOT_USERNAME } from "./gmailPayConstants.js";
import { isAccountLoggedIn, listGmailPayAccounts } from "./gmailPayAccountStore.js";
import {
  isGmailPayHoldMessage,
  isGmailPayOtpPhaseMessage,
} from "./gmailPayParser.js";
import { pollGmailPayAccount } from "./gmailPayService.js";
import { loadLiveSaveEnabled } from "./gmailPayStore.js";

const require = createRequire(import.meta.url);
const { NewMessage } = require("telegram/events") as typeof import("telegram/events");

type NewMessageEvent = import("telegram/events").NewMessageEvent;
type NewMessageBuilder = InstanceType<typeof NewMessage>;

type ListenerEntry = {
  client: TelegramClient;
  handler: (event: NewMessageEvent) => void | Promise<void>;
  eventBuilder: NewMessageBuilder;
  botPeerId: string;
  saving: boolean;
  recentTriggerIds: Set<number>;
};

const listeners = new Map<string, ListenerEntry>();
let listenersEnabled = false;

function attachSafeErrorHandler(client: TelegramClient, accountId: string): void {
  const c = client as TelegramClient & { _errorHandler?: (err: unknown) => void | Promise<void> };
  c._errorHandler = async (err: unknown) => {
    logger.warn({ err, accountId }, "Gmail Pay Telegram client error (ignored)");
  };
}

async function handleInstantMessage(
  accountId: string,
  entry: ListenerEntry,
  messageId: number,
  text: string,
): Promise<void> {
  const isOtp = isGmailPayOtpPhaseMessage(text);
  const isHold = isGmailPayHoldMessage(text);
  if (!isOtp && !isHold) return;
  if (entry.recentTriggerIds.has(messageId)) return;
  entry.recentTriggerIds.add(messageId);
  if (entry.recentTriggerIds.size > 200) {
    const oldest = entry.recentTriggerIds.values().next().value;
    if (oldest !== undefined) entry.recentTriggerIds.delete(oldest);
  }
  if (entry.saving) return;
  if (!(await loadLiveSaveEnabled())) return;

  entry.saving = true;
  try {
    logger.info(
      { accountId, messageId, phase: isHold ? "hold-2fa" : "otp-credentials" },
      "Gmail Pay message — instant save",
    );
    const result = await pollGmailPayAccount(accountId, { client: entry.client });
    if (result.appended > 0) {
      logger.info(
        { accountId, appended: result.appended, parsed: result.parsed },
        "Gmail Pay instant save OK",
      );
    }
  } catch (err) {
    logger.warn({ err, accountId, messageId }, "Gmail Pay instant save failed");
  } finally {
    entry.saving = false;
  }
}

async function startListenerForAccount(accountId: string): Promise<void> {
  if (listeners.has(accountId)) return;
  if (!(await isAccountLoggedIn(accountId))) return;

  const client = await buildGmailPayClient(accountId);
  attachSafeErrorHandler(client, accountId);

  const entity = await client.getEntity(GMAIL_PAY_BOT_USERNAME);
  const botPeerId = getTelegramUtils().getPeerId(entity).toString();
  // Never pass Entity to NewMessage.chats — GramJS resolve can crash the API.
  const eventBuilder = new NewMessage({ incoming: true });

  const entry: ListenerEntry = {
    client,
    botPeerId,
    handler: async (event: NewMessageEvent) => {
      try {
        if (event.message.out) return;
        if (event.chatId?.toString() !== botPeerId) return;
        const text = messageText(event.message);
        const messageId = event.message.id ?? 0;
        if (!messageId || !text) return;
        void handleInstantMessage(accountId, entry, messageId, text);
      } catch (err) {
        logger.warn({ err, accountId }, "Gmail Pay listener handler error");
      }
    },
    eventBuilder,
    saving: false,
    recentTriggerIds: new Set(),
  };

  try {
    await eventBuilder.resolve(client);
    client.addEventHandler(entry.handler, eventBuilder);
    listeners.set(accountId, entry);
    logger.info({ accountId, botPeerId }, "Gmail Pay instant listener started");
  } catch (err) {
    await safeDisconnect(client);
    throw err;
  }
}

async function stopListenerForAccount(accountId: string): Promise<void> {
  const entry = listeners.get(accountId);
  if (!entry) return;
  try {
    entry.client.removeEventHandler(entry.handler, entry.eventBuilder);
  } catch {
    // ignore
  }
  await safeDisconnect(entry.client);
  listeners.delete(accountId);
  logger.info({ accountId }, "Gmail Pay instant listener stopped");
}

/** LIVE SAVE poll — same client reuse (no duplicate session connections). */
export function getGmailPayPooledClient(accountId: string): TelegramClient | null {
  return listeners.get(accountId)?.client ?? null;
}

export async function startGmailPayInstantListeners(): Promise<void> {
  listenersEnabled = true;
  const accounts = await listGmailPayAccounts();
  for (const account of accounts) {
    if (!(await isAccountLoggedIn(account.id))) continue;
    try {
      await startListenerForAccount(account.id);
    } catch (err) {
      logger.warn({ err, accountId: account.id }, "Gmail Pay instant listener start failed");
    }
  }
}

export async function stopGmailPayInstantListeners(): Promise<void> {
  listenersEnabled = false;
  for (const id of [...listeners.keys()]) {
    await stopListenerForAccount(id);
  }
}

export async function refreshGmailPayInstantListeners(): Promise<void> {
  if (!listenersEnabled) return;
  if (!(await loadLiveSaveEnabled())) {
    await stopGmailPayInstantListeners();
    return;
  }

  const accounts = await listGmailPayAccounts();
  const loggedInIds = new Set<string>();
  for (const account of accounts) {
    if (await isAccountLoggedIn(account.id)) {
      loggedInIds.add(account.id);
      if (!listeners.has(account.id)) {
        try {
          await startListenerForAccount(account.id);
        } catch (err) {
          logger.warn({ err, accountId: account.id }, "Gmail Pay instant listener refresh failed");
        }
      }
    }
  }

  for (const id of listeners.keys()) {
    if (!loggedInIds.has(id)) {
      await stopListenerForAccount(id);
    }
  }
}

export function isGmailPayInstantListenerEnabled(): boolean {
  return listenersEnabled;
}

export function getGmailPayInstantListenerCount(): number {
  return listeners.size;
}
