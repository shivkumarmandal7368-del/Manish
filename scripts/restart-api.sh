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

if [[ ! -f artifacts/api-server/dist/index.mjs ]]; then
  echo "ERROR: Build failed — dist/index.mjs missing"
  echo "Try: pnpm install && bash scripts/restart-api.sh"
  exit 1
fi

echo "=== Starting API (telegram auth v4) ==="
export PORT=8080
export NODE_ENV=development
exec node --enable-source-maps artifacts/api-server/dist/index.mjs
