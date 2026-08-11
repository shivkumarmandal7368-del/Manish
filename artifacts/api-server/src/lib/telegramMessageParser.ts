import { extractTwoFaFromText } from "./telegramSecret.js";
import type { TelegramExcelRow } from "./telegramExcel.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasMedia: boolean;
  imageBuffer?: Buffer;
};

const GMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@gmail\.com/i;
const TASK_START = /^\s*task\s*:?\s*$/i;
const PASSWORD_REGEX = /(?:task\s*)?password\s*[:=]\s*([^\s\n\r]+)/i;
const PASSWORD_FALLBACK = /\bpass(?:word)?\s*[:=]\s*([^\s\n\r]+)/i;

type TaskBlock = {
  messageIds: number[];
  textParts: string[];
  imageBuffers: Buffer[];
};

function messageText(msg: { text?: string; message?: string | null }): string {
  const raw = msg.text ?? msg.message ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

function extractGmail(text: string): string | null {
  const match = text.match(GMAIL_REGEX);
  return match ? match[0].toLowerCase() : null;
}

function extractPassword(text: string): string | null {
  for (const re of [PASSWORD_REGEX, PASSWORD_FALLBACK]) {
    const match = text.match(re);
    const value = match?.[1]?.trim().replace(/[`'"]/g, "");
    if (value && !value.includes("@")) return value;
  }
  return null;
}

function isTaskStart(text: string): boolean {
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";
  return TASK_START.test(firstLine) || /^\s*task\s*$/i.test(text);
}

function parseFieldsFromText(text: string): {
  email?: string;
  password?: string;
  twoFa?: string;
} {
  const email = extractGmail(text);
  const password = extractPassword(text);
  const twoFa = extractTwoFaFromText(text) ?? undefined;
  return {
    ...(email ? { email } : {}),
    ...(password ? { password } : {}),
    ...(twoFa ? { twoFa } : {}),
  };
}

async function extractTwoFaFromImages(buffers: Buffer[]): Promise<string | null> {
  const { extractTwoFaFromImage } = await import("./telegramOcr.js");
  for (const buffer of buffers) {
    const secret = await extractTwoFaFromImage(buffer);
    if (secret) return secret;
  }
  return null;
}

function startBlock(item: TelegramMessageItem, carryText?: string): TaskBlock {
  const block: TaskBlock = { messageIds: [item.id], textParts: [], imageBuffers: [] };
  if (carryText) block.textParts.push(carryText);
  if (item.imageBuffer) block.imageBuffers.push(item.imageBuffer);
  return block;
}

function appendToBlock(block: TaskBlock, item: TelegramMessageItem): void {
  block.messageIds.push(item.id);
  if (item.text) block.textParts.push(item.text);
  if (item.imageBuffer) block.imageBuffers.push(item.imageBuffer);
}

function splitBlocks(items: TelegramMessageItem[]): TaskBlock[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const blocks: TaskBlock[] = [];
  let current: TaskBlock | null = null;

  for (const item of sorted) {
    const text = item.text ?? "";

    if (text && isTaskStart(text)) {
      if (current) blocks.push(current);
      const afterTask = text
        .split(/\r?\n/)
        .slice(1)
        .join("\n")
        .trim();
      current = startBlock(item, afterTask || undefined);
      continue;
    }

    if (!current) {
      const fields = parseFieldsFromText(text);
      if (fields.email || fields.password || item.hasMedia) {
        current = startBlock(item, text || undefined);
      }
      continue;
    }

    appendToBlock(current, item);
  }

  if (current) blocks.push(current);
  return blocks;
}

async function blockToRow(block: TaskBlock): Promise<TelegramExcelRow | null> {
  const combined = block.textParts.join("\n");
  const fields = parseFieldsFromText(combined);

  let twoFa = fields.twoFa ?? null;
  if (!twoFa && block.imageBuffers.length > 0) {
    twoFa = await extractTwoFaFromImages(block.imageBuffers);
  }

  if (!fields.email || !fields.password) return null;

  return {
    email: fields.email,
    password: fields.password,
    twoFa: twoFa ?? "",
    messageIds: [...new Set(block.messageIds)],
  };
}

/**
 * GmailFProBot / farmer bot blocks:
 *   Task → gmail → task password: ... → QR screenshot (2FA secret via OCR)
 */
export async function parseTaskMessages(
  messages: TelegramMessageItem[],
  processedIds: Set<number>,
): Promise<TelegramExcelRow[]> {
  const fresh = messages.filter(m => m.id && !processedIds.has(m.id));
  const blocks = splitBlocks(fresh);
  const rows: TelegramExcelRow[] = [];

  for (const block of blocks) {
    const row = await blockToRow(block);
    if (row) rows.push(row);
  }

  return rows;
}

export function toMessageItems(
  messages: Array<{
    id?: number;
    text?: string;
    message?: string | null;
    photo?: unknown;
    document?: unknown;
    media?: unknown;
  }>,
  imageBuffers: Map<number, Buffer>,
): TelegramMessageItem[] {
  return messages.map(msg => {
    const id = msg.id ?? 0;
    const text = messageText(msg);
    const hasMedia = Boolean(msg.photo || msg.document || msg.media);
    const imageBuffer = imageBuffers.get(id);
    return {
      id,
      ...(text ? { text } : {}),
      hasMedia,
      ...(imageBuffer ? { imageBuffer } : {}),
    };
  });
}
