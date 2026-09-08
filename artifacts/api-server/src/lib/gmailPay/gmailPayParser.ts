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
  saveMessageId?: number;
  holdMessageId?: number;
};

const GMAIL_RE = /([a-zA-Z0-9._%+\-]+@(?:gmail\.com|googlemail\.com))/i;

const EMAIL_LINE =
  /(?:^|\n)\s*(?:📧\s*)?email\s*:\s*(\S+@(?:gmail\.com|googlemail\.com))/im;

const PASSWORD_LINE =
  /(?:^|\n)\s*password\s*:\s*(\S+)/im;

const REGISTER_TASK_RE = /register\s+account\s+and\s+get/i;
const ENABLE_2FA_TASK_RE = /enable\s+2fa\s+for\s+this\s+account/i;

const OTP_CODE_RE = /otp\s*code\s*:\s*(\d{4,8})/i;
const OTP_TIME_LEFT_RE =
  /time\s+left\s+(?:for\s+)?(?:current\s+)?otp\s*code?/i;

/** Bot hold reward — screenshot format:
 *  beluwiqepu12@gmail.com
 *  0.27$ credited to hold
 *  Funds will be transferred to the main balance after 3-day hold.
 */
const HOLD_CREDITED_RE = /credit(?:ed)?\s+to\s+hold/i;
const HOLD_AMOUNT_RE = /\d+(?:\.\d+)?\s*\$\s*credit(?:ed)?\s+to\s+hold/i;
const HOLD_3DAY_RE = /(?:after\s+)?3[\s-]*day\s+hold/i;
const HOLD_FUNDS_RE = /funds will be transferred to the main balance/i;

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

/** Phase 1: OTP + time left → Gmail + Pass save (2FA baad mein) */
export function isGmailPayOtpPhaseMessage(text: string): boolean {
  if (!OTP_CODE_RE.test(text)) return false;
  if (!OTP_TIME_LEFT_RE.test(text)) return false;
  return Boolean(extractGmailPayEmail(text));
}

/** Phase 2: reward credited to hold → QR upar se 2FA save */
export function isGmailPayHoldMessage(text: string): boolean {
  const normalized = text.replace(/\r/g, "").trim();
  if (!normalized) return false;
  if (isGmailPayOtpPhaseMessage(normalized)) return false;

  if (HOLD_CREDITED_RE.test(normalized)) return true;
  if (HOLD_AMOUNT_RE.test(normalized)) return true;
  if (HOLD_3DAY_RE.test(normalized) && HOLD_FUNDS_RE.test(normalized)) return true;

  return false;
}

/** Hold message se email — pehli line par sirf gmail bhi ho sakta hai */
export function extractHoldMessageEmail(text: string): string | null {
  return extractGmailPayEmail(text);
}

/** @deprecated alias */
export const isGmailPaySaveTriggerMessage = isGmailPayOtpPhaseMessage;

export function parseFieldsFromText(text: string): {
  email?: string;
  password?: string;
} {
  const email = extractGmailPayEmail(text) ?? undefined;
  const password = extractGmailPayPassword(text) ?? undefined;
  return { email, password };
}

export function resolveBlockEmail(block: GmailPayTaskBlock, hintText?: string): string | null {
  if (hintText) {
    const fromHint = extractGmailPayEmail(hintText);
    if (fromHint) return fromHint;
  }
  for (let i = block.sequence.length - 1; i >= 0; i--) {
    const text = block.sequence[i]?.text ?? "";
    if (text && isGmailPayOtpPhaseMessage(text)) {
      const e = extractGmailPayEmail(text);
      if (e) return e;
    }
  }
  for (const part of block.textParts) {
    const e = extractGmailPayEmail(part);
    if (e) return e;
  }
  return null;
}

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

    if (text && isGmailPayOtpPhaseMessage(text)) {
      current.saveMessageId = item.id;
    }
    if (text && isGmailPayHoldMessage(text)) {
      current.holdMessageId = item.id;
    }
  }

  if (current) blocks.push(current);
  return blocks;
}

export function getLatestOtpMessageId(block: GmailPayTaskBlock): number | null {
  let latest: number | null = null;
  for (const item of block.sequence) {
    const text = item.text ?? "";
    if (text && isGmailPayOtpPhaseMessage(text)) {
      latest = item.id;
    }
  }
  return latest;
}

/** @deprecated */
export const getLatestSaveMessageId = getLatestOtpMessageId;

export function getLatestHoldMessageId(block: GmailPayTaskBlock): number | null {
  let latest: number | null = null;
  for (const item of block.sequence) {
    const text = item.text ?? "";
    if (text && isGmailPayHoldMessage(text)) {
      latest = item.id;
    }
  }
  return block.holdMessageId ?? latest;
}

/** Credit-to-hold ke turant upar wala user QR = final sahi 2FA */
export function pickQrBeforeHoldMessage(block: GmailPayTaskBlock, holdMessageId: number): number | null {
  const holdIdx = block.sequence.findIndex(m => m.id === holdMessageId);
  if (holdIdx <= 0) return null;

  for (let i = holdIdx - 1; i >= 0; i--) {
    const item = block.sequence[i];
    if (item?.isOutgoing && item.hasMedia) return item.id;
  }
  return null;
}

/** @deprecated */
export function pickQrBeforeSave(block: GmailPayTaskBlock, saveMessageId?: number): number | null {
  const holdId = saveMessageId ?? getLatestHoldMessageId(block);
  if (holdId) return pickQrBeforeHoldMessage(block, holdId);
  return block.qrPhotoIds.at(-1) ?? null;
}

/** @deprecated alias */
export const pickQrBeforeHold = pickQrBeforeHoldMessage;

export type GmailPayImageDownloader = (messageId: number) => Promise<Buffer | null>;

/**
 * Gmail Pay two-phase save:
 * 1) OTP message → Gmail + Pass (app password se pehle backup)
 * 2) Credit to hold → QR upar se 2FA secret (final sahi QR)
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
    const holdMessageId = getLatestHoldMessageId(block);
    const otpMessageId = getLatestOtpMessageId(block);

    // Phase 2 first — agar hold + QR ready ho to ek saath poora row
    if (holdMessageId && !processedIds.has(holdMessageId)) {
      const holdMsg = block.sequence.find(m => m.id === holdMessageId);
      const email = resolveBlockEmail(block, holdMsg?.text ?? undefined);
      const password = email ? findPasswordInBlock(block, email) : null;
      const qrId = pickQrBeforeHoldMessage(block, holdMessageId);

      if (email && password && qrId) {
        const buffer = await downloadImage(qrId);
        if (buffer) {
          const twoFa = await extractTwoFaFromQrImage(buffer);
          if (twoFa) {
            rows.push({
              email,
              password,
              twoFa,
              completionMessageId: holdMessageId,
              messageIds: [...new Set([...block.messageIds, holdMessageId, qrId])],
            });
          }
        }
      }
    }

    // Phase 1: OTP → Gmail + Pass (2FA baad mein hold se aayega)
    if (otpMessageId && !processedIds.has(otpMessageId)) {
      const otpMsg = block.sequence.find(m => m.id === otpMessageId);
      const email = resolveBlockEmail(block, otpMsg?.text);
      const password = email ? findPasswordInBlock(block, email) : null;

      if (email && password) {
        rows.push({
          email,
          password,
          twoFa: "",
          completionMessageId: otpMessageId,
          messageIds: [...new Set([...block.messageIds, otpMessageId])],
        });
      }
    }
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
