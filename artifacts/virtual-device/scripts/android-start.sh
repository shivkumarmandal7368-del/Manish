#!/usr/bin/env bash
# Start Play Store emulator (headless).
# Usage: bash scripts/android-start.sh

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../config/env.sh
source "$(dirname "$0")/env.sh"

PID_DIR="$ROOT/.runtime"
EMULATOR_LOG="$PID_DIR/emulator.log"

log() { echo "[android-start] $*"; }

[[ -e /dev/kvm ]] || { log "ERROR: /dev/kvm missing"; exit 1; }
[[ -r /dev/kvm ]] || chmod 666 /dev/kvm 2>/dev/null || true

command -v emulator >/dev/null || { log "Run: bash scripts/android-install.sh --full"; exit 1; }

mkdir -p "$PID_DIR"
if ! pgrep -f "emulator.*${ANDROID_AVD_NAME}" >/dev/null 2>&1; then
  export DISPLAY="${ANDROID_EMULATOR_DISPLAY}"
  if ! pgrep -f "Xvfb ${ANDROID_EMULATOR_DISPLAY}" >/dev/null 2>&1; then
    Xvfb "$ANDROID_EMULATOR_DISPLAY" -screen 0 1280x720x24 -ac +extension GLX +render -noreset \
      >"$PID_DIR/xvfb.log" 2>&1 &
    sleep 2
  fi
  log "Starting emulator..."
  nohup emulator -avd "$ANDROID_AVD_NAME" -port "$ANDROID_EMULATOR_PORT" \
    -no-audio -no-boot-anim -no-metrics -no-snapshot-load -no-snapshot-save \
    -gpu swiftshader_indirect -accel on -no-window \
    >"$EMULATOR_LOG" 2>&1 &
fi

log "Waiting for boot (5-15 min first time)..."
adb -s "emulator-${ANDROID_EMULATOR_PORT}" wait-for-device
for _ in $(seq 1 120); do
  boot="$(adb -s "emulator-${ANDROID_EMULATOR_PORT}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')"
  [[ "$boot" == "1" ]] && break
  sleep 5
done

bash "$ROOT/scripts/android-status.sh"
