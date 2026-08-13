/** Parse bot messages for new Gmail creation tasks (separate from Telegram→Excel QR flow). */

export interface GmailCreateTask {
  id: string;
  messageId: number;
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  recoveryEmail?: string;
  rawText: string;
  createdAt: number;
}

export interface TelegramMsgItem {
  id: number;
  text: string;
  date?: number;
}

const CREATE_START = /^(?:create\s*gmail|gmail\s*create|create)\s*:?\s*/i;

export function isGmailCreateStart(text: string): boolean {
  const t = text.trim();
  if (CREATE_START.test(t) && /@gmail\.com/i.test(t)) return true;
  if (/^create\s*gmail\b/i.test(t)) return true;
  return /^create\s*:\s*\S+@gmail\.com/i.test(t);
}

function field(text: string, patterns: RegExp[]): string | undefined {
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return undefined;
}

export function parseGmailCreateBlock(text: string, messageId: number): GmailCreateTask | null {
  const raw = text.trim();
  if (!raw) return null;

  let email = field(raw, [
    /(?:^|\n)\s*email\s*:\s*(\S+@gmail\.com)/i,
    /create\s*:\s*(\S+@gmail\.com)/i,
    /gmail\s*create\s*:\s*(\S+@gmail\.com)/i,
    /(?!.*\n)(\S+@gmail\.com)/i,
  ]);

  if (!email && CREATE_START.test(raw)) {
    const inline = raw.replace(CREATE_START, "").trim().split(/\s+/)[0];
    if (inline && /@gmail\.com/i.test(inline)) email = inline;
  }

  const password = field(raw, [
    /(?:^|\n)\s*(?:password|pass|task\s*password)\s*:\s*(\S+)/i,
  ]);

  if (!email || !password) return null;

  const firstName = field(raw, [/(?:^|\n)\s*(?:first(?:\s*name)?|fname)\s*:\s*(.+)/i]);
  const lastName = field(raw, [/(?:^|\n)\s*(?:last(?:\s*name)?|lname)\s*:\s*(.+)/i]);
  const recoveryEmail = field(raw, [/(?:^|\n)\s*(?:recovery|backup)\s*:\s*(\S+@\S+)/i]);

  const fullName = field(raw, [/(?:^|\n)\s*name\s*:\s*(.+)/i]);
  let first = firstName;
  let last = lastName;
  if (fullName && !first) {
    const parts = fullName.split(/\s+/);
    first = parts[0];
    last = parts.slice(1).join(" ") || undefined;
  }

  return {
    id: `vd-${messageId}`,
    messageId,
    email: email.toLowerCase(),
    password,
    firstName: first,
    lastName: last,
    recoveryEmail,
    rawText: raw,
    createdAt: Date.now(),
  };
}

export function parseGmailCreateMessages(
  items: TelegramMsgItem[],
  processedIds: Set<number>,
): { tasks: GmailCreateTask[]; scanned: number; skipped: number } {
  const tasks: GmailCreateTask[] = [];
  let skipped = 0;

  for (const item of items) {
    if (processedIds.has(item.id)) {
      skipped += 1;
      continue;
    }
    const text = item.text?.trim() ?? "";
    if (!isGmailCreateStart(text)) continue;
    const task = parseGmailCreateBlock(text, item.id);
    if (task) tasks.push(task);
  }

  return { tasks, scanned: items.length, skipped };
}
