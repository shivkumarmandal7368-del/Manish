#!/usr/bin/env python3
"""
VPS Emulator Agent — LOCAL adb (fast, VMOS jaisa feel).

Replit se remote `adb -H VPS` slow hai (har command internet se).
Yeh agent VPS pe chalta hai — adb localhost, tap/screenshot ~50-200ms.

Port: 9091 (PROXY_AGENT 9090 alag hai)
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

ADB_SERIAL = os.environ.get("ADB_SERIAL", "emulator-5555")
LISTEN_PORT = int(os.environ.get("EMULATOR_AGENT_PORT", "9091"))

FAST_TAPS: dict[str, list[tuple[float, float]]] = {
    "create account": [(0.28, 0.86), (0.28, 0.11), (0.22, 0.93)],
    "next": [(0.88, 0.86), (0.88, 0.11), (0.85, 0.93)],
    "skip": [(0.12, 0.86), (0.15, 0.93), (0.88, 0.11)],
    "for my personal use": [(0.5, 0.72), (0.45, 0.68)],
    "for myself": [(0.5, 0.72)],
    "use mobile": [(0.22, 0.68), (0.28, 0.72)],
    "use your mobile": [(0.22, 0.68)],
    "use your mobile number": [(0.22, 0.68)],
    "first name": [(0.5, 0.42), (0.5, 0.38)],
    "surname": [(0.5, 0.52), (0.5, 0.48)],
    "last name": [(0.5, 0.52)],
    "i agree": [(0.85, 0.92)],
    "agree": [(0.85, 0.92)],
}

_screen_lock = threading.Lock()
_adb_path: str | None = None


def _adb_bin() -> str:
    global _adb_path
    if _adb_path:
        return _adb_path
    explicit = os.environ.get("ADB_BIN", "").strip()
    if explicit and os.path.isfile(explicit):
        _adb_path = explicit
        return _adb_path
    found = shutil.which("adb")
    if found:
        _adb_path = found
        return _adb_path
    for root in (
        os.environ.get("ANDROID_SDK_ROOT", "").strip(),
        os.environ.get("ANDROID_HOME", "").strip(),
        os.path.expanduser("~/.android-sdk"),
        "/root/.android-sdk",
    ):
        if not root:
            continue
        candidate = os.path.join(root, "platform-tools", "adb")
        if os.path.isfile(candidate):
            _adb_path = candidate
            return _adb_path
    _adb_path = "adb"
    return _adb_path


def _adb(*args: str, timeout: int = 25) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [_adb_bin(), "-s", ADB_SERIAL, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        check=True,
    )


def _adb_shell(cmd: str) -> str:
    return _adb("shell", cmd).stdout.strip()


def _screen_size() -> tuple[int, int]:
    try:
        out = _adb_shell("wm size")
        for part in out.replace("Physical size:", "").strip().split():
            if "x" in part:
                w, h = part.split("x", 1)
                return int(w), int(h)
    except (subprocess.CalledProcessError, ValueError):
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


def _detect_serial() -> str:
    try:
        r = subprocess.run(
            [_adb_bin(), "devices"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        for line in r.stdout.splitlines()[1:]:
            parts = line.split()
            if len(parts) >= 2 and parts[1] == "device":
                return parts[0]
    except Exception:
        pass
    return ADB_SERIAL


def _wake_screen(serial: str) -> None:
    for args in (
        ["shell", "input", "keyevent", "224"],
        ["shell", "input", "keyevent", "82"],
        ["shell", "wm", "dismiss-keyguard"],
        ["shell", "settings", "put", "system", "screen_off_timeout", "600000"],
    ):
        try:
            subprocess.run(
                [_adb_bin(), "-s", serial, *args],
                capture_output=True,
                timeout=10,
            )
        except Exception:
            pass
    time.sleep(0.35)
    try:
        r = subprocess.run(
            [_adb_bin(), "-s", serial, "shell", "wm", "size"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        w, h = 1080, 1920
        for part in r.stdout.replace("Physical size:", "").split():
            if "x" in part:
                w, h = map(int, part.split("x", 1))
                break
        subprocess.run(
            [
                _adb_bin(),
                "-s",
                serial,
                "shell",
                f"input swipe {w // 2} {int(h * 0.75)} {w // 2} {int(h * 0.25)} 250",
            ],
            capture_output=True,
            timeout=10,
        )
    except Exception:
        pass
    time.sleep(0.25)


def _valid_png(data: bytes) -> bool:
    return len(data) > 1000 and data[:8] == b"\x89PNG\r\n\x1a\n"


def _screenshot_png() -> bytes:
    with _screen_lock:
        serial = _detect_serial()
        errors: list[str] = []

        for attempt in range(3):
            _wake_screen(serial)
            r = subprocess.run(
                [_adb_bin(), "-s", serial, "exec-out", "screencap", "-p"],
                capture_output=True,
                timeout=45,
            )
            if r.returncode == 0 and _valid_png(r.stdout):
                return r.stdout
            errors.append(f"exec-out#{attempt}:{r.returncode}:{len(r.stdout)}")
            time.sleep(0.4)

        local = "/tmp/vd_screen.png"
        for remote in ("/data/local/tmp/vd_screen.png", "/sdcard/vd_screen.png"):
            subprocess.run(
                [_adb_bin(), "-s", serial, "shell", "rm", "-f", remote],
                capture_output=True,
                timeout=10,
            )
            r1 = subprocess.run(
                [_adb_bin(), "-s", serial, "shell", "screencap", "-p", remote],
                capture_output=True,
                timeout=45,
            )
            if r1.returncode != 0:
                err = (r1.stderr or b"").decode(errors="replace")[:100]
                errors.append(f"shell-{remote}:{err or r1.returncode}")
                continue
            r2 = subprocess.run(
                [_adb_bin(), "-s", serial, "pull", remote, local],
                capture_output=True,
                timeout=45,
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
            if _valid_png(data):
                return data
            errors.append(f"bad-png-{remote}:{len(data)}")

        raise RuntimeError("screencap failed — " + "; ".join(errors[-5:]))


def _paste_text(text: str) -> None:
    safe = text.replace("\\", "\\\\").replace('"', '\\"')
    try:
        _adb_shell(f'cmd clipboard set-text "{safe}"')
        _adb_shell("input keyevent 279")
        return
    except subprocess.CalledProcessError:
        pass
    escaped = text.replace(" ", "%s")
    _adb_shell(f"input text {escaped}")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[emulator-agent] {self.address_string()} {fmt % args}")

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode() if length else "{}"
        return json.loads(raw or "{}")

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
                self._json(200, {"ok": True, "serial": ADB_SERIAL, "mode": "vps-local", "adb": _adb_bin()})
                return
            if self.path == "/screenshot":
                self._png(_screenshot_png())
                return
            if self.path == "/screen-size":
                w, h = _screen_size()
                self._json(200, {"width": w, "height": h})
                return
            self._json(404, {"error": "not found"})
        except subprocess.CalledProcessError as e:
            self._json(500, {"error": f"adb failed: {e.stderr or e}"})
        except Exception as e:
            self._json(500, {"error": str(e)})

    def do_POST(self) -> None:
        try:
            data = self._read_json()
            if self.path == "/tap":
                x, y = float(data["x"]), float(data["y"])
                _hide_keyboard()
                _tap_xy(x, y)
                self._json(200, {"ok": True})
                return
            if self.path == "/tap-label":
                label = str(data.get("label", "")).strip().lower()
                presets = FAST_TAPS.get(label, [])
                w, h = _screen_size()
                _hide_keyboard()
                if presets:
                    idx = min(int(data.get("index", 0)), len(presets) - 1)
                    rx, ry = presets[idx]
                    _tap_xy(rx * w, ry * h)
                else:
                    self._json(400, {"error": f"unknown label: {label}"})
                    return
                self._json(200, {"ok": True, "label": label})
                return
            if self.path == "/key":
                keys = {"back": 4, "home": 3, "enter": 66}
                key = str(data.get("key", "")).lower()
                code = keys.get(key)
                if not code:
                    self._json(400, {"error": "key required"})
                    return
                _adb_shell(f"input keyevent {code}")
                self._json(200, {"ok": True})
                return
            if self.path == "/text":
                text = str(data.get("text", ""))
                if not text:
                    self._json(400, {"error": "text required"})
                    return
                _paste_text(text)
                self._json(200, {"ok": True})
                return
            if self.path == "/hide-keyboard":
                _hide_keyboard()
                self._json(200, {"ok": True})
                return
            if self.path == "/wake":
                _adb_shell("input keyevent 224")
                self._json(200, {"ok": True})
                return
            self._json(404, {"error": "not found"})
        except subprocess.CalledProcessError as e:
            self._json(500, {"error": f"adb failed: {e.stderr or e}"})
        except Exception as e:
            self._json(500, {"error": str(e)})


def main() -> None:
    print(f"[emulator-agent] adb={_adb_bin()} serial={ADB_SERIAL} port={LISTEN_PORT}")
    HTTPServer(("0.0.0.0", LISTEN_PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
