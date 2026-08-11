#!/usr/bin/env bash
# Replit preview fallback: API (watchdog) + Web UI ek saath.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "[start-both] Starting API watchdog..."
bash scripts/replit-api-watchdog.sh &
API_WATCH_PID=$!

sleep 5

echo "[start-both] Starting Web UI on :5173..."
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev &
WEB_PID=$!

trap 'kill $API_WATCH_PID $WEB_PID 2>/dev/null' EXIT INT TERM
wait $WEB_PID
