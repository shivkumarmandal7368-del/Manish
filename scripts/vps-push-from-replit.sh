#!/usr/bin/env bash
# Replit Shell se VPS pe FAST agent install — sisko.repl.co ki zaroorat nahi
# Usage: bash scripts/vps-push-from-replit.sh 151.247.197.242
set -euo pipefail

VPS_HOST="${1:-151.247.197.242}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SCRIPT_URL="http://127.0.0.1:8080/api/virtual-device/vps-setup.sh"
MINI="$ROOT/artifacts/virtual-device/scripts/vps-termux-mini.sh"

echo "=== VPS FAST install → root@${VPS_HOST} ==="

if curl -sf "$SCRIPT_URL" >/tmp/vps-install.sh 2>/dev/null; then
  echo "Local API se script mil gayi"
elif [[ -f "$MINI" ]]; then
  cp "$MINI" /tmp/vps-install.sh
  echo "Local file se script use kar rahe hain"
else
  echo "ERROR: API nahi chal rahi — pehle: bash scripts/shell-run-bg.sh"
  exit 1
fi

echo "SSH password maangega (VPS root)..."
ssh -o StrictHostKeyChecking=accept-new "root@${VPS_HOST}" 'bash -s' < /tmp/vps-install.sh

echo ""
echo "✅ Done — browser mein GMAIL CREATE → Connect → FAST ✓"
