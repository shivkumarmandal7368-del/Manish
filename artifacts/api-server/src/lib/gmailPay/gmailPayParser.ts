import type { TelegramMessageItem } from "../telegramMessageParser.js";

export type GmailPayParsedRow = {
  email: string;
  password: string;
  twoFa?: string;
  appPassword: string;
  completionMessageId: number;
  messageIds: number[];
};

const GMAIL_RE = /([a-zA-Z0-9._%+\-]+@(?:gmail\.com|googlemail\.com))/i;

const COMPLETE_RE =
  /app\s*password\s*(?:verified|saved|created|added|generated|success)|account\s*(?:saved|submitted|created|completed)|task\s*(?:completed|done|saved|finished|success)|gmail\s*pay\s*(?:saved|complete|success)|successfully\s*(?:saved|created|submitted)/i;

const TASK_START_RE =
  /(?:gmail\s*pay|new\s*task|start\s*task|task\s*(?:\(\s*gmail\s*\))?\s*:)/i;

const APP_PASSWORD_VALUE_RE =
  /\b([a-z]{4}(?:\s+[a-z]{4}){3})\b/i;

const APP_PASSWORD_LINE_RE =
  /app\s*password\s*[:\-]\s*([a-z0-9\s]{16,})/i;

const PASSWORD_LINE_RE =
  /(?:task\s*)?password\s*[:\-]\s*(\S+)/i;

const TWO_FA_LINE_RE =
  /(?:2fa|two\s*fa|totp|authenticator)\s*(?:secret\s*)?[:\-]\s*([A-Z2-7=\s]{8,})/i;

const OTPAUTH_RE = /otpauth:\/\/totp\/[^?\s]+\?[^"\s]*secret=([A-Z2-7]+)/i;

function extractEmail(text: string): string | null {
  const line = text.match(/(?:^|\n)\s*(?:📧\s*)?(?:e-?mail|gmail)\s*[:\-]\s*(\S+@(?:gmail\.com|googlemail\.com))/im);
  if (line?.[1]) return line[1].toLowerCase();
  const any = text.match(GMAIL_RE);
  return any?.[1]?.toLowerCase() ?? null;
}

function extractPassword(text: string): string | null {
  const m = text.match(PASSWORD_LINE_RE);
  if (m?.[1]) return m[1].trim().replace(/[`'"]/g, "");
  return null;
}

function normalizeAppPassword(raw: string): string | null {
  const compact = raw.replace(/\s+/g, "").toLowerCase();
  if (/^[a-z]{16}$/.test(compact)) {
    return `${compact.slice(0, 4)} ${compact.slice(4, 8)} ${compact.slice(8, 12)} ${compact.slice(12, 16)}`;
  }
  return null;
}

function extractAppPassword(text: string): string | null {
  const line = text.match(APP_PASSWORD_LINE_RE);
  if (line?.[1]) {
    const norm = normalizeAppPassword(line[1]);
    if (norm) return norm;
  }
  const groups = text.match(APP_PASSWORD_VALUE_RE);
  if (groups?.[1]) {
    const norm = normalizeAppPassword(groups[1]);
    if (norm) return norm;
  }
  return null;
}

function extractTwoFa(text: string): string | null {
  const otp = text.match(OTPAUTH_RE);
  if (otp?.[1]) return otp[1].replace(/\s+/g, "").toUpperCase();
  const line = text.match(TWO_FA_LINE_RE);
  if (line?.[1]) return line[1].replace(/\s+/g, "").toUpperCase();
  return null;
}

function isCompletionMessage(text: string): boolean {
  const t = text.toLowerCase();
  if (!COMPLETE_RE.test(t)) return false;
  return Boolean(extractEmail(text) || extractAppPassword(text) || /app\s*password/i.test(t));
}

function isTaskStart(text: string): boolean {
  if (!/@gmail\.com/i.test(text) && !TASK_START_RE.test(text)) return false;
  if (TASK_START_RE.test(text)) return true;
  if (/gmail\s*pay/i.test(text) && extractEmail(text)) return true;
  if (extractEmail(text) && extractPassword(text)) return true;
  return false;
}

function parseBlock(sequence: TelegramMessageItem[], completionIdx: number): GmailPayParsedRow | null {
  const completion = sequence[completionIdx];
  if (!completion?.text) return null;

  const parts: string[] = [];
  const messageIds: number[] = [];

  for (let i = completionIdx; i >= 0 && parts.length < 30; i--) {
    const item = sequence[i];
    if (!item) continue;
    if (item.text) parts.unshift(item.text);
    messageIds.unshift(item.id);
    if (i < completionIdx && isTaskStart(item.text ?? "")) break;
  }

  const combined = parts.join("\n");
  const email = extractEmail(combined);
  const password = extractPassword(combined);
  const appPassword = extractAppPassword(combined);
  const twoFa = extractTwoFa(combined) ?? undefined;

  if (!email || !password || !appPassword) return null;

  return {
    email,
    password,
    twoFa,
    appPassword,
    completionMessageId: completion.id,
    messageIds: [...new Set(messageIds)],
  };
}

/** Gmail Pay bot — task delete hone se pehle completion messages se save. */
export function parseGmailPayCompletions(
  items: TelegramMessageItem[],
  processedIds: Set<number>,
  savedEmails: Set<string>,
): GmailPayParsedRow[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const rows: GmailPayParsedRow[] = [];
  const seenEmails = new Set(savedEmails);

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    if (!item?.text || item.isOutgoing) continue;
    if (processedIds.has(item.id)) continue;
    if (!isCompletionMessage(item.text)) continue;

    const row = parseBlock(sorted, i);
    if (!row) continue;
    if (seenEmails.has(row.email.toLowerCase())) {
      continue;
    }
    seenEmails.add(row.email.toLowerCase());
    rows.push(row);
  }

  return rows;
}

export function parseFieldsFromText(text: string): {
  email?: string;
  password?: string;
  appPassword?: string;
  twoFa?: string;
} {
  const email = extractEmail(text) ?? undefined;
  const password = extractPassword(text) ?? undefined;
  const appPassword = extractAppPassword(text) ?? undefined;
  const twoFa = extractTwoFa(text) ?? undefined;
  return { email, password, appPassword, twoFa };
}
