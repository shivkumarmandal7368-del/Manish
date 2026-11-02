import type { TelegramExcelRow } from "./telegramExcel.js";
import { verifyEmails } from "./emailVerifier.js";
import {
  readTelegramWorkbook,
  writeTelegramWorkbook,
  type TelegramWorkbookData,
} from "./telegramWorkbook.js";
import { telegramLog } from "./telegramLogger.js";
import { patchTelegramSyncProgress } from "./telegramSyncProgress.js";

const SMTP_CHUNK = 35;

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
 * Is sync ki rows SMTP check.
 * SMTP panel = sirf yeh run.
 * Total panel = purane totals + naye emails (duplicate email dubara add nahi).
 */
export async function runTelegramSmtpCheck(
  rows: TelegramExcelRow[],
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

  patchTelegramSyncProgress({
    phase: "smtp",
    message: `SMTP check — 0/${unique.length}`,
  });

  for (let offset = 0; offset < unique.length; offset += SMTP_CHUNK) {
    const chunk = unique.slice(offset, offset + SMTP_CHUNK);
    const results = await verifyEmails(chunk.map(r => r.email));

    for (let i = 0; i < chunk.length; i++) {
      const cred = chunk[i]!;
      const verdict = results[i];
      const reason = verdict?.reason ?? "Unknown";
      const line = [cred.email, cred.password, cred.twoFa, reason];
      const email = cred.email.toLowerCase();
      const valid = verdict?.status === "live";

      if (valid) wb.smtpValid.push(line);
      else wb.smtpInvalid.push(line);

      if (!alreadyTotal.has(email)) {
        if (valid) wb.totalValid.push(line);
        else wb.totalInvalid.push(line);
        alreadyTotal.add(email);
      }
    }

    const done = Math.min(offset + chunk.length, unique.length);
    patchTelegramSyncProgress({
      phase: "smtp",
      message: `SMTP check — ${done}/${unique.length} (Valid ${wb.smtpValid.length}, Invalid ${wb.smtpInvalid.length})`,
    });
  }

  await writeTelegramWorkbook(wb);
  const snap = snapshotFromWorkbook(wb);
  await telegramLog(
    "info",
    "smtp",
    "SMTP check done",
    `session=${snap.smtpValid}/${snap.smtpInvalid} total=${snap.totalValid}/${snap.totalInvalid}`,
  );
  return snap;
}
