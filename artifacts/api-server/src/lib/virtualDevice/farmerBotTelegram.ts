import { getTelegramLibs, getTelegramUtils, type TelegramClient } from "../telegramLoader.js";
import { messageText } from "../telegramMessageParser.js";
import type { TelegramMsgItem } from "./gmailCreateParser.js";

type BotEntity = Parameters<TelegramClient["sendMessage"]>[0];

const NEW_ACCOUNT_RE =
  /new\s*(?:gmail|account)|register\s*(?:a\s*)?new\s*(?:gmail|account)|create\s*(?:new\s*)?(?:gmail|account)/i;

/** Gmail Farmer PRO — known reply-keyboard / menu labels. */
export const FARMER_MENU_LABELS = [
  "+ New Account",
  "➕ New Account",
  "New Account",
  "➕ New Gmail",
  "New Gmail",
  "➕ New account",
  "+ New account",
  "Register New Account",
  "Register a new account",
  "Register new account",
  "📝 Register New Account",
] as const;

function buttonLabel(btn: { text?: string; label?: string }): string {
  return String(btn.text ?? btn.label ?? "").trim();
}

/** Reply ya inline keyboard se "New Gmail/Account" button dhoondo. */
export function findNewAccountButton(messages: unknown[]): {
  kind: "reply" | "inline";
  label: string;
  msgId?: number;
  data?: Buffer;
} | null {
  for (const raw of messages) {
    const msg = raw as {
      id?: number;
      replyMarkup?: {
        rows?: Array<{ buttons?: unknown[] }>;
      };
    };
    const rows = msg.replyMarkup?.rows;
    if (!rows?.length) continue;

    for (const row of rows) {
      for (const btn of row.buttons ?? []) {
        const b = btn as {
          text?: string;
          label?: string;
          data?: Buffer;
          className?: string;
        };
        const label = buttonLabel(b);
        if (!label || !NEW_ACCOUNT_RE.test(label)) continue;

        if (b.data || b.className === "KeyboardButtonCallback") {
          return { kind: "inline", label, msgId: msg.id, data: b.data };
        }
        return { kind: "reply", label };
      }
    }
  }
  return null;
}

export async function clickFarmerNewAccount(
  client: TelegramClient,
  entity: BotEntity,
  recentMessages: unknown[],
): Promise<string> {
  const found = findNewAccountButton(recentMessages);
  if (found?.kind === "inline" && found.msgId && found.data) {
    const { Api } = getTelegramLibs();
    await client.invoke(
      new Api.messages.GetBotCallbackAnswer({
        peer: entity,
        msgId: found.msgId,
        data: found.data,
      }),
    );
    await vdLogClick(found.label, "inline");
    return found.label;
  }
  if (found?.kind === "reply") {
    await client.sendMessage(entity, { message: found.label });
    await vdLogClick(found.label, "reply");
    return found.label;
  }

  for (const label of FARMER_MENU_LABELS) {
    try {
      await client.sendMessage(entity, { message: label });
      await vdLogClick(label, "fallback-text");
      return label;
    } catch {
      /* try next label */
    }
  }
  throw new Error("New Gmail/Account button nahi mila — pehle bot channel join karo, phir /start");
}

async function vdLogClick(label: string, mode: string): Promise<void> {
  const { vdLog } = await import("./store.js");
  await vdLog("info", "farmer menu", `${mode}: ${label}`);
}

export function toMsgItems(messages: unknown[]): TelegramMsgItem[] {
  let utilsText: ((m: unknown) => string) | null = null;
  try {
    const u = getTelegramUtils() as { getMessageText?: (m: unknown, html?: boolean) => string };
    if (typeof u.getMessageText === "function") utilsText = m => u.getMessageText!(m, false);
  } catch { /* optional */ }

  return messages
    .map(m => {
      const msg = m as { id?: number; date?: number; out?: boolean };
      let text = messageText(m as { text?: string; message?: string | null; rawText?: string });
      if (!text && utilsText) {
        try { text = utilsText(m).trim(); } catch { /* ignore */ }
      }
      return {
        id: msg.id ?? 0,
        text,
        date: msg.date,
        isOutgoing: Boolean(msg.out),
      };
    })
    .filter(i => i.id > 0 && i.text.trim());
}

/** Bot ke latest messages — user ke apne messages skip. */
export function botOnlyItems(items: TelegramMsgItem[]): TelegramMsgItem[] {
  return items.filter(i => !i.isOutgoing);
}

/** Poll until task message parse ho ya timeout. */
export async function waitForFarmerTaskMessages(
  client: TelegramClient,
  entity: BotEntity,
  hasTask: (items: TelegramMsgItem[]) => boolean,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<TelegramMsgItem[]> {
  const { timeoutMs = 40_000, pollMs = 2_000 } = opts;
  const deadline = Date.now() + timeoutMs;
  let last: TelegramMsgItem[] = [];

  while (Date.now() < deadline) {
    const batch = await client.getMessages(entity, { limit: 25 });
    last = botOnlyItems(toMsgItems(batch));
    if (hasTask(last)) return last;
    await sleep(pollMs);
  }
  return last;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Debug — error mein last bot replies dikhao. */
export function previewBotReplies(items: TelegramMsgItem[], max = 3): string {
  return items
    .slice(0, max)
    .map(i => i.text.replace(/\s+/g, " ").slice(0, 120))
    .join(" | ");
}
