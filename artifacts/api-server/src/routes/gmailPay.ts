import { Router, type IRouter } from "express";
import { requireAuth } from "../lib/auth/authMiddleware.js";
import { publicUser } from "../lib/auth/userStore.js";
import {
  ensureGmailPaySetup,
  getGmailPayStatus,
  getGmailPayExcelForAccount,
  pollGmailPayAndSave,
  resetGmailPaySave,
  switchGmailPayAccount,
} from "../lib/gmailPay/gmailPayService.js";
import {
  startGmailPayLiveSave,
  stopGmailPayLiveSave,
  maybeStopLiveSaveIfNoAccounts,
} from "../lib/gmailPay/gmailPayLiveSave.js";
import {
  logoutGmailPayAccount,
  sendGmailPayCode,
  verifyGmailPayCode,
  verifyGmailPayPassword,
} from "../lib/gmailPay/gmailPayAuthService.js";
import { getActiveAccountId } from "../lib/gmailPay/gmailPayAccountStore.js";

const router: IRouter = Router();

router.use(requireAuth);

router.get("/gmail-pay/status", async (req, res) => {
  try {
    const status = await getGmailPayStatus();
    res.json({
      ...status,
      user: req.appUser ? publicUser(req.appUser) : undefined,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/gmail-pay/init", async (_req, res) => {
  try {
    const result = await ensureGmailPaySetup();
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/gmail-pay/auth/send-code", async (req, res) => {
  const { phoneDigits } = req.body ?? {};
  if (!phoneDigits) {
    res.status(400).json({ error: "10 digit phone number required (phoneDigits)" });
    return;
  }
  try {
    const result = await sendGmailPayCode(String(phoneDigits));
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/auth/verify-code", async (req, res) => {
  const { code, accountId } = req.body ?? {};
  if (!code) {
    res.status(400).json({ error: "code required" });
    return;
  }
  try {
    const result = await verifyGmailPayCode(String(code).trim(), accountId ? String(accountId) : undefined);
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/auth/verify-password", async (req, res) => {
  const { password, accountId } = req.body ?? {};
  if (!password) {
    res.status(400).json({ error: "password required" });
    return;
  }
  try {
    const result = await verifyGmailPayPassword(String(password), accountId ? String(accountId) : undefined);
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/auth/logout", async (req, res) => {
  const { accountId } = req.body ?? {};
  const targetId = accountId ? String(accountId) : await getActiveAccountId();
  if (!targetId) {
    res.status(400).json({ error: "accountId required" });
    return;
  }
  try {
    await logoutGmailPayAccount(targetId);
    await maybeStopLiveSaveIfNoAccounts();
    res.json({ ok: true, accountId: targetId });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/accounts/switch", async (req, res) => {
  const { accountId } = req.body ?? {};
  if (!accountId) {
    res.status(400).json({ error: "accountId required" });
    return;
  }
  try {
    await switchGmailPayAccount(String(accountId));
    res.json({ ok: true, accountId: String(accountId) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/live-save/start", async (_req, res) => {
  try {
    const result = await startGmailPayLiveSave();
    res.json({
      ok: true,
      ...result,
      message: "LIVE SAVE ON — OTP: Gmail+Pass · Hold: QR se 2FA",
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/live-save/stop", async (_req, res) => {
  try {
    const result = await stopGmailPayLiveSave();
    res.json({ ok: true, ...result, message: "LIVE SAVE OFF" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/poll", async (_req, res) => {
  try {
    const result = await pollGmailPayAndSave();
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.get("/gmail-pay/excel", async (req, res) => {
  try {
    const accountId = typeof req.query.accountId === "string"
      ? req.query.accountId
      : await getActiveAccountId();
    if (!accountId) {
      res.status(400).json({ error: "Koi active Telegram account nahi" });
      return;
    }
    const buffer = await getGmailPayExcelForAccount(accountId);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="gmail_pay_${accountId}.xlsx"`);
    res.send(buffer);
  } catch {
    res.status(404).json({ error: "Excel file abhi nahi bani — LIVE SAVE chalao" });
  }
});

router.post("/gmail-pay/reset", async (req, res) => {
  const { accountId } = req.body ?? {};
  try {
    await resetGmailPaySave(accountId ? String(accountId) : undefined);
    res.json({ ok: true, message: "Is Telegram account ka Gmail Pay save reset" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
