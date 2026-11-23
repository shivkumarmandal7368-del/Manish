import type { TelegramExcelRow } from "./telegramExcel.js";
import { checkEmailsViaCheckgmail } from "./checkgmailSlow.js";
import type { EmailResult } from "./emailVerifier.js";
import {
  readTelegramWorkbook,
  writeTelegramWorkbook,
  type TelegramWorkbookData,
} from "./telegramWorkbook.js";
import { telegramLog } from "./telegramLogger.js";
import { patchTelegramSyncProgress } from "./telegramSyncProgress.js";

export type TelegramSmtpSnapshot = {
  smtpValid: number;
  smtpInvalid: number;
  totalValid: number;
  totalInvalid: number;
};

function emailsOf(rows: string[][]): Set<string> {
  const set = new Set<string>();
  for (const row of rows) {
    const email = String(row[0] ?? "").toLowerCase();
    if (email) set.add(email);
  }
  return set;
}

export function snapshotFromWorkbook(wb: TelegramWorkbookData): TelegramSmtpSnapshot {
  return {
    smtpValid: wb.smtpValid.length,
    smtpInvalid: wb.smtpInvalid.length,
    totalValid: wb.totalValid.length,
    totalInvalid: wb.totalInvalid.length,
  };
}

export async function getTelegramSmtpSnapshot(): Promise<TelegramSmtpSnapshot> {
  return snapshotFromWorkbook(await readTelegramWorkbook());
}

/** Sirf is telegram ke SMTP valid/invalid. Total ledger same rehta hai. */
export async function clearTelegramSessionSmtp(): Promise<void> {
  const wb = await readTelegramWorkbook();
  wb.smtpValid = [];
  wb.smtpInvalid = [];
  await writeTelegramWorkbook(wb);
  await telegramLog("info", "smtp", "SMTP check reset — is telegram ke valid/invalid clear");
}

/** Saare telegrams ka jama hua total. Current SMTP check same rehta hai. */
export async function clearTelegramTotalResults(): Promise<void> {
  const wb = await readTelegramWorkbook();
  wb.totalValid = [];
  wb.totalInvalid = [];
  await writeTelegramWorkbook(wb);
  await telegramLog("info", "smtp", "Total valid + total invalid reset");
}

/**
 * Is sync ki rows — checkgmail.online Slow (Realtime).
 * Valid = Live only. Verify, Disabled, Not Exist = Invalid.
 * Total panel = purane totals + naye emails (duplicate email dubara add nahi).
 */
export async function runTelegramSmtpCheck(
  rows: TelegramExcelRow[],
  signal?: AbortSignal,
): Promise<TelegramSmtpSnapshot> {
  const wb = await readTelegramWorkbook();
  const alreadyTotal = new Set([...emailsOf(wb.totalValid), ...emailsOf(wb.totalInvalid)]);

  const unique: TelegramExcelRow[] = [];
  const seenRun = new Set<string>();
  for (const row of rows) {
    const email = row.email.toLowerCase();
    if (!email || seenRun.has(email)) continue;
    seenRun.add(email);
    unique.push(row);
  }

  wb.smtpValid = [];
  wb.smtpInvalid = [];

  if (unique.length === 0) {
    await writeTelegramWorkbook(wb);
    return snapshotFromWorkbook(wb);
  }

  const byEmail = new Map(unique.map(row => [row.email.toLowerCase(), row]));
  let checked = 0;

  const place = (verdict: EmailResult) => {
    const cred = byEmail.get(verdict.email.toLowerCase());
    if (!cred) return;
    const reason = verdict.reason || "Unknown";
    const line = [cred.email, cred.password, cred.twoFa, reason];
    const email = cred.email.toLowerCase();
    const valid = verdict.status === "live";

    if (valid) wb.smtpValid.push(line);
    else wb.smtpInvalid.push(line);

    if (!alreadyTotal.has(email)) {
      if (valid) wb.totalValid.push(line);
      else wb.totalInvalid.push(line);
      alreadyTotal.add(email);
    }

    checked += 1;
    patchTelegramSyncProgress({
      phase: "smtp",
      message: `checkgmail slow — ${checked}/${unique.length} (Valid ${wb.smtpValid.length}, Disabled ${wb.smtpInvalid.length})`,
      smtpValid: wb.smtpValid.length,
      smtpInvalid: wb.smtpInvalid.length,
      totalValid: wb.totalValid.length,
      totalInvalid: wb.totalInvalid.length,
    });
  };

  patchTelegramSyncProgress({
    phase: "smtp",
    message: `checkgmail slow — 0/${unique.length}`,
  });

  try {
    await checkEmailsViaCheckgmail(unique.map(row => row.email), (verdict) => {
      if (signal?.aborted) return;
      place(verdict);
    }, signal);
  } finally {
    if (!signal?.aborted) {
      const fresh = await readTelegramWorkbook();
      wb.telegram = fresh.telegram;
      await writeTelegramWorkbook(wb);
    }
  }

  const snap = snapshotFromWorkbook(wb);
  await telegramLog(
    "info",
    "smtp",
    "checkgmail slow done",
    `session=${snap.smtpValid}/${snap.smtpInvalid} total=${snap.totalValid}/${snap.totalInvalid}`,
  );
  return snap;
}
