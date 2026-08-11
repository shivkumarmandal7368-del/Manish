#!/usr/bin/env bash
# Replit: API Server ko crash ke baad auto-restart karta hai.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

export PORT="${PORT:-8080}"
export NODE_ENV="${NODE_ENV:-development}"

echo "[api-watchdog] Python deps..."
pip install -q -r artifacts/api-server/requirements.txt 2>/dev/null || true

build_api() {
  echo "[api-watchdog] Building API Server..."
  (cd artifacts/api-server && node ./build.mjs)
}

wait_for_health() {
  for i in $(seq 1 30); do
    if curl -sf "http://127.0.0.1:${PORT}/api/healthz" >/dev/null 2>&1; then
      echo "[api-watchdog] API healthy on :${PORT}"
      return 0
    fi
    sleep 1
  done
  echo "[api-watchdog] WARN: health check timeout — still starting listener"
  return 0
}

build_api

while true; do
  echo "[api-watchdog] Starting API on :${PORT} ($(date -Iseconds))"
  node --enable-source-maps artifacts/api-server/dist/index.mjs &
  API_PID=$!

  wait_for_health || true

  wait "$API_PID"
  EXIT_CODE=$?
  echo "[api-watchdog] API exited (code=$EXIT_CODE) — restart in 3s..."
  sleep 3
  build_api
done
