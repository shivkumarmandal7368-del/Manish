#!/usr/bin/env bash
# Expose VPS emulator via network-accessible adb server (port 5037).
set -euo pipefail
source "$(dirname "$0")/env.sh"

ADB_PORT="${ADB_SERVER_PORT:-5037}"
PID_FILE="/root/adb-server.pid"

if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "adb server already running (pid $(cat "$PID_FILE"))"
  exit 0
fi

adb kill-server 2>/dev/null || true
nohup adb -a -P "$ADB_PORT" nodaemon server > /root/adb-server.log 2>&1 &
echo $! > "$PID_FILE"
sleep 2

iptables -C INPUT -p tcp --dport "$ADB_PORT" -j ACCEPT 2>/dev/null || \
  iptables -I INPUT -p tcp --dport "$ADB_PORT" -j ACCEPT || true

echo "adb server listening on 0.0.0.0:$ADB_PORT"
adb devices -l
