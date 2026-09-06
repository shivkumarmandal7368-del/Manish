#!/usr/bin/env bash
# Sirf ek emulator chalao — 5554/5555 duplicate fix
set -euo pipefail
source "$(dirname "$0")/env.sh"

echo "[android-restart] stopping old emulators..."
pkill -f "emulator.*-avd" 2>/dev/null || true
sleep 3
adb devices 2>/dev/null | grep emulator | cut -f1 | while read -r s; do
  adb -s "$s" emu kill 2>/dev/null || true
done
sleep 2

bash "$(dirname "$0")/android-start.sh"
bash "$(dirname "$0")/adb-server-start.sh"
bash "$(dirname "$0")/proxy-agent-start.sh"
bash "$(dirname "$0")/android-status.sh"
