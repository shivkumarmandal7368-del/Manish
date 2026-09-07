import { Router, type IRouter } from "express";
import {
  ensureGmailPaySetup,
  getGmailPayStatus,
  pollGmailPayAndSave,
  prepareGmailPayLogin,
  resetGmailPaySave,
  saveGmailPayBotConfig,
} from "../lib/gmailPay/gmailPayService.js";
import { readGmailPayExcelBuffer } from "../lib/gmailPay/gmailPayExcel.js";

const router: IRouter = Router();

router.get("/gmail-pay/status", async (_req, res) => {
  try {
    res.json(await getGmailPayStatus());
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

router.post("/gmail-pay/prepare-login", async (req, res) => {
  const { phoneDigits } = req.body ?? {};
  if (!phoneDigits) {
    res.status(400).json({ error: "10 digit phone number required (phoneDigits)" });
    return;
  }
  try {
    const result = await prepareGmailPayLogin(String(phoneDigits));
    res.json({ ok: true, ...result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/gmail-pay/config", async (req, res) => {
  const { chatTarget } = req.body ?? {};
  if (!chatTarget) {
    res.status(400).json({ error: "Gmail Pay bot username required (chatTarget)" });
    return;
  }
  try {
    await saveGmailPayBotConfig(String(chatTarget).trim());
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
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

router.get("/gmail-pay/excel", async (_req, res) => {
  try {
    const buffer = await readGmailPayExcelBuffer();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="gmail_pay_export.xlsx"');
    res.send(buffer);
  } catch {
    res.status(404).json({ error: "Excel file abhi nahi bani — LIVE SAVE chalao" });
  }
});

router.post("/gmail-pay/reset", async (_req, res) => {
  try {
    await resetGmailPaySave();
    res.json({ ok: true, message: "Gmail Pay save reset — Excel khali" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
