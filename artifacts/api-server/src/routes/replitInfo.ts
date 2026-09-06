import { Router, type IRouter } from "express";

const router: IRouter = Router();

/** Phone user: sahi browser URL (sisko.repl.co deployment URL nahi). */
router.get("/replit-info", (_req, res) => {
  const dev = process.env.REPLIT_DEV_DOMAIN?.trim();
  const domains = process.env.REPLIT_DOMAINS?.split(",").map((d) => d.trim()).filter(Boolean) ?? [];
  const openUrl = dev ? `https://${dev}` : domains[0] ? `https://${domains[0]}` : null;
  res.json({
    openUrl,
    phoneUrl: openUrl ? `${openUrl}/phone` : null,
    devDomain: dev ?? null,
    domains,
    hint: "Use /phone — no :5173. Short sisko.repl.co does not work.",
  });
});

export default router;
