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
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

ADB_SERIAL = os.environ.get("ADB_SERIAL", "emulator-5555")
LISTEN_PORT = int(os.environ.get("EMULATOR_AGENT_PORT", "9091"))

FAST_TAPS: dict[str, list[tuple[float, float]]] = {
    "create account": [(0.28, 0.11), (0.28, 0.86), (0.22, 0.93)],
    "next": [(0.88, 0.11), (0.88, 0.86)],
    "skip": [(0.12, 0.86), (0.15, 0.93)],
}

_screen_lock = threading.Lock()


def _adb(*args: str, timeout: int = 25) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["adb", "-s", ADB_SERIAL, *args],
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


def _screenshot_png() -> bytes:
    with _screen_lock:
        return subprocess.run(
            ["adb", "-s", ADB_SERIAL, "exec-out", "screencap", "-p"],
            capture_output=True,
            timeout=35,
            check=True,
        ).stdout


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
                self._json(200, {"ok": True, "serial": ADB_SERIAL, "mode": "vps-local"})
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
                    rx, ry = presets[0]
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
    print(f"[emulator-agent] local adb @ {ADB_SERIAL} — port {LISTEN_PORT}")
    HTTPServer(("0.0.0.0", LISTEN_PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
