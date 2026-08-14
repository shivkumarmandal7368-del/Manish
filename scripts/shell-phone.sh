#!/usr/bin/env bash
# Phone: Shell tab BAND MAT KARO. Sirf port 8080 — :5173 redirect loop fix.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WATCH_PID=""
BASE="${REPLIT_DEV_DOMAIN:-${REPLIT_DOMAINS%%,*}}"

stop_all() {
  echo ""
  echo "[phone] stopping..."
  [[ -n "$WATCH_PID" ]] && kill "$WATCH_PID" 2>/dev/null || true
  fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
}
trap stop_all EXIT INT TERM

echo "=== git pull ==="
git pull origin main || true

echo "=== stop all (5173 band — redirect loop fix) ==="
fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
pkill -f "@workspace/gmail-checker" 2>/dev/null || true
pkill -f "vite" 2>/dev/null || true
sleep 2

echo "=== deps ==="
[[ -d node_modules ]] || pnpm install --frozen-lockfile 2>/dev/null || pnpm install || true

echo "=== UI build ==="
(cd artifacts/gmail-checker && PORT=5173 BASE_PATH=/ pnpm run build) || echo "⚠️ UI build fail — /phone fallback"

echo "=== API build ==="
(cd artifacts/api-server && node ./build.mjs)

echo "=== API start (UI bhi :8080) ==="
bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
WATCH_PID=$!

READY=false
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:8080/api/healthz" >/dev/null 2>&1; then
    READY=true
    break
  fi
  sleep 1
done

if ! $READY; then
  echo "❌ API fail — tail /tmp/api.log"
  tail -40 /tmp/api.log 2>/dev/null || true
  exit 1
fi

# Local redirect check
REDIRECTS=$(curl -sI "http://127.0.0.1:8080/phone" 2>/dev/null | grep -ci "^location:" || true)
PHONE_OK=$(curl -sf "http://127.0.0.1:8080/phone" 2>/dev/null | head -1 || true)

echo ""
echo "============================================"
echo "✅ CHAL RAHA HAI — SHELL BAND MAT KARO"
echo ""
if [[ -n "$BASE" ]]; then
  echo "  📱 YE URL KHOLO (copy-paste):"
  echo ""
  echo "  https://${BASE}/phone"
  echo ""
  echo "  ❌ :5173 mat use karo"
else
  echo "  📱 https://<tumhara-host>.sisko.repl.co/phone"
fi
echo ""
echo "  local /phone: ${PHONE_OK:0:40}..."
echo "  redirects on /phone: $REDIRECTS (0 hona chahiye)"
echo "============================================"
echo ""

while true; do
  sleep 60
  if ! kill -0 "$WATCH_PID" 2>/dev/null; then
    echo "[$(date +%H:%M)] restart API..."
    bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
    WATCH_PID=$!
  fi
  curl -sf "http://127.0.0.1:8080/api/healthz" >/dev/null && \
    echo "[$(date +%H:%M)] ✅ up — /phone kholo" || \
    echo "[$(date +%H:%M)] ❌ down"
done
