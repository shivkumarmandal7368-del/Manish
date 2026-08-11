#!/usr/bin/env bash
# Purana API band karo, rebuild karo, naya start karo (Telegram auth fix ke liye zaroori).
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== Stopping old API on :8080 ==="
fuser -k 8080/tcp 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/api-server" 2>/dev/null || true
sleep 1

echo "=== Building API ==="
(cd artifacts/api-server && node ./build.mjs)

echo "=== Starting API (telegram auth v3) ==="
export PORT=8080
export NODE_ENV=development
exec node --enable-source-maps artifacts/api-server/dist/index.mjs
