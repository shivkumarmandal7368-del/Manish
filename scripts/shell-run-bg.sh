#!/usr/bin/env bash
# Replit Shell se API + UI ek port (8080) — preview :5173 ki zaroorat nahi
# Usage: cd ~/workspace && bash scripts/shell-run-bg.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== [1/7] git pull ==="
git pull origin main

echo "=== [2/7] purane process band ==="
fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/gmail-checker" 2>/dev/null || true
sleep 2

echo "=== [3/7] deps (agar chahiye) ==="
if [[ ! -d node_modules ]]; then
  pnpm install --frozen-lockfile 2>/dev/null || pnpm install
fi

echo "=== [4/7] Web UI build ==="
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run build

echo "=== [5/7] API build ==="
(cd artifacts/api-server && node ./build.mjs)

echo "=== [6/7] API start (UI bhi :8080 pe) ==="
nohup bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
disown || true

echo "=== [7/7] health check (45 sec) ==="
for _ in $(seq 1 45); do
  if HEALTH=$(curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null); then
    echo "healthz: $HEALTH"
    if echo "$HEALTH" | grep -q '"virtualDeviceVersion":20'; then
      UI_OK=false
      if curl -sf "http://127.0.0.1:8080/" 2>/dev/null | grep -qi "<!doctype html\\|<html"; then
        UI_OK=true
      fi
      echo ""
      echo "✅ READY — sab kuch port 8080 pe"
      if $UI_OK; then
        echo "   UI local:  http://127.0.0.1:8080/"
      else
        echo "   ⚠️ UI HTML nahi mila — build dubara: PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run build"
      fi
      echo ""
      echo "   Phone browser try karo (5173 NAHI, sirf ye):"
      echo "   https://sisko.repl.co"
      echo ""
      echo "   VPS install (Replit Shell):"
      echo "   bash scripts/vps-push-from-replit.sh 151.247.197.242"
      echo ""
      echo "   Logs: tail -f /tmp/api.log"
      exit 0
    fi
    if echo "$HEALTH" | grep -q '"virtualDeviceVersion"'; then
      echo "⚠️ Purana API version — git pull dubara"
      exit 0
    fi
  fi
  sleep 1
done

echo "❌ Start fail — tail -50 /tmp/api.log"
exit 1
