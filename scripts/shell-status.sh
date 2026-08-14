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
echo "  ❌ Chrome mein sisko.repl.co:5173 MAT likho — bahar se band rehta hai"
echo "  ✅ Replit APP kholo → apna project → upar 'Webview' / preview icon dabao"
echo "  ✅ Ya Replit browser tab mein project ke andar preview kholo"
echo ""
echo "  Agar dono band hon: bash scripts/shell-run-bg.sh"
