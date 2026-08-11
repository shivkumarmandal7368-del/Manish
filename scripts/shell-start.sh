#!/usr/bin/env bash
# Shell se API + Web start karo (Replit workflow ki zaroorat nahi).
#
# Usage:
#   bash scripts/shell-start.sh           # dono (API + Web) — recommended
#   bash scripts/shell-start.sh api       # sirf API :8080
#   bash scripts/shell-start.sh web       # sirf Web :5173
#   bash scripts/shell-start.sh --build   # force rebuild, phir start
#
# Fast: pehli baar ~15-30 sec (build). Baad mein ~3-5 sec (skip build).
# Shell band mat karo — band hote hi API/Web band ho jayenge.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

MODE="all"
FORCE_BUILD=false

for arg in "$@"; do
  case "$arg" in
    --build) FORCE_BUILD=true ;;
    api|web|all) MODE="$arg" ;;
  esac
done

API_DIST="artifacts/api-server/dist/index.mjs"
API_PORT="${PORT:-8080}"
WEB_PORT="5173"

ensure_deps() {
  if [[ -f "$API_DIST" ]]; then return 0; fi
  if [[ -d node_modules/esbuild ]] || [[ -d artifacts/api-server/node_modules/esbuild ]]; then
    return 0
  fi
  echo "[shell] node_modules missing — pnpm install chal raha hai..."
  pnpm install --frozen-lockfile 2>/dev/null || pnpm install
}

need_build() {
  if $FORCE_BUILD; then return 0; fi
  if [[ ! -f "$API_DIST" ]]; then return 0; fi
  if find artifacts/api-server/src artifacts/api-server/build.mjs artifacts/api-server/package.json \
    -newer "$API_DIST" -print -quit 2>/dev/null | grep -q .; then
    return 0
  fi
  return 1
}

build_api() {
  ensure_deps
  echo "[shell] Building API..."
  (cd artifacts/api-server && node ./build.mjs)
  if [[ ! -f "$API_DIST" ]]; then
    echo "[shell] ERROR: Build ke baad bhi file nahi mili: $API_DIST"
    echo "[shell] Try: cd ~/workspace && pnpm install && bash scripts/shell-start.sh --build api"
    exit 1
  fi
  echo "[shell] Build done."
}

wait_api() {
  for _ in $(seq 1 20); do
    if curl -sf "http://127.0.0.1:${API_PORT}/api/healthz" >/dev/null 2>&1; then
      echo "[shell] API ready → http://127.0.0.1:${API_PORT}/api/healthz"
      return 0
    fi
    sleep 1
  done
  echo "[shell] WARN: API health check slow — logs dekho"
  return 1
}

run_api() {
  export PORT="$API_PORT"
  export NODE_ENV="${NODE_ENV:-development}"
  exec node --enable-source-maps "$API_DIST"
}

run_web() {
  exec env PORT="$WEB_PORT" BASE_PATH=/ pnpm --filter @workspace/gmail-checker run dev
}

start_api_bg() {
  run_api &
  API_PID=$!
  echo "[shell] API PID=$API_PID (port $API_PORT)"
  wait_api || true
}

case "$MODE" in
  api)
    if need_build; then build_api; else echo "[shell] Skip build (already up to date)"; fi
    if [[ ! -f "$API_DIST" ]]; then
      echo "[shell] ERROR: $API_DIST missing — pehle build chalao:"
      echo "  bash scripts/shell-start.sh --build api"
      exit 1
    fi
    echo "[shell] Starting API only — shell band mat karo"
    run_api
    ;;
  web)
    echo "[shell] Starting Web only — API alag shell mein chalao: bash scripts/shell-start.sh api"
    run_web
    ;;
  all|*)
    if need_build; then build_api; else echo "[shell] Skip build (fast start)"; fi
    if [[ ! -f "$API_DIST" ]]; then
      echo "[shell] ERROR: $API_DIST missing — pehle build chalao:"
      echo "  bash scripts/shell-start.sh --build"
      exit 1
    fi
    echo "[shell] Starting API + Web — is shell ko band mat karo"
    start_api_bg
    trap 'echo "[shell] Stopping API..."; kill $API_PID 2>/dev/null' EXIT INT TERM
    echo "[shell] Web → http://localhost:${WEB_PORT}"
    run_web
    ;;
esac
