import { Router, type IRouter } from "express";
import {
  getTelegramStatus,
  saveTelegramConfig,
  sendTelegramCode,
  verifyTelegramCode,
  verifyTelegramPassword,
  syncTelegramMessages,
  logoutTelegram,
} from "../lib/telegramService.js";
import { readExcelBuffer } from "../lib/telegramExcel.js";

const router: IRouter = Router();

router.get("/telegram/status", async (_req, res) => {
  try {
    const status = await getTelegramStatus();
    res.json(status);
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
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
      error: "API Hash galat lag raha hai — my.telegram.org se poora 32-character hash copy karo (cut mat karo)",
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
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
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
    await sendTelegramCode(withPlus);
    res.json({ ok: true });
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
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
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
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/telegram/sync", async (req, res) => {
  const limit = Number(req.body?.limit ?? 200);
  try {
    const result = await syncTelegramMessages(Number.isFinite(limit) ? limit : 200);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get("/telegram/excel", async (_req, res) => {
  try {
    const buffer = await readExcelBuffer();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="telegram_export.xlsx"');
    res.send(buffer);
  } catch {
    res.status(404).json({ error: "Excel file abhi nahi bani — pehle sync karo" });
  }
});

router.post("/telegram/logout", async (_req, res) => {
  try {
    await logoutTelegram();
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
