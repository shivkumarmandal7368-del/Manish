import { Router, type IRouter } from "express";

const router: IRouter = Router();

/** Phone user: sahi browser URL (sisko.repl.co deployment URL nahi). */
router.get("/replit-info", (_req, res) => {
  const dev = process.env.REPLIT_DEV_DOMAIN?.trim();
  const domains = process.env.REPLIT_DOMAINS?.split(",").map((d) => d.trim()).filter(Boolean) ?? [];
  const openUrl = dev ? `https://${dev}` : domains[0] ? `https://${domains[0]}` : null;
  res.json({
    openUrl,
    devDomain: dev ?? null,
    domains,
    hint: "Chrome mein sisko.repl.co mat kholo — openUrl use karo",
  });
});

export default router;
