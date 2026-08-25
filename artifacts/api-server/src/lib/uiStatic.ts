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
    path.resolve(distDir, "..", "..", "..", "gmail-checker", "dist", "public"),
  ];
  for (const root of candidates) {
    if (existsSync(path.join(root, "index.html"))) {
      return root;
    }
  }
  return null;
}

function phoneHtml(): string {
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
  return `<!DOCTYPE html><html><body style="background:#111;color:#fff;padding:20px;font-family:sans-serif">
<h1>Vanguard MX</h1><p>API OK — Connect VPS from full UI after build.</p></body></html>`;
}

/** UI on API port 8080 — no :5173 (redirect loop fix). */
export function mountUiStatic(app: Express): void {
  const phone = phoneHtml();

  // Guaranteed phone UI — redirect loop se bachne ke liye /phone use karo
  app.get("/phone", (_req, res) => {
    res.type("html").send(phone);
  });

  const UI_ROOT = findUiRoot();
  if (!UI_ROOT) {
    logger.warn("UI build missing — / and /phone serve phone-ui.html");
    app.get("/", (_req, res) => {
      res.type("html").send(phone);
    });
    return;
  }

  const indexHtml = path.join(UI_ROOT, "index.html");
  app.use(express.static(UI_ROOT, { index: false, maxAge: "1h" }));
  app.get("/", (_req, res) => {
    res.sendFile(indexHtml);
  });
  app.get(/^\/(?!api\/).+/, (req, res, next) => {
    if (req.path.startsWith("/api/")) {
      next();
      return;
    }
    res.sendFile(indexHtml);
  });

  logger.info({ UI_ROOT }, "Serving gmail-checker UI from API");
}
