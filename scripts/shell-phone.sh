#!/usr/bin/env bash
# Phone user: Shell tab BAND MAT KARO — ye script foreground mein chalti rehti hai
# Usage: cd ~/workspace && git pull && bash scripts/shell-phone.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WATCH_PID=""

print_open_url() {
  local dev="${REPLIT_DEV_DOMAIN:-}"
  local domains="${REPLIT_DOMAINS:-}"
  local base=""
  if [[ -n "$dev" ]]; then
    base="$dev"
  elif [[ -n "$domains" ]]; then
    base="${domains%%,*}"
  fi
  echo ""
  echo "  📱 PHONE BROWSER — YE URL KHOLO (:5173 NAHI):"
  if [[ -n "$base" ]]; then
    echo "  https://${base}/"
    echo ""
    echo "  ❌ Galat: https://${base}:5173/  (purana preview)"
  else
    echo "  https://0a70aabb-....sisko.repl.co/  (bina :5173)"
    echo "  Replit notification wala URL — :5173 hata do"
  fi
  echo ""
  echo "  ❌ sisko.repl.co (short) mat use karo"
}

stop_all() {
  echo ""
  echo "[phone] band ho raha hai..."
  [[ -n "$WATCH_PID" ]] && kill "$WATCH_PID" 2>/dev/null || true
  fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
}
trap stop_all EXIT INT TERM

echo "=== [1] git pull ==="
git pull origin main || true

echo "=== [2] purana band ==="
fuser -k 8080/tcp 5173/tcp 2>/dev/null || true
pkill -f "replit-api-watchdog" 2>/dev/null || true
pkill -f "artifacts/api-server/dist/index.mjs" 2>/dev/null || true
sleep 2

echo "=== [3] deps ==="
if [[ ! -d node_modules ]]; then
  pnpm install --frozen-lockfile 2>/dev/null || pnpm install || true
fi

echo "=== [4] UI build ==="
if (cd artifacts/gmail-checker && PORT=5173 BASE_PATH=/ pnpm run build); then
  echo "UI build OK"
else
  echo "⚠️ UI build fail — phone-ui.html fallback chalega"
fi

echo "=== [5] API build ==="
(cd artifacts/api-server && node ./build.mjs)

echo "=== [6] API start ==="
bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
WATCH_PID=$!

bash scripts/port5173-redirect.sh 2>/dev/null || true

echo "=== [7] wait health (60s) ==="
READY=false
for _ in $(seq 1 60); do
  if HEALTH=$(curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null); then
    echo "healthz: $HEALTH"
    READY=true
    break
  fi
  sleep 1
done

if ! $READY; then
  echo "❌ API start fail — log:"
  tail -30 /tmp/api.log 2>/dev/null || true
  exit 1
fi

echo ""
echo "============================================"
echo "✅ CHAL RAHA HAI"
echo ""
echo "  ⚠️  IS SHELL TAB KO BAND MAT KARO"
print_open_url
echo "  GMAIL CREATE → Connect → FAST ✓"
echo "============================================"
echo ""

while true; do
  sleep 45
  if ! kill -0 "$WATCH_PID" 2>/dev/null; then
    echo "[$(date +%H:%M)] API band — restart..."
    bash scripts/replit-api-watchdog.sh >> /tmp/api.log 2>&1 &
    WATCH_PID=$!
    sleep 5
  fi
  if curl -sf "http://127.0.0.1:8080/api/healthz" >/dev/null 2>&1; then
    echo "[$(date +%H:%M)] ✅ API up — .replit.dev URL kholo"
  else
    echo "[$(date +%H:%M)] ❌ API down — tail /tmp/api.log"
  fi
done
