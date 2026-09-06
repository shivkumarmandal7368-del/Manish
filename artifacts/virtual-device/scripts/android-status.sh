#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../config/env.sh
source "$(dirname "$0")/env.sh"
SERIAL="emulator-${ANDROID_EMULATOR_PORT}"

log() { echo "[android-status] $*"; }

adb devices -l
adb -s "$SERIAL" get-state >/dev/null 2>&1 || { log "Emulator offline"; exit 1; }

log "Boot: $(adb -s "$SERIAL" shell getprop sys.boot_completed | tr -d '\r')"
log "Device: $(adb -s "$SERIAL" shell getprop ro.product.model | tr -d '\r')"

for pkg in com.android.vending com.google.android.gms com.google.android.gsf; do
  adb -s "$SERIAL" shell pm path "$pkg" 2>/dev/null | grep -q package && log "OK $pkg" || log "MISSING $pkg"
done
