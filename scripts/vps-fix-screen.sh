#!/usr/bin/env bash
# Replit Shell: VPS agent + emulator + screenshot test
set -euo pipefail

VPS_HOST="${1:-151.247.197.242}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MINI="$ROOT/artifacts/virtual-device/scripts/vps-termux-mini.sh"
AGENT="$ROOT/artifacts/virtual-device/scripts/emulator-agent.py"

echo "=== VPS fix screen → root@${VPS_HOST} ==="
[[ -f "$MINI" ]] || { echo "ERROR: $MINI missing"; exit 1; }
[[ -f "$AGENT" ]] || { echo "ERROR: $AGENT missing"; exit 1; }

echo "SSH password (VPS root)..."
ssh -o StrictHostKeyChecking=accept-new "root@${VPS_HOST}" "mkdir -p /root/virtual-device/scripts"
scp -o StrictHostKeyChecking=accept-new "$AGENT" "root@${VPS_HOST}:/root/virtual-device/scripts/emulator-agent.py"
VD_SKIP_AGENT_WRITE=1 ssh -o StrictHostKeyChecking=accept-new "root@${VPS_HOST}" 'bash -s' < "$MINI"

echo ""
echo "=== Replit API screenshot test ==="
sleep 2
curl -s "http://127.0.0.1:8080/api/virtual-device/emulator/screenshot.jpg" -o /tmp/replit-screen.jpg || true
SZ=$(wc -c < /tmp/replit-screen.jpg 2>/dev/null || echo 0)
echo "replit screenshot: ${SZ} bytes"
if [[ "$SZ" -lt 5000 ]]; then
  echo "Response:"
  head -c 200 /tmp/replit-screen.jpg 2>/dev/null; echo ""
  echo "❌ Replit se VPS screenshot fail — UI mein Connect dubara dabao"
  exit 1
fi
echo "✅ Screen fix OK — GMAIL CREATE refresh karo"
