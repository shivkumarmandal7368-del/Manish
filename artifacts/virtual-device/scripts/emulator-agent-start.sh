#!/usr/bin/env bash
# Start VPS emulator control agent (port 9091) — LOCAL adb, fast taps.
set -euo pipefail
source "$(dirname "$0")/env.sh"

PORT="${EMULATOR_AGENT_PORT:-9091}"
PID_FILE="/root/emulator-agent.pid"
SCRIPT="/root/virtual-device/scripts/emulator-agent.py"

if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "emulator-agent already running (pid $(cat "$PID_FILE"))"
  curl -fsS "http://127.0.0.1:${PORT}/health" && echo ""
  exit 0
fi

iptables -C INPUT -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null || \
  iptables -I INPUT -p tcp --dport "$PORT" -j ACCEPT || true

ADB_BIN="$(command -v adb)"
export ADB_BIN
nohup env PATH="$PATH" ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-}" ADB_BIN="$ADB_BIN" \
  python3 "$SCRIPT" > /root/emulator-agent.log 2>&1 &
echo $! > "$PID_FILE"
sleep 1
curl -fsS "http://127.0.0.1:${PORT}/health" && echo " emulator-agent OK (fast local adb)"
