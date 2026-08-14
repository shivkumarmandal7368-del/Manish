#!/usr/bin/env bash
# Port 5173 pe actual UI (redirect nahi — redirect loop fix)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fuser -k 5173/tcp 2>/dev/null || true
pkill -f "vite preview" 2>/dev/null || true
pkill -f "serve-web-5173" 2>/dev/null || true
sleep 1

if [[ -f artifacts/gmail-checker/dist/public/index.html ]]; then
  echo "[web:5173] vite preview (UI build)"
  nohup env PORT=5173 BASE_PATH=/ API_PORT=8080 \
    pnpm --filter @workspace/gmail-checker run preview >> /tmp/web.log 2>&1 &
else
  echo "[web:5173] phone-ui fallback"
  nohup node scripts/serve-web-5173.mjs >> /tmp/web.log 2>&1 &
fi

for _ in $(seq 1 20); do
  if curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>/dev/null; then
    echo "[web:5173] OK"
    exit 0
  fi
  sleep 1
done

echo "[web:5173] WARN: slow start — tail /tmp/web.log"
exit 0
