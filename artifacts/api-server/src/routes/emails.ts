import { Router, type IRouter } from "express";
import { CheckEmailsBody, GetEmailStatsBody, LoginCheckEmailsBody, BrowserCheckEmailsBody } from "@workspace/api-zod";
import { verifyEmails } from "../lib/emailVerifier.js";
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

  const credentials: Array<{ email: string; password: string }> = Array.isArray(req.body.credentials)
    ? (req.body.credentials as unknown[])
        .filter((row): row is { email: string; password: string } => {
          if (!row || typeof row !== "object") return false;
          const record = row as Record<string, unknown>;
          return typeof record.email === "string"
            && typeof record.password === "string"
            && record.email.trim().length > 0
            && record.password.trim().length > 0;
        })
        .map(row => ({ email: row.email.trim(), password: row.password.trim() }))
    : [];

  const results = await verifyEmails(emails, credentials);

  const valid = results.filter((r) => r.status === "valid").length;
  const invalid = results.filter((r) => r.status === "invalid").length;
  const disabled = results.filter((r) => r.status === "disabled").length;
  const catchAll = results.filter((r) => r.status === "catch_all").length;
  const unknown = results.filter((r) => r.status === "unknown").length;

  res.json({
    results,
    total: results.length,
    valid,
    invalid,
    disabled,
    catchAll,
    unknown,
  });
});

router.post("/emails/stats", (req, res) => {
  const parsed = GetEmailStatsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { results } = parsed.data;
  const total = results.length;
  const valid = results.filter((r: { status: string }) => r.status === "valid").length;
  const invalid = results.filter((r: { status: string }) => r.status === "invalid").length;
  const disabled = results.filter((r: { status: string }) => r.status === "disabled").length;
  const catchAll = results.filter((r: { status: string }) => r.status === "catch_all").length;
  const unknown = results.filter((r: { status: string }) => r.status === "unknown").length;

  res.json({
    total,
    valid,
    invalid,
    disabled,
    catchAll,
    unknown,
    validPercent: total > 0 ? Math.round((valid / total) * 100) : 0,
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
