#!/usr/bin/env bash
# Replit workflow + shell: UI build + API watchdog (foreground)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ ! -f artifacts/gmail-checker/dist/public/index.html ]]; then
  echo "[project-start] Building Web UI..."
  PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run build \
    || PORT=5173 BASE_PATH=/ pnpm --filter @workspace/gmail-checker run build
fi

exec bash scripts/replit-api-watchdog.sh
