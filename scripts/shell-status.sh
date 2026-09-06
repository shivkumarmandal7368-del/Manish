#!/usr/bin/env bash
# Replit Shell — API + Web chal rahe hain ya nahi
set -uo pipefail

echo "=== Ports (local) ==="
for p in 8080 5173; do
  if curl -sf "http://127.0.0.1:${p}/" -o /dev/null 2>/dev/null || curl -sf "http://127.0.0.1:${p}/api/healthz" -o /dev/null 2>/dev/null; then
    echo "  :${p}  ✅ UP"
  else
    echo "  :${p}  ❌ DOWN"
  fi
done

echo ""
echo "=== API healthz ==="
curl -sf "http://127.0.0.1:8080/api/healthz" 2>/dev/null || echo "  API nahi chal rahi"

echo ""
echo "=== Web UI ==="
if curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>/dev/null; then
  echo "  Web ✅ local pe chal raha hai"
else
  echo "  Web ❌ band — chalao: bash scripts/shell-restart-web.sh"
fi

echo ""
echo "=== UI kaise kholein (phone) ==="
echo "  ❌ sisko.repl.co:5173 MAT use karo"
echo "  ✅ https://sisko.repl.co  (bina :5173)"
echo "  ✅ Ya Replit app → project preview"
echo ""
if curl -sf "http://127.0.0.1:8080/" 2>/dev/null | grep -qi "<html"; then
  echo "  UI :8080 ✅ (API ke saath)"
elif curl -sf "http://127.0.0.1:5173/" -o /dev/null 2>/dev/null; then
  echo "  UI :5173 ✅ (purana vite dev)"
else
  echo "  UI ❌ — chalao: bash scripts/shell-phone.sh"
  echo "  (shell tab BAND MAT KARO jab tak kaam kar rahe ho)"
fi
