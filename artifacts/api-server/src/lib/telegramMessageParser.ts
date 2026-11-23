import type { TelegramExcelRow } from "./telegramExcel.js";
import { getTelegramUtils } from "./telegramLoader.js";
import { extractTwoFaFromImage, type TelegramOcrSession } from "./telegramOcr.js";
import { mapWithConcurrency } from "./mapWithConcurrency.js";
import { TELEGRAM_SYNC_TASK_CONCURRENCY } from "./telegramSyncConfig.js";

export type TelegramMessageItem = {
  id: number;
  text?: string;
  hasMedia: boolean;
  /** true = tumne bheja (QR screenshot), false = bot */
  isOutgoing: boolean;
};

export type ImageDownloader = (messageId: number) => Promise<Buffer | null>;

/**
 * Bot formats:
 *   Task: user@gmail.com
 *   Task (Gmail): user@gmail.com
 */
const TASK_GMAIL_LINE =
  /task\s*(?:\(\s*gmail\s*\))?\s*:\s*([a-zA-Z0-9._%+\-]+@(?:gmail\.com|googlemail\.com))/i;
const TASK_PASSWORD_LINE = /task\s*password\s*:\s*(\S+)/i;

export type TaskBlock = {
  taskMessageId: number;
  messageIds: number[];
  /** User QR screenshots in chronological order */
  qrPhotoIds: number[];
  textParts: string[];
  /** Block messages in order — bot validation ke liye */
  sequence: TelegramMessageItem[];
};

/** QR ke turant baad ki bot messages — agla user QR aane tak */
export function messageText(msg: {
  text?: string;
  message?: string | null;
  rawText?: string;
}): string {
  const fromMessage = typeof msg.message === "string" ? msg.message.trim() : "";
  const fromRaw = typeof msg.rawText === "string" ? msg.rawText.trim() : "";
  const fromText = typeof msg.text === "string" ? msg.text.trim() : "";
  return fromMessage || fromRaw || fromText;
}

export function isTaskStartMessage(text: string): boolean {
  if (isTaskGmailMessage(text)) return true;
  const f = parseFieldsFromText(text);
  return Boolean(f.email && f.password);
}

export function isTaskGmailMessage(text: string): boolean {
  return TASK_GMAIL_LINE.test(text);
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

export function parseFieldsFromText(text: string): { email?: string; password?: string } {
  const email = extractGmail(text);
  const password = extractPassword(text);
  return {
    ...(email ? { email } : {}),
    ...(password ? { password } : {}),
  };
}

function messageHasMedia(msg: {
  photo?: unknown;
  document?: unknown;
  media?: unknown;
}): boolean {
  if (msg.photo || msg.document) return true;
  const media = msg.media as { className?: string } | undefined;
  if (media?.className === "MessageMediaPhoto") return true;
  if (media?.className === "MessageMediaDocument") {
    const doc = msg.document as { mimeType?: string } | undefined;
    return Boolean(doc?.mimeType?.startsWith("image/"));
  }
  return Boolean(msg.media);
}

/**
 * Har "Task: email@gmail.com" (ya Task (Gmail):) = naya block.
 * Uske neeche jo bhi aaye (jab tak agla Task na aaye) = usi task ka.
 * QR = sirf USER ka photo (outgoing) task message ke baad.
 */
function splitBlocks(items: TelegramMessageItem[]): TaskBlock[] {
  const sorted = [...items].sort((a, b) => a.id - b.id);
  const blocks: TaskBlock[] = [];
  let current: TaskBlock | null = null;

  for (const item of sorted) {
    const text = item.text ?? "";

    if (text && isTaskStartMessage(text)) {
      const newFields = parseFieldsFromText(text);
      if (current) {
        const curFields = parseFieldsFromText(current.textParts.join("\n"));
        const sameEmail =
          newFields.email
          && curFields.email
          && newFields.email.toLowerCase() === curFields.email.toLowerCase();
        // Bot kabhi same task dubara bhejta hai (wrong QR ke baad) — block mat todo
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
  }

  if (current) blocks.push(current);
  return blocks;
}

/** QR ke turant baad ki bot messages — agla user QR aane tak */
function botTextAfterQr(sequence: TelegramMessageItem[], qrIndex: number): string {
  const parts: string[] = [];
  for (let i = qrIndex + 1; i < sequence.length; i++) {
    const item = sequence[i];
    if (item.isOutgoing && item.hasMedia) break;
    if (!item.isOutgoing && item.text) parts.push(item.text);
  }
  return parts.join("\n");
}

function scoreQrValidation(botText: string): number {
  const t = botText.toLowerCase();
  let score = 0;
  if (/scanning qr code/.test(t)) score += 1;
  if (/checking your app password/.test(t)) score += 3;
  if (/app password verified/.test(t)) score += 5;
  if (/account submitted with 2fa/.test(t)) score += 8;
  if (/wrong account|wrong qr|does not belong|not belong|found in qr:\s*wrong/.test(t)) {
    score -= 20;
  }
  return score;
}

const BOT_SUCCESS_RE = /app\s+password\s+verified|account\s+submitted\s+with\s+2fa/i;
const BOT_WRONG_RE = /wrong\s+account|wrong\s+qr|does\s+not\s+belong|not\s+belong|found\s+in\s+qr\s*:\s*wrong/i;

function qrBotFeedback(botText: string): { rejected: boolean; confirmed: boolean } {
  const t = botText.toLowerCase();
  const confirmed = BOT_SUCCESS_RE.test(t);
  const rejected = BOT_WRONG_RE.test(t) && !confirmed;
  return { rejected, confirmed };
}

/**
 * Multiple QR ho to bot-confirmed wala scan karo.
 * "App Password Verified" / "Account Submitted with 2FA" ke turant upar wala QR.
 * Galat QR (Wrong Account) kabhi mat lo — pehle wala fallback hata diya.
 */
export function pickQrPhotoIdsToScan(block: TaskBlock): number[] {
  const qrIndices: number[] = [];
  for (let i = 0; i < block.sequence.length; i++) {
    const item = block.sequence[i];
    if (item.isOutgoing && item.hasMedia && item.id > block.taskMessageId) {
      qrIndices.push(i);
    }
  }

  if (qrIndices.length === 0) return [];
  if (qrIndices.length === 1) {
    const id = block.sequence[qrIndices[0]!]?.id;
    return id ? [id] : [];
  }

  const confirmed: number[] = [];
  const notRejected: number[] = [];

  for (const idx of qrIndices) {
    const item = block.sequence[idx];
    if (!item) continue;
    const feedback = qrBotFeedback(botTextAfterQr(block.sequence, idx));
    if (feedback.rejected) continue;
    notRejected.push(idx);
    if (feedback.confirmed) confirmed.push(idx);
  }

  // Bot ne success likha — last (sabse naya sahi) QR
  if (confirmed.length > 0) {
    const pick = confirmed[confirmed.length - 1]!;
    const id = block.sequence[pick]?.id;
    return id ? [id] : [];
  }

  // Score fallback — kabhi pehla QR mat lo jab reject/success unclear ho
  let bestScore = Number.NEGATIVE_INFINITY;
  let bestIdx: number | null = null;
  for (const idx of notRejected.length ? notRejected : qrIndices) {
    const score = scoreQrValidation(botTextAfterQr(block.sequence, idx));
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }
  if (bestIdx !== null && bestScore >= 5) {
    const id = block.sequence[bestIdx]?.id;
    return id ? [id] : [];
  }

  // Last resort: last uploaded non-rejected QR (retry usually sahi hota hai)
  const tryOrder = (notRejected.length ? notRejected : qrIndices).slice().reverse();
  return tryOrder
    .map(idx => block.sequence[idx]?.id)
    .filter((id): id is number => typeof id === "number");
}

export function analyzeTaskItems(
  items: TelegramMessageItem[],
  processedIds?: Set<number>,
): {
  taskGmailMessages: number;
  totalBlocks: number;
  pendingBlocks: number;
  pendingWithQr: number;
  skippedProcessed: number;
} {
  const taskGmailMessages = items.filter(i => i.text && isTaskStartMessage(i.text)).length;
  const allBlocks = splitBlocks(items);
  const pending = allBlocks.filter(b => {
    if (processedIds?.has(b.taskMessageId)) return false;
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  });
  return {
    taskGmailMessages,
    totalBlocks: allBlocks.length,
    pendingBlocks: pending.length,
    pendingWithQr: pending.filter(b => b.qrPhotoIds.length > 0).length,
    skippedProcessed: allBlocks.filter(b => processedIds?.has(b.taskMessageId)).length,
  };
}

async function extractTwoFaForBlock(
  block: TaskBlock,
  downloadImage: ImageDownloader,
  ocr?: TelegramOcrSession,
): Promise<string | null> {
  const qrIds = pickQrPhotoIdsToScan(block);
  for (const msgId of qrIds) {
    const buffer = await downloadImage(msgId);
    if (!buffer) continue;
    const secret = await extractTwoFaFromImage(buffer, ocr);
    if (secret) return secret;
  }

  return null;
}

async function blockToRow(
  block: TaskBlock,
  downloadImage: ImageDownloader,
  ocr?: TelegramOcrSession,
): Promise<TelegramExcelRow | null> {
  const combined = block.textParts.join("\n");
  const fields = parseFieldsFromText(combined);

  if (!fields.email || !fields.password) return null;
  if (block.qrPhotoIds.length === 0) return null;

  const twoFa = await extractTwoFaForBlock(block, downloadImage, ocr);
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
  skippedDuplicateMessageIds: number[];
  incompleteBlocks: number;
  pendingTotal: number;
  processedThisRun: number;
  tasksRemaining: number;
};

type BlockParseOutcome =
  | { kind: "duplicate"; block: TaskBlock }
  | { kind: "incomplete"; block: TaskBlock }
  | { kind: "row"; block: TaskBlock; row: TelegramExcelRow };

export async function parseTaskMessages(
  messages: TelegramMessageItem[],
  processedIds: Set<number>,
  downloadImage: ImageDownloader,
  onProgress?: (done: number, total: number) => void,
  knownEmails?: Set<string>,
  maxTasksPerRun = 100,
  onRowParsed?: (row: TelegramExcelRow) => void | Promise<void>,
  ocr?: TelegramOcrSession,
  taskConcurrency = TELEGRAM_SYNC_TASK_CONCURRENCY,
): Promise<ParseTaskResult> {
  const allBlocks = splitBlocks(messages);
  const pendingBlocks = allBlocks.filter(b => {
    if (processedIds.has(b.taskMessageId)) return false;
    const f = parseFieldsFromText(b.textParts.join("\n"));
    return f.email && f.password;
  });

  const blocks = pendingBlocks.slice(0, maxTasksPerRun);
  const tasksRemaining = Math.max(0, pendingBlocks.length - blocks.length);

  const seenEmails = new Set(knownEmails ?? []);
  const rows: TelegramExcelRow[] = [];
  const skippedDuplicateMessageIds: number[] = [];
  let incompleteBlocks = 0;

  const preDup: TaskBlock[] = [];
  for (const block of blocks) {
    const fields = parseFieldsFromText(block.textParts.join("\n"));
    const email = fields.email?.toLowerCase();
    if (email && seenEmails.has(email)) {
      skippedDuplicateMessageIds.push(...block.messageIds);
      continue;
    }
    if (email) seenEmails.add(email);
    preDup.push(block);
  }

  let progressDone = blocks.length - preDup.length;
  onProgress?.(progressDone, blocks.length);

  let emitChain = Promise.resolve();
  const emitRow = (row: TelegramExcelRow) => {
    const next = emitChain.then(() => onRowParsed?.(row));
    emitChain = next.then(() => undefined, () => undefined);
    return next;
  };

  const parsed = await mapWithConcurrency(preDup, taskConcurrency, async (block) => {
    try {
      const row = await blockToRow(block, downloadImage, ocr);
      if (!row) return { kind: "incomplete", block } satisfies BlockParseOutcome;
      await emitRow(row);
      return { kind: "row", block, row } satisfies BlockParseOutcome;
    } finally {
      progressDone += 1;
      onProgress?.(progressDone, blocks.length);
    }
  });

  parsed.sort((a, b) => a.block.taskMessageId - b.block.taskMessageId);

  for (const outcome of parsed) {
    if (outcome.kind === "incomplete") {
      incompleteBlocks += 1;
      continue;
    }
    rows.push(outcome.row);
  }

  return {
    rows,
    skippedDuplicateMessageIds,
    incompleteBlocks,
    pendingTotal: pendingBlocks.length,
    processedThisRun: blocks.length,
    tasksRemaining,
  };
}

export function toMessageItems(
  messages: Array<{
    id?: number;
    text?: string;
    message?: string | null;
    rawText?: string;
    photo?: unknown;
    document?: unknown;
    media?: unknown;
    out?: boolean;
    fromId?: unknown;
    senderId?: unknown;
  }>,
  opts?: { myUserId?: string },
): TelegramMessageItem[] {
  let resolveOutgoing: (msg: { out?: boolean; fromId?: unknown; senderId?: unknown }) => boolean;
  if (opts?.myUserId) {
    const myId = opts.myUserId;
    resolveOutgoing = (msg) => {
      if (msg.out === true) return true;
      const from = msg.fromId ?? msg.senderId;
      if (!from) return false;
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return getTelegramUtils().getPeerId(from as any).toString() === myId;
      } catch {
        return false;
      }
    };
  } else {
    resolveOutgoing = (msg) => Boolean(msg.out);
  }

  return messages.map(msg => {
    const id = msg.id ?? 0;
    const text = messageText(msg);
    return {
      id,
      ...(text ? { text } : {}),
      hasMedia: messageHasMedia(msg),
      isOutgoing: resolveOutgoing(msg),
    };
  });
}

export function countTaskBlocks(
  items: TelegramMessageItem[],
  processedIds?: Set<number>,
): number {
  return analyzeTaskItems(items, processedIds).pendingBlocks;
}

export function countBlocksWithQr(
  items: TelegramMessageItem[],
  processedIds?: Set<number>,
): number {
  return analyzeTaskItems(items, processedIds).pendingWithQr;
}
