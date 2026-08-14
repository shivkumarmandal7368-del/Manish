#!/usr/bin/env bash
# VPS pe scripts download + FAST agent start (Termux se ek command).
# Usage:
#   curl -fsSL "https://raw.githubusercontent.com/shivkumarmandal7368-del/Manish/main/artifacts/virtual-device/scripts/vps-quick-setup.sh" | bash
#
# Ya pehle se repo clone ho to:
#   bash /root/virtual-device/scripts/vps-quick-setup.sh

set -euo pipefail

REPO_RAW="${REPO_RAW:-https://raw.githubusercontent.com/shivkumarmandal7368-del/Manish/main/artifacts/virtual-device/scripts}"
DEST="${VD_SCRIPTS:-/root/virtual-device/scripts}"

echo "=== VPS Quick Setup ==="
echo "Scripts → $DEST"

mkdir -p "$DEST"

FILES=(
  env.sh
  vps-fix-proxy.sh
  proxy-agent.py
  proxy-agent-start.sh
  emulator-agent.py
  emulator-agent-start.sh
  adb-server-start.sh
  android-start.sh
  android-status.sh
  android-restart.sh
)

for f in "${FILES[@]}"; do
  echo "  download $f"
  curl -fsSL -o "$DEST/$f" "$REPO_RAW/$f"
done

chmod +x "$DEST"/*.sh 2>/dev/null || true

echo ""
echo "=== [1/4] ADB server (port 5037) ==="
bash "$DEST/adb-server-start.sh" 2>/dev/null || echo "WARN: adb-server-start skip"

echo "=== [2/4] Emulator check ==="
bash "$DEST/android-status.sh" 2>/dev/null || echo "WARN: emulator OFF — bash $DEST/android-start.sh"

echo "=== [3/4] Proxy agent (9090) ==="
bash "$DEST/vps-fix-proxy.sh" || bash "$DEST/proxy-agent-start.sh" || true

echo "=== [4/4] FAST emulator-agent (9091) ==="
bash "$DEST/emulator-agent-start.sh"

echo ""
echo "✅ Done!"
echo "   curl http://127.0.0.1:9090/health   ← proxy"
echo "   curl http://127.0.0.1:9091/health   ← FAST tap (VMOS jaisa)"
echo ""
echo "Replit: git pull + bash scripts/upgrade-api.sh → UI mein FAST ✓ dikhega"
