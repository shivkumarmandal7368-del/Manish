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

export type TelegramSmtpTotals = {
  liveTotal: number;
  invalidTotal: number;
  liveThisRun: number;
  invalidThisRun: number;
};

function ledgerEmails(data: TelegramWorkbookData): Set<string> {
  const set = new Set<string>();
  for (const row of [...data.live, ...data.invalid]) {
    const email = String(row[0] ?? "").toLowerCase();
    if (email) set.add(email);
  }
  return set;
}

export async function getTelegramSmtpTotals(): Promise<{ liveTotal: number; invalidTotal: number }> {
  const wb = await readTelegramWorkbook();
  return { liveTotal: wb.live.length, invalidTotal: wb.invalid.length };
}

export async function clearTelegramSmtpResults(): Promise<void> {
  const wb = await readTelegramWorkbook();
  await writeTelegramWorkbook({ ...wb, live: [], invalid: [] });
  await telegramLog("info", "smtp", "Live + Invalid sheets cleared");
}

/** SMTP sirf email se — live = valid mailbox, baaki sab Invalid bucket. */
export async function runTelegramSmtpCheck(
  rows: TelegramExcelRow[],
): Promise<TelegramSmtpTotals> {
  const wb = await readTelegramWorkbook();
  const seen = ledgerEmails(wb);

  const toCheck = rows.filter(r => {
    const email = r.email.toLowerCase();
    return email && !seen.has(email);
  });

  let liveThisRun = 0;
  let invalidThisRun = 0;

  if (toCheck.length === 0) {
    return {
      liveTotal: wb.live.length,
      invalidTotal: wb.invalid.length,
      liveThisRun: 0,
      invalidThisRun: 0,
    };
  }

  patchTelegramSyncProgress({
    phase: "smtp",
    message: `SMTP check — 0/${toCheck.length} (Live / Invalid)`,
  });

  for (let offset = 0; offset < toCheck.length; offset += SMTP_CHUNK) {
    const chunk = toCheck.slice(offset, offset + SMTP_CHUNK);
    const results = await verifyEmails(chunk.map(r => r.email));

    for (let i = 0; i < chunk.length; i++) {
      const cred = chunk[i]!;
      const verdict = results[i];
      const reason = verdict?.reason ?? "Unknown";
      const row = [cred.email, cred.password, cred.twoFa, reason];

      if (verdict?.status === "live") {
        wb.live.push(row);
        liveThisRun += 1;
        seen.add(cred.email.toLowerCase());
      } else {
        wb.invalid.push(row);
        invalidThisRun += 1;
        seen.add(cred.email.toLowerCase());
      }
    }

    const done = Math.min(offset + chunk.length, toCheck.length);
    patchTelegramSyncProgress({
      phase: "smtp",
      message: `SMTP check — ${done}/${toCheck.length} (Live +${liveThisRun}, Invalid +${invalidThisRun})`,
    });
  }

  await writeTelegramWorkbook(wb);

  await telegramLog(
    "info",
    "smtp",
    "SMTP check done",
    `live+${liveThisRun} invalid+${invalidThisRun} totals=${wb.live.length}/${wb.invalid.length}`,
  );

  return {
    liveTotal: wb.live.length,
    invalidTotal: wb.invalid.length,
    liveThisRun,
    invalidThisRun,
  };
}
