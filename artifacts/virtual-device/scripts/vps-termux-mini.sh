#!/usr/bin/env bash
# VPS pe FAST agent + emulator check — Termux ya Replit SSH se
set -euo pipefail

mkdir -p /root/virtual-device/scripts

cat > /root/virtual-device/scripts/env.sh << 'ENV'
ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$HOME/.android-sdk}"
ANDROID_HOME="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
export ANDROID_SDK_ROOT ANDROID_HOME ANDROID_SDK_HOME="${ANDROID_SDK_HOME:-$HOME}"
ANDROID_AVD_NAME="${ANDROID_AVD_NAME:-vanguard_pixel}"
ANDROID_EMULATOR_PORT="${ANDROID_EMULATOR_PORT:-5555}"
ANDROID_EMULATOR_DISPLAY="${ANDROID_EMULATOR_DISPLAY:-:99}"
PATH="$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$ANDROID_SDK_ROOT/platform-tools:$ANDROID_SDK_ROOT/emulator:$PATH"
export PATH
ENV

echo "=== [1/4] emulator-agent (port 9091) ==="
pkill -f emulator-agent.py 2>/dev/null || true
sleep 1

cat > /root/virtual-device/scripts/emulator-agent.py << 'PY'
#!/usr/bin/env python3
import json, subprocess, time
from http.server import BaseHTTPRequestHandler, HTTPServer

SERIAL = "emulator-5555"
PORT = 9091
PRESETS = {"create account": (0.28, 0.86), "next": (0.88, 0.86), "skip": (0.12, 0.86)}

def adb(*args):
    return subprocess.run(["adb", "-s", SERIAL, *args], capture_output=True, text=True, timeout=25, check=True)

def shell(cmd):
    return adb("shell", cmd).stdout.strip()

def size():
    try:
        for p in shell("wm size").replace("Physical size:", "").split():
            if "x" in p:
                w, h = p.split("x", 1)
                return int(w), int(h)
    except Exception:
        pass
    return 1080, 1920

def wake_screen():
    try:
        shell("input keyevent 224")
        time.sleep(0.3)
        shell("wm dismiss-keyguard")
    except Exception:
        pass

def screenshot_png():
    wake_screen()
    r = subprocess.run(
        ["adb", "-s", SERIAL, "exec-out", "screencap", "-p"],
        capture_output=True, timeout=45,
    )
    if r.returncode == 0 and len(r.stdout) > 1000:
        return r.stdout
    # fallback: screencap to file then pull
    shell("screencap -p /sdcard/vd_screen.png")
    r2 = subprocess.run(
        ["adb", "-s", SERIAL, "pull", "/sdcard/vd_screen.png", "/tmp/vd_screen.png"],
        capture_output=True, timeout=45,
    )
    if r2.returncode != 0:
        err = (r.stderr or r2.stderr or b"").decode(errors="replace")[:200]
        raise RuntimeError(f"screencap fail: {err or 'unknown'}")
    with open("/tmp/vd_screen.png", "rb") as f:
        data = f.read()
    if len(data) < 1000:
        raise RuntimeError("screencap empty — emulator screen off?")
    return data

def tap(x, y):
    wake_screen()
    rx, ry = int(round(x)), int(round(y))
    cmd = f"input swipe {rx} {ry} {rx} {ry} 50"
    shell(cmd)
    time.sleep(0.08)
    shell(cmd)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        print("[agent]", *a)

    def json(self, code, data):
        b = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(b)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()

    def do_GET(self):
        try:
            if self.path in ("/health", "/"):
                self.json(200, {"ok": True, "serial": SERIAL, "mode": "vps-local"})
            elif self.path == "/screenshot":
                png = screenshot_png()
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(png)
            else:
                self.json(404, {"error": "not found"})
        except Exception as e:
            self.json(500, {"error": str(e)})

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(n).decode() if n else "{}")
            if self.path == "/tap":
                tap(float(data["x"]), float(data["y"]))
                self.json(200, {"ok": True})
            elif self.path == "/tap-label":
                w, h = size()
                label = str(data.get("label", "")).strip().lower()
                if label not in PRESETS:
                    self.json(400, {"error": label})
                    return
                rx, ry = PRESETS[label]
                tap(rx * w, ry * h)
                self.json(200, {"ok": True, "label": label})
            elif self.path == "/key":
                keys = {"back": 4, "home": 3, "enter": 66}
                code = keys.get(str(data.get("key", "")).lower())
                if not code:
                    self.json(400, {"error": "key"})
                    return
                shell(f"input keyevent {code}")
                self.json(200, {"ok": True})
            elif self.path == "/text":
                t = str(data.get("text", ""))
                safe = t.replace("\\", "\\\\").replace('"', '\\"')
                try:
                    shell(f'cmd clipboard set-text "{safe}"')
                    shell("input keyevent 279")
                except Exception:
                    shell("input text " + t.replace(" ", "%s"))
                self.json(200, {"ok": True})
            else:
                self.json(404, {"error": "not found"})
        except Exception as e:
            self.json(500, {"error": str(e)})

if __name__ == "__main__":
    print(f"[emulator-agent] :{PORT} {SERIAL}")
    HTTPServer(("0.0.0.0", PORT), H).serve_forever()
PY
chmod +x /root/virtual-device/scripts/emulator-agent.py
iptables -C INPUT -p tcp --dport 9091 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport 9091 -j ACCEPT || true
nohup python3 /root/virtual-device/scripts/emulator-agent.py > /root/emulator-agent.log 2>&1 &
sleep 2

echo "=== [2/4] adb / emulator ==="
source /root/virtual-device/scripts/env.sh
adb devices -l || true

SERIAL="emulator-${ANDROID_EMULATOR_PORT}"
if ! adb -s "$SERIAL" get-state 2>/dev/null | grep -q device; then
  echo "Emulator offline — start kar rahe hain..."
  if [[ -f /root/virtual-device/scripts/android-start.sh ]]; then
    bash /root/virtual-device/scripts/android-start.sh || true
  elif command -v emulator >/dev/null 2>&1; then
    if ! pgrep -f "emulator.*${ANDROID_AVD_NAME}" >/dev/null 2>&1; then
      export DISPLAY="${ANDROID_EMULATOR_DISPLAY}"
      command -v Xvfb >/dev/null && pgrep -f "Xvfb" >/dev/null || Xvfb "$DISPLAY" -screen 0 1280x720x24 >/dev/null 2>&1 &
      sleep 2
      nohup emulator -avd "$ANDROID_AVD_NAME" -port "$ANDROID_EMULATOR_PORT" \
        -no-audio -no-boot-anim -no-metrics -gpu swiftshader_indirect -accel on -no-window \
        >/root/emulator.log 2>&1 &
    fi
    echo "Boot wait (90s)..."
    sleep 90
    adb -s "$SERIAL" wait-for-device 2>/dev/null || true
  else
    echo "WARN: emulator command nahi — purana VPS setup missing"
  fi
fi

echo "=== [3/4] agent health ==="
curl -fsS "http://127.0.0.1:9091/health" && echo ""

echo "=== [4/4] screenshot test ==="
if curl -fsS -o /tmp/vps-screen.png "http://127.0.0.1:9091/screenshot"; then
  SZ=$(wc -c < /tmp/vps-screen.png)
  echo "screenshot: ${SZ} bytes"
  if [[ "$SZ" -lt 5000 ]]; then
    echo "❌ Screenshot chhoti hai — emulator boot nahi hua?"
    cat /tmp/vps-screen.png
    exit 1
  fi
  echo "✅ VPS screen OK — Replit UI mein Connect dabao"
else
  echo "❌ screenshot fail — cat /root/emulator-agent.log"
  tail -20 /root/emulator-agent.log 2>/dev/null || true
  exit 1
fi
