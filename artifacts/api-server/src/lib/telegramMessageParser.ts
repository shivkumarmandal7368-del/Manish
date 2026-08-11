import type { TelegramExcelRow } from "./telegramExcel.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasMedia: boolean;
  /** true = tumne bheja (QR screenshot), false = bot */
  isOutgoing: boolean;
};

export type ImageDownloader = (messageId: number) => Promise<Buffer | null>;

const TASK_GMAIL_LINE = /task\s*\(gmail\)\s*:\s*([a-zA-Z0-9._%+\-]+@gmail\.com)/i;
const TASK_PASSWORD_LINE = /task\s*password\s*:\s*(\S+)/i;

type TaskBlock = {
  taskMessageId: number;
  messageIds: number[];
  /** Sirf user ke QR screenshots — task ke turant neeche */
  qrPhotoIds: number[];
  textParts: string[];
};

function messageText(msg: { text?: string; message?: string | null }): string {
  const raw = msg.text ?? msg.message ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

function isTaskGmailMessage(text: string): boolean {
  return /task\s*\(gmail\)\s*:/i.test(text);
}

function extractGmail(text: string): string | null {
  const taskLine = text.match(TASK_GMAIL_LINE);
  if (taskLine?.[1]) return taskLine[1].toLowerCase();
  return null;
}

function extractPassword(text: string): string | null {
  const taskPwd = text.match(TASK_PASSWORD_LINE);
  if (taskPwd?.[1]) return taskPwd[1].trim().replace(/[`'"]/g, "");
  return null;
}

function parseFieldsFromText(text: string): { email?: string; password?: string } {
  const email = extractGmail(text);
  const password = extractPassword(text);
  return {
    ...(email ? { email } : {}),
    ...(password ? { password } : {}),
  };
}

/**
 * Har "Task (Gmail):" = naya block.
 * Uske neeche jo bhi aaye (jab tak agla Task na aaye) = usi task ka.
 * QR = sirf USER ka photo (outgoing) task message ke baad.
 */
function splitBlocks(items: TelegramMessageItem[]): TaskBlock[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const blocks: TaskBlock[] = [];
  let current: TaskBlock | null = null;

  for (const item of sorted) {
    const text = item.text ?? "";

    if (text && isTaskGmailMessage(text)) {
      if (current) blocks.push(current);
      current = {
        taskMessageId: item.id,
        messageIds: [item.id],
        qrPhotoIds: [],
        textParts: [text],
      };
      continue;
    }

    if (!current) continue;

    current.messageIds.push(item.id);
    if (text) current.textParts.push(text);

    // Task ke neeche user ka QR screenshot
    if (item.isOutgoing && item.hasMedia && item.id > current.taskMessageId) {
      current.qrPhotoIds.push(item.id);
    }
  }

  if (current) blocks.push(current);
  return blocks;
}

async function extractTwoFaForBlock(
  block: TaskBlock,
  downloadImage: ImageDownloader,
): Promise<string | null> {
  const { extractTwoFaFromQrImage } = await import("./telegramQr.js");

  // Pehla user QR (task ke sabse paas wala) — zyada tar yahi sahi hota hai
  for (const msgId of block.qrPhotoIds) {
    const buffer = await downloadImage(msgId);
    if (!buffer) continue;
    const secret = await extractTwoFaFromQrImage(buffer);
    if (secret) return secret;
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
  if (block.qrPhotoIds.length === 0) return null;

  const twoFa = await extractTwoFaForBlock(block, downloadImage);
  if (!twoFa) return null;

  return {
    email: fields.email,
    password: fields.password,
    twoFa,
    messageIds: [...new Set(block.messageIds)],
  };
}

export type ParseTaskResult = {
  rows: TelegramExcelRow[];
  /** Repeat Gmail blocks — QR scan skip, IDs processed taaki dubara na aaye */
  skippedDuplicateMessageIds: number[];
};

export async function parseTaskMessages(
  messages: TelegramMessageItem[],
  processedIds: Set<number>,
  downloadImage: ImageDownloader,
  onProgress?: (done: number, total: number) => void,
  knownEmails?: Set<string>,
): Promise<ParseTaskResult> {
  const allBlocks = splitBlocks(messages);
  const blocks = allBlocks.filter(b => {
    if (processedIds.has(b.taskMessageId)) return false;
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  });

  const seenEmails = new Set(knownEmails ?? []);
  const rows: TelegramExcelRow[] = [];
  const skippedDuplicateMessageIds: number[] = [];
  let done = 0;
  for (const block of blocks) {
    const fields = parseFieldsFromText(block.textParts.join("\n"));
    const email = fields.email?.toLowerCase();
    if (email && seenEmails.has(email)) {
      skippedDuplicateMessageIds.push(...block.messageIds);
      done += 1;
      onProgress?.(done, blocks.length);
      continue;
    }

    const row = await blockToRow(block, downloadImage);
    if (row) {
      rows.push(row);
      seenEmails.add(row.email.toLowerCase());
    }
    done += 1;
    onProgress?.(done, blocks.length);
  }

  return { rows, skippedDuplicateMessageIds };
}

export function toMessageItems(
  messages: Array<{
    id?: number;
    text?: string;
    message?: string | null;
    photo?: unknown;
    document?: unknown;
    media?: unknown;
    out?: boolean;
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
      isOutgoing: Boolean(msg.out),
    };
  });
}

export function countTaskBlocks(
  items: TelegramMessageItem[],
  processedIds?: Set<number>,
): number {
  return splitBlocks(items).filter(b => {
    if (processedIds?.has(b.taskMessageId)) return false;
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  }).length;
}

export function countBlocksWithQr(
  items: TelegramMessageItem[],
  processedIds?: Set<number>,
): number {
  return splitBlocks(items).filter(b => {
    if (processedIds?.has(b.taskMessageId)) return false;
    return b.qrPhotoIds.length > 0;
  }).length;
}
