import { createRequire } from "node:module";
import type { TelegramClient } from "../telegramLoader.js";
import { getTelegramUtils } from "../telegramLoader.js";
import { logger } from "../logger.js";
import { safeDisconnect } from "../telegramErrors.js";
import { messageText } from "../telegramMessageParser.js";
import { requireTenantUserId } from "../auth/tenantContext.js";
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
  userId: string;
  accountId: string;
  client: TelegramClient;
  handler: (event: NewMessageEvent) => void | Promise<void>;
  eventBuilder: NewMessageBuilder;
  botPeerId: string;
  saving: boolean;
  recentTriggerIds: Set<number>;
};

const listeners = new Map<string, ListenerEntry>();

function listenerKey(userId: string, accountId: string): string {
  return `${userId}:${accountId}`;
}

function parseListenerKey(key: string): { userId: string; accountId: string } | null {
  const idx = key.indexOf(":");
  if (idx <= 0) return null;
  return { userId: key.slice(0, idx), accountId: key.slice(idx + 1) };
}

function attachSafeErrorHandler(client: TelegramClient, accountId: string, userId: string): void {
  const c = client as TelegramClient & { _errorHandler?: (err: unknown) => void | Promise<void> };
  c._errorHandler = async (err: unknown) => {
    logger.warn({ err, accountId, userId }, "Gmail Pay Telegram client error (ignored)");
  };
}

async function handleInstantMessage(
  userId: string,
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
      { userId, accountId, messageId, phase: isHold ? "hold-2fa" : "otp-credentials" },
      "Gmail Pay message — instant save",
    );
    const result = await pollGmailPayAccount(accountId, { client: entry.client });
    if (result.appended > 0) {
      logger.info(
        { userId, accountId, appended: result.appended, parsed: result.parsed },
        "Gmail Pay instant save OK",
      );
    }
  } catch (err) {
    logger.warn({ err, userId, accountId, messageId }, "Gmail Pay instant save failed");
  } finally {
    entry.saving = false;
  }
}

async function startListenerForAccount(userId: string, accountId: string): Promise<void> {
  const key = listenerKey(userId, accountId);
  if (listeners.has(key)) return;
  if (!(await isAccountLoggedIn(accountId))) return;

  const client = await buildGmailPayClient(accountId);
  attachSafeErrorHandler(client, accountId, userId);

  const entity = await client.getEntity(GMAIL_PAY_BOT_USERNAME);
  const botPeerId = getTelegramUtils().getPeerId(entity).toString();
  const eventBuilder = new NewMessage({ incoming: true });

  const entry: ListenerEntry = {
    userId,
    accountId,
    client,
    botPeerId,
    handler: async (event: NewMessageEvent) => {
      try {
        if (event.message.out) return;
        if (event.chatId?.toString() !== botPeerId) return;
        const text = messageText(event.message);
        const messageId = event.message.id ?? 0;
        if (!messageId || !text) return;
        void handleInstantMessage(userId, accountId, entry, messageId, text);
      } catch (err) {
        logger.warn({ err, userId, accountId }, "Gmail Pay listener handler error");
      }
    },
    eventBuilder,
    saving: false,
    recentTriggerIds: new Set(),
  };

  try {
    await eventBuilder.resolve(client);
    client.addEventHandler(entry.handler, eventBuilder);
    listeners.set(key, entry);
    logger.info({ userId, accountId, botPeerId }, "Gmail Pay instant listener started");
  } catch (err) {
    await safeDisconnect(client);
    throw err;
  }
}

async function stopListenerForKey(key: string): Promise<void> {
  const entry = listeners.get(key);
  if (!entry) return;
  try {
    entry.client.removeEventHandler(entry.handler, entry.eventBuilder);
  } catch {
    // ignore
  }
  await safeDisconnect(entry.client);
  listeners.delete(key);
  logger.info({ userId: entry.userId, accountId: entry.accountId }, "Gmail Pay instant listener stopped");
}

/** LIVE SAVE poll — same client reuse (no duplicate session connections). */
export function getGmailPayPooledClient(accountId: string): TelegramClient | null {
  const userId = requireTenantUserId();
  return listeners.get(listenerKey(userId, accountId))?.client ?? null;
}

export async function startGmailPayInstantListeners(): Promise<void> {
  const userId = requireTenantUserId();
  const accounts = await listGmailPayAccounts();
  for (const account of accounts) {
    if (!(await isAccountLoggedIn(account.id))) continue;
    try {
      await startListenerForAccount(userId, account.id);
    } catch (err) {
      logger.warn({ err, userId, accountId: account.id }, "Gmail Pay instant listener start failed");
    }
  }
}

export async function stopGmailPayInstantListenersForCurrentTenant(): Promise<void> {
  const userId = requireTenantUserId();
  for (const key of [...listeners.keys()]) {
    if (key.startsWith(`${userId}:`)) {
      await stopListenerForKey(key);
    }
  }
}

export async function refreshGmailPayInstantListeners(): Promise<void> {
  const userId = requireTenantUserId();
  if (!(await loadLiveSaveEnabled())) {
    await stopGmailPayInstantListenersForCurrentTenant();
    return;
  }

  const accounts = await listGmailPayAccounts();
  const loggedInIds = new Set<string>();
  for (const account of accounts) {
    if (await isAccountLoggedIn(account.id)) {
      loggedInIds.add(account.id);
      const key = listenerKey(userId, account.id);
      if (!listeners.has(key)) {
        try {
          await startListenerForAccount(userId, account.id);
        } catch (err) {
          logger.warn({ err, userId, accountId: account.id }, "Gmail Pay instant listener refresh failed");
        }
      }
    }
  }

  for (const key of listeners.keys()) {
    const parsed = parseListenerKey(key);
    if (!parsed || parsed.userId !== userId) continue;
    if (!loggedInIds.has(parsed.accountId)) {
      await stopListenerForKey(key);
    }
  }
}

export function isGmailPayInstantListenerEnabled(): boolean {
  return listeners.size > 0;
}

export function isAnyGmailPayInstantListenerRunning(): boolean {
  return listeners.size > 0;
}

export function getGmailPayInstantListenerCount(): number {
  return listeners.size;
}

export function getGmailPayInstantListenerCountForTenant(userId: string): number {
  let count = 0;
  for (const key of listeners.keys()) {
    if (key.startsWith(`${userId}:`)) count++;
  }
  return count;
}
