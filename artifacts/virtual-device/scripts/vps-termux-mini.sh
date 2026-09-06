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

if [[ "${VD_SKIP_AGENT_WRITE:-}" != "1" ]]; then
cat > /root/virtual-device/scripts/emulator-agent.py << 'PY'
#!/usr/bin/env python3
import json, subprocess, time
from http.server import BaseHTTPRequestHandler, HTTPServer

SERIAL = "emulator-5555"
PORT = 9091
PRESETS = {
    "create account": [(0.28, 0.86), (0.28, 0.11), (0.22, 0.93)],
    "next": [(0.88, 0.86), (0.88, 0.11)],
    "skip": [(0.12, 0.86), (0.15, 0.93)],
    "for my personal use": [(0.5, 0.72), (0.45, 0.68)],
    "for myself": [(0.5, 0.72)],
    "use mobile": [(0.22, 0.68), (0.28, 0.72)],
    "use your mobile": [(0.22, 0.68)],
    "use your mobile number": [(0.22, 0.68)],
    "first name": [(0.5, 0.42), (0.5, 0.38)],
    "surname": [(0.5, 0.52), (0.5, 0.48)],
    "last name": [(0.5, 0.52)],
}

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

def wake_screen(serial=None):
    serial = serial or detect_serial()
    for args in (
        ["shell", "input", "keyevent", "224"],
        ["shell", "input", "keyevent", "82"],
        ["shell", "wm", "dismiss-keyguard"],
        ["shell", "settings", "put", "system", "screen_off_timeout", "600000"],
    ):
        try:
            subprocess.run(["adb", "-s", serial, *args], capture_output=True, timeout=10)
        except Exception:
            pass
    time.sleep(0.35)
    try:
        w, h = size_for(serial)
        subprocess.run(
            ["adb", "-s", serial, "shell", f"input swipe {w//2} {int(h*0.75)} {w//2} {int(h*0.25)} 250"],
            capture_output=True, timeout=10,
        )
    except Exception:
        pass
    time.sleep(0.25)

def detect_serial():
    try:
        r = subprocess.run(["adb", "devices"], capture_output=True, text=True, timeout=10)
        for line in r.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == "device":
                return parts[0]
    except Exception:
        pass
    return SERIAL

def size_for(serial):
    try:
        r = subprocess.run(["adb", "-s", serial, "shell", "wm", "size"], capture_output=True, text=True, timeout=10)
        for p in r.stdout.replace("Physical size:", "").split():
            if "x" in p:
                w, h = p.split("x", 1)
                return int(w), int(h)
    except Exception:
        pass
    return 1080, 1920

def valid_png(data):
    return len(data) > 1000 and data[:8] == b"\x89PNG\r\n\x1a\n"

def screenshot_png():
    serial = detect_serial()
    errors = []
    for attempt in range(3):
        wake_screen(serial)
        r = subprocess.run(
            ["adb", "-s", serial, "exec-out", "screencap", "-p"],
            capture_output=True, timeout=45,
        )
        if r.returncode == 0 and valid_png(r.stdout):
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
        if valid_png(data):
            return data
        errors.append(f"bad-png:{len(data)}")
    raise RuntimeError("screencap failed — " + "; ".join(errors[-5:]))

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
                idx = min(int(data.get("index", 0)), len(PRESETS[label]) - 1)
                rx, ry = PRESETS[label][idx]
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
            elif self.path == "/wake":
                wake_screen()
                self.json(200, {"ok": True})
            else:
                self.json(404, {"error": "not found"})
        except Exception as e:
            self.json(500, {"error": str(e)})

if __name__ == "__main__":
    print(f"[emulator-agent] :{PORT} {SERIAL}")
    HTTPServer(("0.0.0.0", PORT), H).serve_forever()
PY
fi
chmod +x /root/virtual-device/scripts/emulator-agent.py
iptables -C INPUT -p tcp --dport 9091 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport 9091 -j ACCEPT || true

echo "=== [2/4] adb / emulator ==="
source /root/virtual-device/scripts/env.sh
adb devices -l || true

# Stale offline emulators confuse adb
adb devices 2>/dev/null | awk '/offline/{print $1}' | while read -r off; do
  adb disconnect "$off" 2>/dev/null || true
done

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

echo "Boot check for $SERIAL..."
for _ in $(seq 1 30); do
  BC=$(adb -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n' || true)
  [[ "$BC" == "1" ]] && break
  sleep 2
done
adb -s "$SERIAL" shell settings put system screen_off_timeout 600000 2>/dev/null || true
adb -s "$SERIAL" shell input keyevent 224 2>/dev/null || true

echo "=== [3/4] start emulator-agent (adb PATH set) ==="
pkill -f emulator-agent.py 2>/dev/null || true
sleep 1
ADB_BIN="$(command -v adb)"
export ADB_BIN
nohup env PATH="$PATH" ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-}" ADB_BIN="$ADB_BIN" \
  python3 /root/virtual-device/scripts/emulator-agent.py > /root/emulator-agent.log 2>&1 &
sleep 2
echo "agent adb: ${ADB_BIN:-missing}"

echo "=== [4/4] health + screenshot ==="
curl -fsS "http://127.0.0.1:9091/health" && echo ""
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
  echo "❌ screenshot fail — agent log:"
  curl -s "http://127.0.0.1:9091/screenshot" | head -c 500; echo ""
  tail -30 /root/emulator-agent.log 2>/dev/null || true
  echo "--- adb screencap direct ---"
  adb -s "$SERIAL" exec-out screencap -p 2>/dev/null | wc -c || true
  exit 1
fi
