#!/usr/bin/env node
/** Fallback web on :5173 — proxies /api to :8080 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 5173;
const API = "http://127.0.0.1:8080";
const ROOT = path.resolve("artifacts/api-server/static");
const INDEX = path.join(ROOT, "phone-ui.html");

const server = http.createServer(async (req, res) => {
  const url = req.url ?? "/";
  try {
    if (url.startsWith("/api/")) {
      const r = await fetch(API + url, {
        method: req.method,
        headers: { "content-type": req.headers["content-type"] ?? "application/json" },
        body: req.method !== "GET" && req.method !== "HEAD" ? req : undefined,
      });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    const html = fs.readFileSync(INDEX, "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end(String(e));
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[serve-web-5173] http://0.0.0.0:${PORT}`);
});
