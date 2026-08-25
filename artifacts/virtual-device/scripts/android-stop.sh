#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=../config/env.sh
source "$(dirname "$0")/env.sh"

adb emu kill 2>/dev/null || true
pkill -f "emulator.*${ANDROID_AVD_NAME}" 2>/dev/null || true
pkill -f "Xvfb ${ANDROID_EMULATOR_DISPLAY}" 2>/dev/null || true
echo "Stopped."
