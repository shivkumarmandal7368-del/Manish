import type { TelegramMessageItem } from "../telegramMessageParser.js";

export type GmailPayParsedRow = {
  email: string;
  password: string;
  twoFa: string;
  completionMessageId: number;
  messageIds: number[];
};

export type GmailPayTaskBlock = {
  taskMessageId: number;
  messageIds: number[];
  qrPhotoIds: number[];
  textParts: string[];
  sequence: TelegramMessageItem[];
  holdMessageId?: number;
};

const GMAIL_RE = /([a-zA-Z0-9._%+\-]+@(?:gmail\.com|googlemail\.com))/i;

const EMAIL_LINE =
  /(?:^|\n)\s*(?:📧\s*)?email\s*:\s*(\S+@(?:gmail\.com|googlemail\.com))/im;

const PASSWORD_LINE =
  /(?:^|\n)\s*password\s*:\s*(\S+)/im;

/** Bot: "0.27$ credited to hold" — QR ke baad save trigger */
const HOLD_RE =
  /credited\s+to\s+hold|[\d.]+\s*\$\s*credited\s+to\s+hold|\$\s*[\d.]+\s*credited\s+to\s+hold/i;

const REGISTER_TASK_RE = /register\s+account\s+and\s+get/i;

export function extractGmailPayEmail(text: string): string | null {
  const line = text.match(EMAIL_LINE);
  if (line?.[1]) return line[1].toLowerCase();
  const bare = text
    .split("\n")
    .map(l => l.trim())
    .find(l => /^[a-z0-9._+\-]+@(?:gmail\.com|googlemail\.com)$/i.test(l));
  if (bare) return bare.toLowerCase();
  const any = text.match(GMAIL_RE);
  return any?.[1]?.toLowerCase() ?? null;
}

export function extractGmailPayPassword(text: string): string | null {
  const m = text.match(PASSWORD_LINE);
  if (m?.[1]) return m[1].trim().replace(/[`'"]/g, "");
  return null;
}

export function isGmailPayTaskStart(text: string): boolean {
  const email = extractGmailPayEmail(text);
  const password = extractGmailPayPassword(text);
  if (email && password) return true;
  if (REGISTER_TASK_RE.test(text) && email) return true;
  return false;
}

export function isGmailPayHoldMessage(text: string): boolean {
  if (!HOLD_RE.test(text)) return false;
  return Boolean(extractGmailPayEmail(text));
}

export function parseFieldsFromText(text: string): {
  email?: string;
  password?: string;
} {
  const email = extractGmailPayEmail(text) ?? undefined;
  const password = extractGmailPayPassword(text) ?? undefined;
  return { email, password };
}

/** Gmail Pay bot blocks — task → user QR → "credited to hold" */
export function splitGmailPayBlocks(items: TelegramMessageItem[]): GmailPayTaskBlock[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const blocks: GmailPayTaskBlock[] = [];
  let current: GmailPayTaskBlock | null = null;

  for (const item of sorted) {
    const text = item.text ?? "";

    if (text && isGmailPayTaskStart(text)) {
      const newFields = parseFieldsFromText(text);
      if (current) {
        const curFields = parseFieldsFromText(current.textParts.join("\n"));
        const sameEmail =
          newFields.email
          && curFields.email
          && newFields.email.toLowerCase() === curFields.email.toLowerCase();
        if (sameEmail) {
          current.messageIds.push(item.id);
          current.sequence.push(item);
          current.textParts.push(text);
          continue;
        }
        blocks.push(current);
      }
      current = {
        taskMessageId: item.id,
        messageIds: [item.id],
        qrPhotoIds: [],
        textParts: [text],
        sequence: [item],
      };
      continue;
    }

    if (!current) continue;

    current.messageIds.push(item.id);
    current.sequence.push(item);
    if (text) current.textParts.push(text);

    if (item.isOutgoing && item.hasMedia && item.id > current.taskMessageId) {
      current.qrPhotoIds.push(item.id);
    }

    if (text && isGmailPayHoldMessage(text)) {
      current.holdMessageId = item.id;
    }
  }

  if (current) blocks.push(current);
  return blocks;
}

/** Hold se pehle ka last QR = sahi 2FA */
export function pickQrBeforeHold(block: GmailPayTaskBlock): number | null {
  if (block.qrPhotoIds.length === 0) return null;
  if (!block.holdMessageId) return null;

  const holdIdx = block.sequence.findIndex(m => m.id === block.holdMessageId);
  if (holdIdx < 0) return block.qrPhotoIds.at(-1) ?? null;

  const beforeHold = block.qrPhotoIds.filter(qrId => {
    const qrIdx = block.sequence.findIndex(m => m.id === qrId);
    return qrIdx >= 0 && qrIdx < holdIdx;
  });

  return beforeHold.at(-1) ?? block.qrPhotoIds.at(-1) ?? null;
}

export type GmailPayImageDownloader = (messageId: number) => Promise<Buffer | null>;

/**
 * Gmail Pay save — sirf 3 cheez: Gmail, Pass, QR se 2FA.
 * QR ke baad "credited to hold" aate hi save (app password se pehle).
 */
export async function parseGmailPayTasks(
  items: TelegramMessageItem[],
  processedIds: Set<number>,
  savedEmails: Set<string>,
  downloadImage: GmailPayImageDownloader,
): Promise<GmailPayParsedRow[]> {
  const blocks = splitGmailPayBlocks(items);
  const rows: GmailPayParsedRow[] = [];
  const seenEmails = new Set(savedEmails);
  const { extractTwoFaFromQrImage } = await import("../telegramQr.js");

  for (const block of blocks) {
    if (processedIds.has(block.taskMessageId)) continue;
    if (!block.holdMessageId) continue;

    const combined = block.textParts.join("\n");
    const email = extractGmailPayEmail(combined);
    const password = extractGmailPayPassword(combined);
    if (!email || !password) continue;

    const holdMsg = block.sequence.find(m => m.id === block.holdMessageId);
    const holdEmail = holdMsg?.text ? extractGmailPayEmail(holdMsg.text) : null;
    if (holdEmail && holdEmail !== email) continue;

    const qrId = pickQrBeforeHold(block);
    if (!qrId) continue;

    const buffer = await downloadImage(qrId);
    if (!buffer) continue;

    const twoFa = await extractTwoFaFromQrImage(buffer);
    if (!twoFa) continue;

    if (seenEmails.has(email)) continue;
    seenEmails.add(email);

    rows.push({
      email,
      password,
      twoFa,
      completionMessageId: block.holdMessageId,
      messageIds: [...new Set(block.messageIds)],
    });
  }

  return rows;
}

/** @deprecated — sync parser; use parseGmailPayTasks */
export function parseGmailPayCompletions(
  _items: TelegramMessageItem[],
  _processedIds: Set<number>,
  _savedEmails: Set<string>,
): GmailPayParsedRow[] {
  return [];
}
