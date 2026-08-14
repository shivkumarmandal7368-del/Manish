#!/usr/bin/env bash
# Replit preview :5173 khulta hai — redirect to default port (8080 / UI+API)
set -euo pipefail

PORT=5173
fuser -k "${PORT}/tcp" 2>/dev/null || true

node << 'NODE' &
const http = require("http");
const port = 5173;
http
  .createServer((req, res) => {
    const host = (req.headers.host || "").replace(/:5173$/, "");
    const target = host ? `https://${host}/` : "/";
    res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
    res.end(`Redirecting to ${target}`);
  })
  .listen(port, "0.0.0.0", () => {
    console.log(`[redirect] :${port} -> https://<host>/ (port 8080)`);
  });
NODE

echo "[redirect] :5173 redirect started"
