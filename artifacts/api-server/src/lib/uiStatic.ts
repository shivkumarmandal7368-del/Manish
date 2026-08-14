import { existsSync } from "node:fs";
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

/** Serve built gmail-checker on same port as API (8080) — Replit preview :5173 ki zaroorat nahi. */
export function mountUiStatic(app: Express): boolean {
  const UI_ROOT = findUiRoot();
  if (!UI_ROOT) {
    logger.warn("UI build missing — run: PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run build");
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
