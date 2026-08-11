import { extractTwoFaFromText } from "./telegramSecret.js";
import type { TelegramExcelRow } from "./telegramExcel.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasPhoto: boolean;
  imageBuffer?: Buffer;
};

const GMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@gmail\.com/i;
const TASK_MARKER = /^task$/i;
const PASSWORD_REGEX = /task\s*password\s*:\s*(.+)/i;
const PASSWORD_FALLBACK = /password\s*:\s*(.+)/i;

type PendingTask = {
  messageIds: number[];
  email?: string;
  password?: string;
  twoFa?: string;
};

function extractGmail(text: string): string | null {
  const match = text.match(GMAIL_REGEX);
  return match ? match[0].toLowerCase() : null;
}

function extractPassword(text: string): string | null {
  const match = text.match(PASSWORD_REGEX) ?? text.match(PASSWORD_FALLBACK);
  const value = match?.[1]?.trim();
  return value || null;
}

function isTaskMarker(text: string): boolean {
  return TASK_MARKER.test(text.trim());
}

async function tryExtractTwoFa(item: TelegramMessageItem): Promise<string | null> {
  if (item.text) {
    const fromText = extractTwoFaFromText(item.text);
    if (fromText) return fromText;
  }
  if (item.hasPhoto && item.imageBuffer) {
    const { extractTwoFaFromImage } = await import("./telegramOcr.js");
    return extractTwoFaFromImage(item.imageBuffer);
  }
  return null;
}

/**
 * Walk chat messages chronologically and build Excel rows from Task blocks:
 *   Task → gmail → task password: ... → screenshot (2FA)
 */
export async function parseTaskMessages(
  messages: TelegramMessageItem[],
  processedIds: Set<number>,
): Promise<TelegramExcelRow[]> {
  const sorted = [...messages]
    .filter(m => !processedIds.has(m.id))
    .sort((a, b) => a.id - b.id);

  const rows: TelegramExcelRow[] = [];
  let pending: PendingTask | null = null;

  for (const item of sorted) {
    const text = item.text?.trim() ?? "";

    if (text && isTaskMarker(text)) {
      pending = { messageIds: [item.id] };
      continue;
    }

    if (!pending) continue;

    pending.messageIds.push(item.id);

    if (!pending.email && text) {
      const email = extractGmail(text);
      if (email) {
        pending.email = email;
        continue;
      }
    }

    if (!pending.password && text) {
      const password = extractPassword(text);
      if (password) {
        pending.password = password;
        continue;
      }
    }

    if (!pending.twoFa) {
      const twoFa = await tryExtractTwoFa(item);
      if (twoFa) {
        pending.twoFa = twoFa;
      }
    }

    if (pending.email && pending.password && pending.twoFa) {
      rows.push({
        email: pending.email,
        password: pending.password,
        twoFa: pending.twoFa,
        messageIds: [...pending.messageIds],
      });
      pending = null;
    }
  }

  return rows;
}

export function toMessageItems(
  messages: Array<{ id?: number; message?: string | null; photo?: unknown }>,
  imageBuffers: Map<number, Buffer>,
): TelegramMessageItem[] {
  return messages.map(msg => {
    const id = msg.id ?? 0;
    const text = msg.message ?? undefined;
    const hasPhoto = Boolean(msg.photo);
    const imageBuffer = imageBuffers.get(id);
    return {
      id,
      ...(text ? { text } : {}),
      hasPhoto,
      ...(imageBuffer ? { imageBuffer } : {}),
    };
  });
}
