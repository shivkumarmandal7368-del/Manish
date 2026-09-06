#!/usr/bin/env bash
# Ek command: pull + kill purana API + rebuild + start + health verify
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== [1/5] git pull ==="
git pull

echo "=== [2/5] pnpm install (if needed) ==="
pnpm install --frozen-lockfile 2>/dev/null || pnpm install

echo "=== [3/5] Stop old API + watchdog ==="
fuser -k 8080/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/api-server" 2>/dev/null || true
sleep 2

echo "=== [4/5] Build API ==="
(cd artifacts/api-server && node ./build.mjs)
test -f artifacts/api-server/dist/index.mjs

echo "=== [5/5] Start API ==="
export PORT=8080
export NODE_ENV=development
node --enable-source-maps artifacts/api-server/dist/index.mjs &
API_PID=$!

cleanup() {
  echo ""
  echo "Stopping API (PID=$API_PID)..."
  kill "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 30); do
  if HEALTH=$(curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null); then
    echo "healthz: $HEALTH"
    if echo "$HEALTH" | grep -qE '"virtualDeviceVersion":([9-9]|[1-9][0-9]+)'; then
      echo ""
      echo "✅ API READY — virtualDeviceVersion>=8"
      echo "   Ab browser mein GMAIL CREATE → NEW TASK dabao"
      wait "$API_PID"
      exit 0
    fi
    if echo "$HEALTH" | grep -qE '"telegramParserVersion":(3|[4-9]|[1-9][0-9]+)'; then
      echo ""
      echo "✅ API READY — parserV=3 authV=5"
      echo "   Shell BAND MAT KARO — band hote hi API band ho jayegi"
      echo "   Ab browser mein SYNC dabao"
      wait "$API_PID"
      exit 0
    fi
    echo "ERROR: API chal raha hai lekin PURANA build hai (parserV!=2)"
    echo "       Replit Workflow band karo — wo purana API dubara start kar sakta hai"
    kill "$API_PID" 2>/dev/null || true
    exit 1
  fi
  sleep 1
done

echo "ERROR: API health check fail — 30 sec mein start nahi hua"
exit 1
