import { Router, type IRouter } from "express";
import { CheckEmailsBody, GetEmailStatsBody, LoginCheckEmailsBody, BrowserCheckEmailsBody } from "@workspace/api-zod";
import { refineGmailLiveEmails } from "../lib/gmailIdentifierProbe.js";
import { checkEmailsViaCheckgmail } from "../lib/checkgmailSlow.js";
import { checkGmailLogins } from "../lib/imapChecker.js";
import { browserLoginCheck } from "../lib/browserLoginChecker.js";

const router: IRouter = Router();

router.post("/emails/check", async (req, res) => {
  const parsed = CheckEmailsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { emails } = parsed.data;

  if (emails.length === 0) {
    res.status(400).json({ error: "No email addresses provided" });
    return;
  }

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const write = (payload: unknown) => {
    res.write(`${JSON.stringify(payload)}\n`);
  };

  try {
    await checkEmailsViaCheckgmail(emails, (result) => {
      write({ type: "result", result });
    });
    write({ type: "done" });
    res.end();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Slow check failed";
    write({ type: "error", message });
    res.end();
  }
});

/** Gmail LIVE follow-up: phone/SMS verify vs truly live. SMTP check stays fast. */
router.post("/emails/refine", async (req, res) => {
  const parsed = CheckEmailsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const updates = await refineGmailLiveEmails(parsed.data.emails);
  res.json({ updates });
});

router.post("/emails/stats", (req, res) => {
  const parsed = GetEmailStatsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { results } = parsed.data;
  const total = results.length;
  const live = results.filter((r: { status: string }) => r.status === "live").length;
  const verify = results.filter((r: { status: string }) => r.status === "verify").length;
  const invalid = results.filter((r: { status: string }) => r.status === "invalid").length;
  const disabled = results.filter((r: { status: string }) => r.status === "disabled").length;
  const catchAll = results.filter((r: { status: string }) => r.status === "catch_all").length;
  const unknown = results.filter((r: { status: string }) => r.status === "unknown").length;
  const good = live + verify;

  res.json({
    total,
    live,
    verify,
    invalid,
    disabled,
    catchAll,
    unknown,
    validPercent: total > 0 ? Math.round((good / total) * 100) : 0,
    invalidPercent: total > 0 ? Math.round((invalid / total) * 100) : 0,
  });
});

router.post("/emails/login-check", async (req, res) => {
  const parsed = LoginCheckEmailsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { credentials } = parsed.data;

  if (credentials.length === 0) {
    res.status(400).json({ error: "No credentials provided" });
    return;
  }

  const results = await checkGmailLogins(credentials);

  res.json({
    results,
    total: results.length,
    accessible: results.filter((r) => r.status === "accessible").length,
    verificationRequired: results.filter((r) => r.status === "verification_required").length,
    wrongPassword: results.filter((r) => r.status === "wrong_password").length,
    appPasswordRequired: results.filter((r) => r.status === "app_password_required").length,
    unknown: results.filter((r) => r.status === "unknown").length,
  });
});

export default router;
