#!/usr/bin/env bash
# Check Android emulator + Play Store / GMS status.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../artifacts/android-emulator/env.sh
source "$ROOT/artifacts/android-emulator/env.sh"

SERIAL="emulator-${ANDROID_EMULATOR_PORT}"

log() { echo "[android-status] $*"; }

if ! command -v adb >/dev/null 2>&1; then
  log "adb not installed — run: bash scripts/android-install.sh"
  exit 1
fi

log "ADB devices:"
adb devices -l || true

if ! adb -s "$SERIAL" get-state >/dev/null 2>&1; then
  log "Emulator offline — run: bash scripts/android-start.sh"
  exit 1
fi

boot="$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')"
log "Boot completed: ${boot:-unknown}"

model="$(adb -s "$SERIAL" shell getprop ro.product.model 2>/dev/null | tr -d '\r')"
android="$(adb -s "$SERIAL" shell getprop ro.build.version.release 2>/dev/null | tr -d '\r')"
log "Device: $model / Android $android"

check_pkg() {
  local pkg="$1"
  local label="$2"
  if adb -s "$SERIAL" shell pm path "$pkg" 2>/dev/null | grep -q package; then
    log "OK  $label ($pkg)"
    return 0
  fi
  log "MISSING  $label ($pkg)"
  return 1
}

ok=true
check_pkg com.android.vending "Play Store" || ok=false
check_pkg com.google.android.gms "Google Play services" || ok=false
check_pkg com.google.android.gsf "Google Services Framework" || ok=false

if $ok; then
  log "Play Store stack ready."
  exit 0
fi

log "Play Store apps not fully present — wait for boot or re-run install."
exit 1
