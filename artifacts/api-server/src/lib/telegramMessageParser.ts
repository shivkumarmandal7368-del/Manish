import { extractTwoFaFromText } from "./telegramSecret.js";
import type { TelegramExcelRow } from "./telegramExcel.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasMedia: boolean;
};

export type ImageDownloader = (messageId: number) => Promise<Buffer | null>;

const GMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@gmail\.com/i;
const TASK_GMAIL_LINE = /task\s*\(gmail\)\s*:\s*([a-zA-Z0-9._%+\-]+@gmail\.com)/i;
const TASK_PASSWORD_LINE = /task\s*password\s*:\s*(\S+)/i;
const PASSWORD_FALLBACK = /(?:task\s*)?password\s*[:=]\s*([^\s\n\r]+)/i;

type TaskBlock = {
  messageIds: number[];
  mediaMessageIds: number[];
  textParts: string[];
};

function messageText(msg: { text?: string; message?: string | null }): string {
  const raw = msg.text ?? msg.message ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

function extractGmail(text: string): string | null {
  const taskLine = text.match(TASK_GMAIL_LINE);
  if (taskLine?.[1]) return taskLine[1].toLowerCase();
  const match = text.match(GMAIL_REGEX);
  return match ? match[0].toLowerCase() : null;
}

function extractPassword(text: string): string | null {
  const taskPwd = text.match(TASK_PASSWORD_LINE);
  if (taskPwd?.[1]) return taskPwd[1].trim().replace(/[`'"]/g, "");

  const match = text.match(PASSWORD_FALLBACK);
  const value = match?.[1]?.trim().replace(/[`'"]/g, "");
  if (value && !value.includes("@")) return value;
  return null;
}

function isTaskStart(text: string): boolean {
  if (/task\s*\(gmail\)\s*:/i.test(text)) return true;
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";
  return /^\s*task\s*:?\s*$/i.test(firstLine);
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

function startBlock(item: TelegramMessageItem, carryText?: string): TaskBlock {
  const block: TaskBlock = { messageIds: [item.id], mediaMessageIds: [], textParts: [] };
  if (carryText) block.textParts.push(carryText);
  if (item.hasMedia) block.mediaMessageIds.push(item.id);
  return block;
}

function appendToBlock(block: TaskBlock, item: TelegramMessageItem): void {
  block.messageIds.push(item.id);
  if (item.text) block.textParts.push(item.text);
  if (item.hasMedia) block.mediaMessageIds.push(item.id);
}

function splitBlocks(items: TelegramMessageItem[]): TaskBlock[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const blocks: TaskBlock[] = [];
  let current: TaskBlock | null = null;

  for (const item of sorted) {
    const text = item.text ?? "";

    if (text && isTaskStart(text)) {
      if (current) blocks.push(current);
      const hasInlineTask = parseFieldsFromText(text).email;
      current = startBlock(item, hasInlineTask ? text : undefined);
      if (!hasInlineTask) {
        const afterTask = text.split(/\r?\n/).slice(1).join("\n").trim();
        if (afterTask) current.textParts.push(afterTask);
      }
      continue;
    }

    if (!current) {
      const fields = parseFieldsFromText(text);
      if (fields.email || fields.password || item.hasMedia) {
        current = startBlock(item, text || undefined);
      }
      continue;
    }

    if (text && isTaskStart(text)) continue;
    appendToBlock(current, item);
  }

  if (current) blocks.push(current);
  return blocks;
}

async function extractTwoFaForBlock(
  block: TaskBlock,
  downloadImage: ImageDownloader,
): Promise<string | null> {
  const { extractTwoFaFromQrImage } = await import("./telegramQr.js");

  for (const msgId of block.mediaMessageIds) {
    const buffer = await downloadImage(msgId);
    if (!buffer) continue;
    const secret = await extractTwoFaFromQrImage(buffer);
    if (secret) return secret;
  }

  // OCR fallback — sirf pehli image (slow)
  if (block.mediaMessageIds.length > 0) {
    const { extractTwoFaFromImage } = await import("./telegramOcr.js");
    for (const msgId of block.mediaMessageIds.slice(0, 1)) {
      const buffer = await downloadImage(msgId);
      if (buffer) {
        const secret = await extractTwoFaFromImage(buffer);
        if (secret) return secret;
      }
    }
  }

  return null;
}

async function blockToRow(
  block: TaskBlock,
  downloadImage: ImageDownloader,
): Promise<TelegramExcelRow | null> {
  const combined = block.textParts.join("\n");
  const fields = parseFieldsFromText(combined);

  if (!fields.email || !fields.password) return null;

  let twoFa = fields.twoFa ?? null;
  if (!twoFa && block.mediaMessageIds.length > 0) {
    twoFa = await extractTwoFaForBlock(block, downloadImage);
  }

  if (!twoFa) return null;

  return {
    email: fields.email,
    password: fields.password,
    twoFa,
    messageIds: [...new Set(block.messageIds)],
  };
}

export async function parseTaskMessages(
  messages: TelegramMessageItem[],
  processedIds: Set<number>,
  downloadImage: ImageDownloader,
  onProgress?: (done: number, total: number) => void,
): Promise<TelegramExcelRow[]> {
  const fresh = messages.filter(m => m.id && !processedIds.has(m.id));
  const blocks = splitBlocks(fresh).filter(b => {
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  });

  const rows: TelegramExcelRow[] = [];
  let done = 0;
  for (const block of blocks) {
    const row = await blockToRow(block, downloadImage);
    if (row) rows.push(row);
    done += 1;
    onProgress?.(done, blocks.length);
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
): TelegramMessageItem[] {
  return messages.map(msg => {
    const id = msg.id ?? 0;
    const text = messageText(msg);
    const doc = msg.document as { mimeType?: string } | undefined;
    const hasMedia = Boolean(
      msg.photo || msg.document || msg.media
      || doc?.mimeType?.startsWith("image/"),
    );
    return {
      id,
      ...(text ? { text } : {}),
      hasMedia,
    };
  });
}

export function countTaskBlocks(items: TelegramMessageItem[]): number {
  return splitBlocks(items).filter(b => {
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  }).length;
}
