#!/usr/bin/env bash
# Purana API band karo, rebuild karo, naya start karo.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== Stopping old API on :8080 ==="
fuser -k 8080/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/api-server" 2>/dev/null || true
sleep 2

echo "=== Building API ==="
(cd artifacts/api-server && node ./build.mjs)

if [[ ! -f artifacts/api-server/dist/index.mjs ]]; then
  echo "ERROR: Build failed — dist/index.mjs missing"
  echo "Try: pnpm install && bash scripts/upgrade-api.sh"
  exit 1
fi

echo "=== Starting API ==="
export PORT=8080
export NODE_ENV=development
node --enable-source-maps artifacts/api-server/dist/index.mjs &
API_PID=$!

trap 'kill $API_PID 2>/dev/null' EXIT INT TERM

for _ in $(seq 1 25); do
  if HEALTH=$(curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null); then
    echo "healthz: $HEALTH"
    if echo "$HEALTH" | grep -qE '"telegramParserVersion":(3|[4-9]|[1-9][0-9]+)'; then
      echo "✅ parserV=3 — shell band mat karo"
      wait "$API_PID"
      exit 0
    fi
    echo "WARN: API up but OLD build — use: bash scripts/upgrade-api.sh"
    wait "$API_PID"
    exit 1
  fi
  sleep 1
done

echo "ERROR: API did not become healthy"
kill "$API_PID" 2>/dev/null || true
exit 1
