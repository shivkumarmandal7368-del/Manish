#!/usr/bin/env python3
"""VPS proxy agent — forwards emulator traffic through residential proxy (gost)."""
from __future__ import annotations

import json
import os
import signal
import subprocess
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

GOST_BIN = Path(os.environ.get("GOST_BIN", "/root/.local/bin/gost"))
GOST_URL = os.environ.get(
    "GOST_DOWNLOAD_URL",
    "https://github.com/go-gost/gost/releases/download/v3.2.6/gost_3.2.6_linux_amd64.tar.gz",
)
LOCAL_PORT = int(os.environ.get("EMULATOR_PROXY_PORT", "18111"))
ADB_SERIAL = os.environ.get("ADB_SERIAL", "emulator-5555")
LISTEN_PORT = int(os.environ.get("PROXY_AGENT_PORT", "9090"))

_gost_proc: subprocess.Popen | None = None


def _adb(*args: str) -> None:
    subprocess.run(
        ["adb", "-s", ADB_SERIAL, *args],
        check=True,
        timeout=30,
        capture_output=True,
    )


def _ensure_gost() -> None:
    if GOST_BIN.is_file():
        return
    GOST_BIN.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path("/tmp/gost.tgz")
    try:
        urllib.request.urlretrieve(GOST_URL, tmp)
    except urllib.error.HTTPError as e:
        raise RuntimeError(
            f"gost download fail ({e.code}) — VPS pe manually install karo: {GOST_URL}"
        ) from e
    subprocess.run(["tar", "-xzf", str(tmp), "-C", str(GOST_BIN.parent)], check=True)
    extracted = GOST_BIN.parent / "gost"
    if extracted.is_file() and extracted != GOST_BIN:
        extracted.rename(GOST_BIN)
    # legacy v2 layout fallback
    legacy = list(GOST_BIN.parent.glob("gost_*_linux_amd64/gost"))
    if legacy and not GOST_BIN.is_file():
        legacy[0].rename(GOST_BIN)
    tmp.unlink(missing_ok=True)
    if not GOST_BIN.is_file():
        raise RuntimeError("gost binary extract fail — check GOST_DOWNLOAD_URL")
    GOST_BIN.chmod(0o755)


def _stop_gost() -> None:
    global _gost_proc
    if _gost_proc and _gost_proc.poll() is None:
        _gost_proc.send_signal(signal.SIGTERM)
        try:
            _gost_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            _gost_proc.kill()
    _gost_proc = None


def _fetch_exit_ip(proxy_url: str) -> str | None:
    try:
        proxy_handler = urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
        opener = urllib.request.build_opener(proxy_handler)
        with opener.open("http://ip-api.com/json/?fields=query,hosting", timeout=15) as resp:
            data = json.loads(resp.read().decode())
            return str(data.get("query", "")) or None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError):
        return None


def set_proxy(upstream_url: str) -> dict:
    global _gost_proc
    _ensure_gost()
    _stop_gost()

    _gost_proc = subprocess.Popen(
        [str(GOST_BIN), f"-L=http://127.0.0.1:{LOCAL_PORT}", f"-F={upstream_url}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    local_proxy = f"127.0.0.1:{LOCAL_PORT}"
    _adb("shell", "settings", "put", "global", "http_proxy", local_proxy)
    _adb("shell", "settings", "put", "global", "global_http_proxy_host", "127.0.0.1")
    _adb("shell", "settings", "put", "global", "global_http_proxy_port", str(LOCAL_PORT))

    exit_ip = _fetch_exit_ip(f"http://{local_proxy}")
    return {"ok": True, "localPort": LOCAL_PORT, "exitIp": exit_ip}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        print(f"[proxy-agent] {self.address_string()} {fmt % args}")

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path in ("/health", "/"):
            self._json(200, {"ok": True, "gost": GOST_BIN.is_file()})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/set-proxy":
            self._json(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        try:
            data = json.loads(self.rfile.read(length).decode() or "{}")
            url = str(data.get("url", "")).strip()
            if not url:
                self._json(400, {"error": "url required"})
                return
            result = set_proxy(url)
            self._json(200, result)
        except subprocess.CalledProcessError as e:
            self._json(500, {"error": f"adb/gost failed: {e}"})
        except Exception as e:
            self._json(500, {"error": str(e)})


def main() -> None:
    print(f"[proxy-agent] listening on 0.0.0.0:{LISTEN_PORT}")
    HTTPServer(("0.0.0.0", LISTEN_PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
