#!/usr/bin/env bash
# Self-contained VPS FAST setup — Termux mein paste karo (koi curl/GitHub nahi).
# Usage: bash vps-paste-install.sh   OR   curl Replit | bash
set -euo pipefail

DEST="/root/virtual-device/scripts"
mkdir -p "$DEST"

echo "=== Writing emulator-agent (FAST tap, port 9091) ==="
cat > "$DEST/emulator-agent.py" << 'ENDPY'
#!/usr/bin/env python3
from __future__ import annotations
import json, os, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

ADB_SERIAL = os.environ.get("ADB_SERIAL", "emulator-5555")
LISTEN_PORT = int(os.environ.get("EMULATOR_AGENT_PORT", "9091"))
FAST_TAPS = {
    "create account": [(0.28, 0.11), (0.28, 0.86)],
    "next": [(0.88, 0.11), (0.88, 0.86)],
    "skip": [(0.12, 0.86)],
}
_screen_lock = threading.Lock()

def _adb(*args: str, timeout: int = 25):
    return subprocess.run(["adb", "-s", ADB_SERIAL, *args], capture_output=True, text=True, timeout=timeout, check=True)

def _adb_shell(cmd: str) -> str:
    return _adb("shell", cmd).stdout.strip()

def _screen_size():
    try:
        out = _adb_shell("wm size")
        for part in out.replace("Physical size:", "").strip().split():
            if "x" in part:
                w, h = part.split("x", 1)
                return int(w), int(h)
    except Exception:
        pass
    return 1080, 1920

def _tap_xy(x: float, y: float) -> None:
    rx, ry = int(round(x)), int(round(y))
    cmd = f"input swipe {rx} {ry} {rx} {ry} 50"
    _adb_shell(cmd)
    time.sleep(0.08)
    _adb_shell(cmd)

def _hide_keyboard() -> None:
    w, _ = _screen_size()
    _adb_shell(f"input tap {w // 2} 60; input keyevent 111")

def _screenshot_png() -> bytes:
    with _screen_lock:
        serial = ADB_SERIAL
        try:
            r = subprocess.run(["adb", "devices"], capture_output=True, text=True, timeout=10)
            for line in r.stdout.splitlines()[1:]:
                parts = line.split()
                if len(parts) >= 2 and parts[1] == "device":
                    serial = parts[0]
                    break
        except Exception:
            pass
        errors: list[str] = []
        for attempt in range(3):
            for args in (
                ["shell", "input", "keyevent", "224"],
                ["shell", "wm", "dismiss-keyguard"],
                ["shell", "settings", "put", "system", "screen_off_timeout", "600000"],
            ):
                try:
                    subprocess.run(["adb", "-s", serial, *args], capture_output=True, timeout=10)
                except Exception:
                    pass
            time.sleep(0.35)
            r = subprocess.run(
                ["adb", "-s", serial, "exec-out", "screencap", "-p"],
                capture_output=True, timeout=45,
            )
            if r.returncode == 0 and len(r.stdout) > 1000 and r.stdout[:8] == b"\x89PNG\r\n\x1a\n":
                return r.stdout
            errors.append(f"exec-out#{attempt}:{r.returncode}:{len(r.stdout)}")
            time.sleep(0.4)
        local = "/tmp/vd_screen.png"
        for remote in ("/data/local/tmp/vd_screen.png", "/sdcard/vd_screen.png"):
            subprocess.run(["adb", "-s", serial, "shell", "rm", "-f", remote], capture_output=True, timeout=10)
            r1 = subprocess.run(
                ["adb", "-s", serial, "shell", "screencap", "-p", remote],
                capture_output=True, timeout=45,
            )
            if r1.returncode != 0:
                errors.append(f"shell-{remote}:{r1.returncode}")
                continue
            r2 = subprocess.run(
                ["adb", "-s", serial, "pull", remote, local],
                capture_output=True, timeout=45,
            )
            if r2.returncode != 0:
                errors.append(f"pull-{remote}:{r2.returncode}")
                continue
            try:
                with open(local, "rb") as f:
                    data = f.read()
            except OSError as e:
                errors.append(f"read:{e}")
                continue
            if len(data) > 1000 and data[:8] == b"\x89PNG\r\n\x1a\n":
                return data
            errors.append(f"bad-png:{len(data)}")
        raise RuntimeError("screencap failed — " + "; ".join(errors[-5:]))

def _paste_text(text: str) -> None:
    safe = text.replace("\\", "\\\\").replace('"', '\\"')
    try:
        _adb_shell(f'cmd clipboard set-text "{safe}"')
        _adb_shell("input keyevent 279")
        return
    except Exception:
        pass
    _adb_shell("input text " + text.replace(" ", "%s"))

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[emulator-agent] {fmt % args}")
    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        return json.loads(self.rfile.read(length).decode() if length else "{}")
    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def _png(self, data: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
    def do_GET(self) -> None:
        try:
            if self.path in ("/health", "/"):
                self._json(200, {"ok": True, "serial": ADB_SERIAL, "mode": "vps-local"})
            elif self.path == "/screenshot":
                self._png(_screenshot_png())
            else:
                self._json(404, {"error": "not found"})
        except Exception as e:
            self._json(500, {"error": str(e)})
    def do_POST(self) -> None:
        try:
            data = self._read_json()
            if self.path == "/tap":
                _hide_keyboard()
                _tap_xy(float(data["x"]), float(data["y"]))
                self._json(200, {"ok": True})
            elif self.path == "/tap-label":
                label = str(data.get("label", "")).strip().lower()
                presets = FAST_TAPS.get(label, [])
                w, h = _screen_size()
                _hide_keyboard()
                if presets:
                    rx, ry = presets[0]
                    _tap_xy(rx * w, ry * h)
                    self._json(200, {"ok": True, "label": label})
                else:
                    self._json(400, {"error": f"unknown: {label}"})
            elif self.path == "/key":
                keys = {"back": 4, "home": 3, "enter": 66}
                code = keys.get(str(data.get("key", "")).lower())
                if not code:
                    self._json(400, {"error": "key required"})
                    return
                _adb_shell(f"input keyevent {code}")
                self._json(200, {"ok": True})
            elif self.path == "/text":
                t = str(data.get("text", ""))
                if not t:
                    self._json(400, {"error": "text required"})
                    return
                _paste_text(t)
                self._json(200, {"ok": True})
            elif self.path == "/hide-keyboard":
                _hide_keyboard()
                self._json(200, {"ok": True})
            else:
                self._json(404, {"error": "not found"})
        except Exception as e:
            self._json(500, {"error": str(e)})

if __name__ == "__main__":
    print(f"[emulator-agent] port {LISTEN_PORT} serial {ADB_SERIAL}")
    HTTPServer(("0.0.0.0", LISTEN_PORT), Handler).serve_forever()
ENDPY
chmod +x "$DEST/emulator-agent.py"

PORT=9091
PID_FILE="/root/emulator-agent.pid"
pkill -f emulator-agent.py 2>/dev/null || true
sleep 1
iptables -C INPUT -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport "$PORT" -j ACCEPT || true

if [[ -f "$DEST/env.sh" ]]; then
  # shellcheck source=/dev/null
  source "$DEST/env.sh"
fi
ADB_BIN="$(command -v adb || true)"
export ADB_BIN
nohup env PATH="$PATH" ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-}" ADB_BIN="${ADB_BIN:-}" \
  python3 "$DEST/emulator-agent.py" > /root/emulator-agent.log 2>&1 &
echo $! > "$PID_FILE"
sleep 2

echo ""
if curl -fsS "http://127.0.0.1:${PORT}/health"; then
  echo ""
  echo "✅ FAST emulator-agent OK — port 9091"
  echo "Replit UI mein Connect dabao → FAST ✓ dikhega"
else
  echo "❌ agent start fail — log: cat /root/emulator-agent.log"
  echo "Emulator chal raha? adb devices"
  exit 1
fi
