#!/usr/bin/env bash
# Sirf Web UI restart (API chal rahi ho to)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fuser -k 5173/tcp 2>/dev/null || true
pkill -f "@workspace/gmail-checker" 2>/dev/null || true
sleep 1

nohup env PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev >> /tmp/web.log 2>&1 &
disown || true

for _ in $(seq 1 25); do
  if curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>/dev/null; then
    echo "✅ Web UI :5173 chal raha hai"
    echo "   Replit APP se preview kholo — Chrome URL mat use karo"
    exit 0
  fi
  sleep 1
done

echo "❌ Web start fail — log: tail -30 /tmp/web.log"
exit 1
