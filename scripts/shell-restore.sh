#!/usr/bin/env bash
# PURANA WORKING SETUP restore — API :8080 + Web :5173 (jaise Run button karta tha)
# Usage: cd ~/workspace && git pull && bash scripts/shell-restore.sh
# Shell tab BAND MAT KARO. UI Replit app ke PREVIEW se kholo (Chrome URL mat type karo).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

API_PID=""
WEB_PID=""

stop_all() {
  echo ""
  echo "[restore] stopping..."
  kill "$API_PID" "$WEB_PID" 2>/dev/null || true
  fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
  pkill -f "replit-api-watchdog" 2>/dev/null || true
  pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
  pkill -f "@workspace/gmail-checker" 2>/dev/null || true
  pkill -f "vite" 2>/dev/null || true
}
trap stop_all EXIT INT TERM

echo "=== [1] git pull ==="
git pull origin main || true

echo "=== [2] sab band ==="
stop_all
sleep 2
trap stop_all EXIT INT TERM

echo "=== [3] deps ==="
[[ -d node_modules ]] || pnpm install --frozen-lockfile 2>/dev/null || pnpm install || true

echo "=== [4] API build ==="
(cd artifacts/api-server && node ./build.mjs)

echo "=== [5] API start (:8080) ==="
bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
API_PID=$!

echo "=== [6] Web start (:5173) — purana vite dev ==="
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev >> /tmp/web.log 2>&1 &
WEB_PID=$!

echo "=== [7] wait (90s) ==="
API_OK=false
WEB_OK=false
for _ in $(seq 1 90); do
  curl -sf "http://127.0.0.1:8080/api/healthz" >/dev/null 2>&1 && API_OK=true
  curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>&1 && WEB_OK=true
  if $API_OK && $WEB_OK; then break; fi
  sleep 1
done

echo ""
echo "============================================"
if $API_OK && $WEB_OK; then
  echo "✅ PURANA SETUP RESTORE — API + Web dono chal rahe"
else
  echo "⚠️  Kuch slow hai — logs dekho"
  $API_OK || echo "  API fail: tail /tmp/api.log"
  $WEB_OK || echo "  Web fail: tail /tmp/web.log"
fi
echo ""
echo "  ⚠️  SHELL TAB BAND MAT KARO"
echo ""
echo "  UI kaise kholein (PHONE):"
echo "  1) Replit APP kholo (Chrome nahi)"
echo "  2) Apna project Manish"
echo "  3) Upar WEBVIEW / Preview icon dabao"
echo "  4) GMAIL CREATE tab"
echo ""
echo "  ❌ Chrome mein URL type MAT karo — redirect error aata hai"
echo "  ❌ sisko.repl.co mat use karo"
echo ""
if [[ -n "${REPLIT_DEV_DOMAIN:-}" ]]; then
  echo "  (agar preview na khule) try: https://${REPLIT_DEV_DOMAIN}:5173/"
fi
echo ""
echo "  VPS FAST agent pehle se OK — Connect pe FAST ✓"
echo "============================================"
echo ""

while true; do
  sleep 60
  if ! kill -0 "$API_PID" 2>/dev/null; then
    echo "[$(date +%H:%M)] API restart..."
    bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
    API_PID=$!
  fi
  if ! kill -0 "$WEB_PID" 2>/dev/null; then
    echo "[$(date +%H:%M)] Web restart..."
    PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev >> /tmp/web.log 2>&1 &
    WEB_PID=$!
  fi
  A=$(curl -sf "http://127.0.0.1:8080/api/healthz" >/dev/null 2>&1 && echo OK || echo FAIL)
  W=$(curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>&1 && echo OK || echo FAIL)
  echo "[$(date +%H:%M)] API=$A Web=$W — Replit preview kholo"
done
