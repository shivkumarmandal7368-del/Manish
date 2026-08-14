#!/usr/bin/env bash
# Replit Shell se sab start — Run button ki zaroorat nahi.
# Usage: cd ~/workspace && bash scripts/shell-run-bg.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "=== [1/6] git pull ==="
git pull origin main

echo "=== [2/6] purane process band ==="
fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/gmail-checker" 2>/dev/null || true
sleep 2

echo "=== [3/6] deps (agar chahiye) ==="
if [[ ! -f artifacts/api-server/dist/index.mjs ]] || [[ ! -d node_modules ]]; then
  pnpm install --frozen-lockfile 2>/dev/null || pnpm install
fi

echo "=== [4/6] API build + start (background) ==="
(cd artifacts/api-server && node ./build.mjs)
nohup bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
disown || true

echo "=== [5/6] Web UI start (background) ==="
nohup env PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev >> /tmp/web.log 2>&1 &
disown || true

echo "=== [6/6] health check (30 sec) ==="
for _ in $(seq 1 30); do
  if HEALTH=$(curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null); then
    echo "healthz: $HEALTH"
    if echo "$HEALTH" | grep -q '"virtualDeviceVersion":20'; then
      echo ""
      echo "✅ READY — API v20 + Web chal rahe hain"
      echo ""
      echo "   VPS FAST install (Replit Shell mein):"
      echo "   bash scripts/vps-push-from-replit.sh 151.247.197.242"
      echo ""
      echo "   (sisko.repl.co curl Termux pe kaam NAHI karega — shell se SSH karo)"
      echo "   Logs: tail -f /tmp/api.log /tmp/web.log"
      exit 0
    fi
    if echo "$HEALTH" | grep -q '"virtualDeviceVersion"'; then
      echo ""
      echo "⚠️ API chal raha hai lekin purana version — git pull dubara try karo"
      exit 0
    fi
  fi
  sleep 1
done

echo "❌ API 30 sec mein start nahi hua — log dekho:"
echo "   tail -50 /tmp/api.log"
exit 1
