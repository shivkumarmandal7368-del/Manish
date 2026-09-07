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
  /** QR ke baad bot ka OTP message — save yahi pe */
  saveMessageId?: number;
};

const GMAIL_RE = /([a-zA-Z0-9._%+\-]+@(?:gmail\.com|googlemail\.com))/i;

const EMAIL_LINE =
  /(?:^|\n)\s*(?:📧\s*)?email\s*:\s*(\S+@(?:gmail\.com|googlemail\.com))/im;

const PASSWORD_LINE =
  /(?:^|\n)\s*password\s*:\s*(\S+)/im;

const REGISTER_TASK_RE = /register\s+account\s+and\s+get/i;
const ENABLE_2FA_TASK_RE = /enable\s+2fa\s+for\s+this\s+account/i;

/** QR ke turant baad: "OTP code: 643015" + "Time left for current OTP code" */
const OTP_CODE_RE = /otp\s*code\s*:\s*(\d{4,8})/i;
const OTP_TIME_LEFT_RE =
  /time\s+left\s+(?:for\s+)?(?:current\s+)?otp\s*code?/i;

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

/** Task block mein is email ka password dhoondo — OTP wale email se match */
export function findPasswordInBlock(block: GmailPayTaskBlock, targetEmail: string): string | null {
  for (const part of block.textParts) {
    const partEmail = extractGmailPayEmail(part);
    const partPass = extractGmailPayPassword(part);
    if (!partPass) continue;
    if (!partEmail || partEmail === targetEmail) return partPass;
  }
  return extractGmailPayPassword(block.textParts.join("\n"));
}

export function isGmailPayTaskStart(text: string): boolean {
  const email = extractGmailPayEmail(text);
  const password = extractGmailPayPassword(text);
  if (email && password) return true;
  if ((REGISTER_TASK_RE.test(text) || ENABLE_2FA_TASK_RE.test(text)) && email) return true;
  return false;
}

/** QR dene ke baad OTP + time left = turant save (app password se pehle) */
export function isGmailPaySaveTriggerMessage(text: string): boolean {
  if (!OTP_CODE_RE.test(text)) return false;
  if (!OTP_TIME_LEFT_RE.test(text)) return false;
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

/** Gmail Pay blocks — task → user QR → OTP/time-left message */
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

    if (text && isGmailPaySaveTriggerMessage(text)) {
      current.saveMessageId = item.id;
    }
  }

  if (current) blocks.push(current);
  return blocks;
}

/** Block mein sab OTP save triggers — last wala final (Refresh OTP / naya QR) */
export function getLatestSaveMessageId(block: GmailPayTaskBlock): number | null {
  let latest: number | null = null;
  for (const item of block.sequence) {
    const text = item.text ?? "";
    if (text && isGmailPaySaveTriggerMessage(text)) {
      latest = item.id;
    }
  }
  return latest;
}

/** Save trigger se pehle ka last QR = sahi 2FA secret (us OTP cycle ka) */
export function pickQrBeforeSave(block: GmailPayTaskBlock, saveMessageId?: number): number | null {
  const targetSaveId = saveMessageId ?? block.saveMessageId ?? getLatestSaveMessageId(block);
  if (block.qrPhotoIds.length === 0 || !targetSaveId) return null;

  const saveIdx = block.sequence.findIndex(m => m.id === targetSaveId);
  if (saveIdx < 0) return block.qrPhotoIds.at(-1) ?? null;

  const beforeSave = block.qrPhotoIds.filter(qrId => {
    const qrIdx = block.sequence.findIndex(m => m.id === qrId);
    return qrIdx >= 0 && qrIdx < saveIdx;
  });

  return beforeSave.at(-1) ?? null;
}

export type GmailPayImageDownloader = (messageId: number) => Promise<Buffer | null>;

/**
 * Gmail Pay — sirf 3 cheez save: Gmail, Pass, QR se 2FA secret.
 * Bot ka OTP message (har task alag email/code) = Gmail source of truth.
 * Password task block se. QR se 2FA secret.
 */
export async function parseGmailPayTasks(
  items: TelegramMessageItem[],
  processedIds: Set<number>,
  _savedEmails: Set<string>,
  downloadImage: GmailPayImageDownloader,
): Promise<GmailPayParsedRow[]> {
  const blocks = splitGmailPayBlocks(items);
  const rows: GmailPayParsedRow[] = [];
  const { extractTwoFaFromQrImage } = await import("../telegramQr.js");

  for (const block of blocks) {
    const saveMessageId = getLatestSaveMessageId(block);
    if (!saveMessageId) continue;
    // Har naye OTP (Refresh / naya QR) par dubara save — pehle wala skip mat karo
    if (processedIds.has(saveMessageId)) continue;

    const saveMsg = block.sequence.find(m => m.id === saveMessageId);
    const email = saveMsg?.text ? extractGmailPayEmail(saveMsg.text) : null;
    if (!email) continue;

    const password = findPasswordInBlock(block, email);
    if (!password) continue;

    const qrId = pickQrBeforeSave(block, saveMessageId);
    if (!qrId) continue;

    const buffer = await downloadImage(qrId);
    if (!buffer) continue;

    const twoFa = await extractTwoFaFromQrImage(buffer);
    if (!twoFa) continue;

    rows.push({
      email,
      password,
      twoFa,
      completionMessageId: saveMessageId,
      messageIds: [...new Set([...block.messageIds, saveMessageId, qrId])],
    });
  }

  return rows;
}

/** @deprecated */
export function parseGmailPayCompletions(
  _items: TelegramMessageItem[],
  _processedIds: Set<number>,
  _savedEmails: Set<string>,
): GmailPayParsedRow[] {
  return [];
}

// Back-compat aliases for tests
export const isGmailPayHoldMessage = isGmailPaySaveTriggerMessage;
export const pickQrBeforeHold = pickQrBeforeSave;
