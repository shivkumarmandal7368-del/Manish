#!/usr/bin/env bash
# VPS pe EK BAAR chalao (JuiceSSH se) — proxy 404 fix + proxy-agent restart
set -euo pipefail

echo "=== [1/5] gost install (proxy ke liye zaroori) ==="
mkdir -p /root/.local/bin
curl -fsSL -o /tmp/gost.tgz \
  "https://github.com/go-gost/gost/releases/download/v3.2.6/gost_3.2.6_linux_amd64.tar.gz"
tar -xzf /tmp/gost.tgz -C /root/.local/bin gost
chmod +x /root/.local/bin/gost
/root/.local/bin/gost -V

echo "=== [2/5] purana proxy-agent band ==="
pkill -f proxy-agent.py 2>/dev/null || true
sleep 1

echo "=== [3/5] proxy-agent script update (agar purana ho) ==="
PY="/root/virtual-device/scripts/proxy-agent.py"
if [[ -f "$PY" ]]; then
  sed -i 's|gost_2.11.5_linux_amd64|gost_3.2.6_linux_amd64|g' "$PY" 2>/dev/null || true
  sed -i 's|v2.11.5|v3.2.6|g' "$PY" 2>/dev/null || true
else
  echo "ERROR: $PY nahi mila"
  echo "Pehle scripts upload karo: artifacts/virtual-device/scripts/ -> /root/virtual-device/scripts/"
  exit 1
fi

echo "=== [4/5] proxy-agent start ==="
bash /root/virtual-device/scripts/proxy-agent-start.sh

echo "=== [5/5] check ==="
curl -fsS "http://127.0.0.1:9090/health" && echo "  <- proxy OK"
bash /root/virtual-device/scripts/android-status.sh 2>/dev/null || echo "Emulator check: android-status.sh"

echo ""
echo "✅ VPS proxy fix done — ab Replit se START SIGNUP dubara try karo"
