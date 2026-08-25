#!/usr/bin/env bash
# Start VPS proxy agent (port 9090) for per-account emulator proxy.
set -euo pipefail
source "$(dirname "$0")/env.sh"

PORT="${PROXY_AGENT_PORT:-9090}"
PID_FILE="/root/proxy-agent.pid"
SCRIPT="/root/virtual-device/scripts/proxy-agent.py"

if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "proxy-agent already running (pid $(cat "$PID_FILE"))"
  exit 0
fi

iptables -C INPUT -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null || \
  iptables -I INPUT -p tcp --dport "$PORT" -j ACCEPT || true

nohup python3 "$SCRIPT" > /root/proxy-agent.log 2>&1 &
echo $! > "$PID_FILE"
sleep 1
curl -fsS "http://127.0.0.1:${PORT}/health" && echo " proxy-agent OK"
