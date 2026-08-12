#!/usr/bin/env bash
# Stop Android emulator + Xvfb started by android-start.sh

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../artifacts/android-emulator/env.sh
source "$ROOT/artifacts/android-emulator/env.sh"

PID_DIR="$ROOT/.android-runtime"
EMULATOR_PID_FILE="$PID_DIR/emulator.pid"
XVFB_PID_FILE="$PID_DIR/xvfb.pid"

log() { echo "[android-stop] $*"; }

stop_pid_file() {
  local file="$1"
  local name="$2"
  if [[ -f "$file" ]]; then
    local pid
    pid="$(cat "$file")"
    if kill -0 "$pid" 2>/dev/null; then
      log "Stopping $name (pid $pid)..."
      kill "$pid" 2>/dev/null || true
      sleep 2
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$file"
  fi
}

adb emu kill 2>/dev/null || true
pkill -f "emulator.*${ANDROID_AVD_NAME}" 2>/dev/null || true
stop_pid_file "$EMULATOR_PID_FILE" "emulator"
stop_pid_file "$XVFB_PID_FILE" "Xvfb"

log "Stopped."
