import { Router, type IRouter } from "express";
import {
  getTelegramStatus,
  saveTelegramConfig,
  sendTelegramCode,
  verifyTelegramCode,
  verifyTelegramPassword,
  syncTelegramMessages,
  getTelegramSyncProgress,
  logoutTelegram,
  resetTelegramScanPointer,
  clearTelegramSessionSmtp,
  clearTelegramTotalResults,
} from "../lib/telegramService.js";
import { readExcelPart, type ExcelPart } from "../lib/telegramWorkbook.js";
import {
  clearTelegramLogs,
  getTelegramLogs,
  getTelegramLogsText,
  telegramLog,
} from "../lib/telegramLogger.js";

import { clampSyncLimit, clampTasksPerRun } from "../lib/telegramSyncConfig.js";
import { getTelegramLibs } from "../lib/telegramLoader.js";

const router: IRouter = Router();

router.get("/telegram/ready", (_req, res) => {
  try {
    getTelegramLibs();
    res.json({ ok: true, message: "Telegram library loaded" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ ok: false, error: message });
  }
});

router.get("/telegram/status", async (_req, res) => {
  try {
    const status = await getTelegramStatus();
    res.json(status);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await telegramLog("error", "status", "Status check failed", message);
    res.status(500).json({ error: message });
  }
});

router.get("/telegram/logs", async (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  const entries = getTelegramLogs(Number.isFinite(limit) ? limit : 100);
  const text = await getTelegramLogsText(Number.isFinite(limit) ? limit : 100);
  res.json({ entries, text });
});

router.delete("/telegram/logs", async (_req, res) => {
  await clearTelegramLogs();
  await telegramLog("info", "logs", "Logs cleared");
  res.json({ ok: true });
});

router.post("/telegram/config", async (req, res) => {
  const { apiId, apiHash, chatTarget, phone } = req.body ?? {};
  if (!apiId || !apiHash || !chatTarget) {
    res.status(400).json({ error: "apiId, apiHash, aur chatTarget required" });
    return;
  }

  const hash = String(apiHash).trim();
  if (!/^[a-f0-9]{32}$/i.test(hash)) {
    res.status(400).json({
      error: `API Hash galat — ${hash.length}/32 characters. Poora hash copy karo: 07bcf0c52fbb61e942c749dd0d372ff3`,
    });
    return;
  }

  const id = Number(apiId);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: "API ID valid number honi chahiye" });
    return;
  }

  try {
    await saveTelegramConfig({
      apiId: id,
      apiHash: hash,
      chatTarget: String(chatTarget).trim().replace(/^@/, ""),
      ...(phone ? { phone: String(phone).trim() } : {}),
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await telegramLog("error", "config", "Save config failed", message);
    res.status(500).json({ error: message });
  }
});

router.post("/telegram/auth/send-code", async (req, res) => {
  const { phone } = req.body ?? {};
  if (!phone) {
    res.status(400).json({ error: "phone required" });
    return;
  }

  const normalized = String(phone).trim().replace(/[\s\-()]/g, "");
  const withPlus = normalized.startsWith("+")
    ? normalized
    : /^91\d{10}$/.test(normalized)
      ? `+${normalized}`
      : /^\d{10}$/.test(normalized)
        ? `+91${normalized}`
        : normalized;

  try {
    const result = await sendTelegramCode(withPlus);
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/telegram/auth/verify-code", async (req, res) => {
  const { code } = req.body ?? {};
  if (!code) {
    res.status(400).json({ error: "code required" });
    return;
  }

  try {
    const result = await verifyTelegramCode(String(code).trim());
    await telegramLog("info", "auth", "Code verified", result.needsPassword ? "needs 2FA" : "ok");
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await telegramLog("error", "auth", "Verify code failed", message);
    res.status(400).json({ error: message });
  }
});

router.post("/telegram/auth/verify-password", async (req, res) => {
  const { password } = req.body ?? {};
  if (!password) {
    res.status(400).json({ error: "password required" });
    return;
  }

  try {
    await verifyTelegramPassword(String(password));
    await telegramLog("info", "auth", "2FA password verified");
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await telegramLog("error", "auth", "2FA verify failed", message);
    res.status(400).json({ error: message });
  }
});

router.get("/telegram/sync/progress", (_req, res) => {
  res.json(getTelegramSyncProgress());
});

router.post("/telegram/sync", async (req, res) => {
  const limit = clampSyncLimit(req.body?.limit);
  const maxTasks = clampTasksPerRun(req.body?.maxTasks);
  try {
    await telegramLog("info", "sync", "Sync started", `limit=${limit} maxTasks=${maxTasks}`);
    const result = await syncTelegramMessages(limit, maxTasks);
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    await telegramLog("error", "sync", "Sync failed", message);
    res.status(400).json({ error: message });
  }
});

router.get("/telegram/excel", async (req, res) => {
  const allowed = new Set(["all", "telegram", "smtp-valid", "smtp-invalid", "total-valid", "total-invalid"]);
  const raw = String(req.query.part ?? "all");
  const part = (allowed.has(raw) ? raw : "all") as ExcelPart;
  try {
    const { filename, buffer } = await readExcelPart(part);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch {
    res.status(404).json({ error: "Excel file abhi nahi bani — pehle sync karo" });
  }
});

router.post("/telegram/logout", async (_req, res) => {
  try {
    await logoutTelegram();
    await telegramLog("info", "auth", "Logged out");
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/telegram/reset-scan", async (_req, res) => {
  try {
    if (getTelegramSyncProgress().active) {
      res.status(409).json({ error: "SYNC chal raha hai — khatam hone do, phir reset karo" });
      return;
    }
    await resetTelegramScanPointer();
    res.json({
      ok: true,
      message: "Telegram download reset. SMTP check aur total results same rahenge.",
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/telegram/reset-smtp", async (_req, res) => {
  try {
    await clearTelegramSessionSmtp();
    res.json({ ok: true, message: "SMTP check reset — sirf is telegram ke Valid/Invalid zero. Total same hai." });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/telegram/reset-totals", async (_req, res) => {
  try {
    await clearTelegramTotalResults();
    res.json({ ok: true, message: "Total Valid aur Total Invalid zero." });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
