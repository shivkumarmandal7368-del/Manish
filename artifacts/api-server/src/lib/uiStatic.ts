import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express } from "express";
import express from "express";
import { logger } from "./logger.js";

function findUiRoot(): string | null {
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "artifacts/gmail-checker/dist/public"),
    path.resolve(process.cwd(), "gmail-checker/dist/public"),
    path.resolve(distDir, "..", "..", "gmail-checker", "dist", "public"),
    path.resolve(distDir, "..", "..", "..", "gmail-checker", "dist", "public"),
  ];
  for (const root of candidates) {
    if (existsSync(path.join(root, "index.html"))) {
      return root;
    }
  }
  return null;
}

function fallbackHtml(): string {
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(distDir, "..", "..", "static", "phone-ui.html"),
    path.resolve(process.cwd(), "artifacts/api-server/static/phone-ui.html"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      return readFileSync(p, "utf8");
    }
  }
  const dev = process.env.REPLIT_DEV_DOMAIN;
  const url = dev ? `https://${dev}` : "Replit notification wala .replit.dev URL";
  return `<!DOCTYPE html><html><body style="background:#111;color:#fff;padding:20px;font-family:sans-serif">
<h1>API OK</h1><p>UI build missing. Phone URL: <b>${url}</b></p>
<p>sisko.repl.co mat use karo</p></body></html>`;
}

/** Serve built gmail-checker on same port as API (8080) — Replit preview :5173 ki zaroorat nahi. */
export function mountUiStatic(app: Express): boolean {
  const UI_ROOT = findUiRoot();
  if (!UI_ROOT) {
    logger.warn("UI build missing — serving phone-ui.html fallback");
    const html = fallbackHtml();
    app.get("/", (_req, res) => {
      res.type("html").send(html);
    });
    app.get(/^(?!\/api\/).*/, (req, res, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.type("html").send(html);
    });
    return false;
  }

  const indexHtml = path.join(UI_ROOT, "index.html");
  app.use(express.static(UI_ROOT, { index: false, maxAge: "1h" }));
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    if (req.path.startsWith("/api/")) {
      next();
      return;
    }
    res.sendFile(indexHtml);
  });

  logger.info({ UI_ROOT }, "Serving gmail-checker UI from API");
  return true;
}
