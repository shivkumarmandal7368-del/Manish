import { extractTwoFaFromText } from "./telegramSecret.js";
import type { TelegramExcelRow } from "./telegramExcel.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasMedia: boolean;
  imageBuffer?: Buffer;
};

const GMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@gmail\.com/i;
/** Gmail Farmer PRO: "Task (Gmail): user@gmail.com" */
const TASK_GMAIL_LINE = /task\s*\(gmail\)\s*:\s*([a-zA-Z0-9._%+\-]+@gmail\.com)/i;
/** Gmail Farmer PRO: "Task Password: xxxxx" */
const TASK_PASSWORD_LINE = /task\s*password\s*:\s*(\S+)/i;
const PASSWORD_FALLBACK = /(?:task\s*)?password\s*[:=]\s*([^\s\n\r]+)/i;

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

/** Gmail Farmer PRO task message ya purana "Task" format */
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
      const hasInlineTask = parseFieldsFromText(text).email;
      current = startBlock(item, hasInlineTask ? text : (afterTask || undefined));
      continue;
    }

    if (!current) {
      const fields = parseFieldsFromText(text);
      if (fields.email || fields.password || item.imageBuffer) {
        current = startBlock(item, text || undefined);
      }
      continue;
    }

    // Naya task shuru hone se pehle — agla Task message aayega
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

  // Excel mein tabhi — Gmail + Pass + 2FA secret (QR se) teeno hon
  if (!fields.email || !fields.password || !twoFa) return null;

  return {
    email: fields.email,
    password: fields.password,
    twoFa,
    messageIds: [...new Set(block.messageIds)],
  };
}

/**
 * Gmail Farmer PRO flow:
 *   Bot: Task (Gmail) + Task Password
 *   User: QR screenshot → secret via QR decode (otpauth)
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
