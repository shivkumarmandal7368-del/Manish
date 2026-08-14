#!/usr/bin/env bash
# Termux/VPS pe paste karo — Replit/GitHub ki zaroorat NAHI
set -euo pipefail
mkdir -p /root/virtual-device/scripts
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

def tap(x, y):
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
        if self.path in ("/health", "/"):
            self.json(200, {"ok": True, "serial": SERIAL, "mode": "vps-local"})
        elif self.path == "/screenshot":
            png = subprocess.run(["adb", "-s", SERIAL, "exec-out", "screencap", "-p"], capture_output=True, timeout=35, check=True).stdout
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(png)
        else:
            self.json(404, {"error": "not found"})

    def do_POST(self):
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

if __name__ == "__main__":
    print(f"[emulator-agent] :{PORT} {SERIAL}")
    HTTPServer(("0.0.0.0", PORT), H).serve_forever()
PY
chmod +x /root/virtual-device/scripts/emulator-agent.py
iptables -C INPUT -p tcp --dport 9091 -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport 9091 -j ACCEPT || true
nohup python3 /root/virtual-device/scripts/emulator-agent.py > /root/emulator-agent.log 2>&1 &
sleep 2
curl -fsS http://127.0.0.1:9091/health && echo "" && echo "✅ FAST agent OK — Replit UI mein Connect dabao"
