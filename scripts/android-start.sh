#!/usr/bin/env bash
# Start Android emulator with Play Store (headless via Xvfb).
#
# Usage:
#   bash scripts/android-start.sh          # start emulator in background
#   bash scripts/android-start.sh --fg     # foreground (logs in this shell)
#
# Shell band mat karo jab tak emulator chahiye.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../artifacts/android-emulator/env.sh
source "$ROOT/artifacts/android-emulator/env.sh"

PID_DIR="$ROOT/.android-runtime"
EMULATOR_PID_FILE="$PID_DIR/emulator.pid"
XVFB_PID_FILE="$PID_DIR/xvfb.pid"
EMULATOR_LOG="$PID_DIR/emulator.log"

FOREGROUND=false
for arg in "$@"; do
  case "$arg" in
    --fg|--foreground) FOREGROUND=true ;;
  esac
done

log() { echo "[android-start] $*"; }

fix_kvm_permissions() {
  if [[ -r /dev/kvm ]]; then
    return 0
  fi
  sudo chmod 666 /dev/kvm 2>/dev/null || true
}

is_emulator_running() {
  if [[ -f "$EMULATOR_PID_FILE" ]]; then
    local pid
    pid="$(cat "$EMULATOR_PID_FILE")"
    if kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  adb devices 2>/dev/null | grep -q "emulator-${ANDROID_EMULATOR_PORT}" && return 0
  return 1
}

start_xvfb() {
  if [[ -f "$XVFB_PID_FILE" ]]; then
    local pid
    pid="$(cat "$XVFB_PID_FILE")"
    if kill -0 "$pid" 2>/dev/null; then
      export DISPLAY="$ANDROID_EMULATOR_DISPLAY"
      return 0
    fi
  fi

  log "Starting Xvfb on $ANDROID_EMULATOR_DISPLAY..."
  mkdir -p "$PID_DIR"
  Xvfb "$ANDROID_EMULATOR_DISPLAY" -screen 0 1280x720x24 -ac +extension GLX +render -noreset \
    >"$PID_DIR/xvfb.log" 2>&1 &
  echo $! >"$XVFB_PID_FILE"
  export DISPLAY="$ANDROID_EMULATOR_DISPLAY"
  sleep 2
}

wait_for_boot() {
  log "Waiting for emulator to boot..."
  adb -s "emulator-${ANDROID_EMULATOR_PORT}" wait-for-device
  local tries=0
  while [[ $tries -lt 180 ]]; do
    local boot
    boot="$(adb -s "emulator-${ANDROID_EMULATOR_PORT}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')"
    if [[ "$boot" == "1" ]]; then
      log "Boot complete."
      return 0
    fi
    tries=$((tries + 1))
    sleep 3
  done
  log "WARN: Boot timeout — check $EMULATOR_LOG"
  return 1
}

run_emulator() {
  local extra_args=(
    -avd "$ANDROID_AVD_NAME"
    -port "$ANDROID_EMULATOR_PORT"
    -no-audio
    -no-boot-anim
    -no-metrics
    -no-snapshot-load
    -no-snapshot-save
    -gpu swiftshader_indirect
    -accel on
    -netdelay none
    -netspeed full
    -camera-back none
    -camera-front none
  )

  if $FOREGROUND; then
    extra_args+=(-no-window)
    log "Starting emulator (foreground)..."
    emulator "${extra_args[@]}"
  else
    extra_args+=(-no-window)
    log "Starting emulator (background)..."
    mkdir -p "$PID_DIR"
    nohup emulator "${extra_args[@]}" >"$EMULATOR_LOG" 2>&1 &
    echo $! >"$EMULATOR_PID_FILE"
    wait_for_boot || true
    bash "$ROOT/scripts/android-status.sh"
  fi
}

main() {
  command -v emulator >/dev/null || {
    log "Emulator not installed. Run: bash scripts/android-install.sh"
    exit 1
  }

  fix_kvm_permissions

  if is_emulator_running; then
    log "Emulator already running."
    bash "$ROOT/scripts/android-status.sh"
    exit 0
  fi

  start_xvfb
  run_emulator
}

main "$@"
