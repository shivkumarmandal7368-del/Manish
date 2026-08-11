#!/usr/bin/env python3
"""
gmail_uc_checker.py — Gmail login checker via undetected-chromedriver
Called by Node.js browserLoginChecker.ts as a child process.

Input  (stdin):  JSON { "email", "password", "totp"?, "proxy"? }
Output (stdout): JSON { "status", "reason", "totpCode", "debugScreenshot"? }
Logs   (stderr): progress lines prefixed with [UC]
"""
import sys
import json
import os
import time
import random
import base64
import shutil
import subprocess
import tempfile
import fcntl
import socket
import signal as _signal
import re
import secrets

# ── SIGTERM handler — called by Node.js on pause/cancel ───────────────────────
# Node.js sends SIGTERM (not SIGKILL) so we can clean up Chrome + Xvfb properly.
# Without this, Chrome and Xvfb would linger as zombie processes, sharing the
# same profile dir on the next run and getting detected by Google.
_active_driver   = None   # set in check_gmail after Chrome launches
_active_xvfb     = None   # set in check_gmail after Xvfb starts
_active_locks    = []     # (fd, ) pairs to unlock on exit

def _sigterm_cleanup(signum, frame):
    """Graceful shutdown: quit Chrome, kill Xvfb, release locks, exit 0."""
    global _active_driver, _active_xvfb, _active_locks
    try:
        if _active_driver:
            _active_driver.quit()
    except Exception:
        pass
    try:
        if _active_xvfb:
            _active_xvfb.terminate()
            _active_xvfb.wait(timeout=3)
    except Exception:
        pass
    for fd in _active_locks:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
            fd.close()
        except Exception:
            pass
    sys.exit(0)

_signal.signal(_signal.SIGTERM, _sigterm_cleanup)

# ── Cross-process Chrome launch lock ─────────────────────────────────────────
# Multiple Python processes (one per account) can be spawned concurrently.
# Launching Chrome simultaneously from all of them causes OOM crashes.
# This file lock serializes Chrome launches so only ONE Chrome starts at a time.
# Once Chrome is stable (CDP ready), the lock is released so the next can start.
_CHROME_LAUNCH_LOCK_PATH = "/tmp/gmail_checker_chrome_launch.lock"
# Held for the ENTIRE Chrome session — limits simultaneous running Chrome instances to 1.
# Prevents OOM kill when multiple accounts are checked concurrently.
# The launch lock above only covers startup (~3s); this one wraps the full login flow.
_CHROME_SESSION_LOCK_PATH = "/tmp/gmail_checker_chrome_session.lock"


_DEVICE_PROMPT_PHRASES = (
    "check your phone",
    "check the phone",
    "tap yes",
    "google sent a notification",
    "sent a notification to",
    "notification was sent",
    "approve sign-in",
    "approve the sign-in",
    "is it you trying to sign in",
    "open your google app",
    "use your phone to sign in",
    "confirm on your phone",
)

_CHALLENGE_SELECTION_PHRASES = (
    "choose how you want to sign in",
    "how do you want to sign in",
    "get a verification code from the google authenticator app",
    "get a verification code from google authenticator",
    "choose a way to verify",
)


def classify_challenge_surface(
    text: str, method_state: dict, has_visible_totp_input: bool = False
) -> str | None:
    """
    Resolve the ambiguity between Google Prompt and its method-selection page.

    An active, selectable device approval remains a device prompt so the caller
    can choose "Try another way". An unavailable device method must not override
    a selectable non-device method such as Google Authenticator.
    """
    # A rendered verification-code field is definitive. Authenticator wording
    # is shared by the selection card and the actual code-entry form, so no
    # method-selection logic may run before this check.
    if has_visible_totp_input:
        return "totp_input"

    normalized_text = text.lower()
    has_device_prompt = any(phrase in normalized_text for phrase in _DEVICE_PROMPT_PHRASES)
    has_selection_copy = any(
        phrase in normalized_text for phrase in _CHALLENGE_SELECTION_PHRASES
    )
    has_selectable_alternative = bool(
        method_state.get("authenticatorSelectable")
        or method_state.get("selectableNonDeviceMethod")
    )

    # A usable alternate method proves this is a method picker, even if the
    # page also renders a disabled/temporary-unavailable Tap Yes choice.
    if has_selectable_alternative:
        return "challenge_selection"

    # A selectable phone/device choice is an active Google Prompt page. Do not
    # bypass its "Try another way" flow just because it is a clickable method.
    if has_device_prompt and method_state.get("selectableDeviceMethod"):
        return "device_prompt"

    # A page that explicitly presents a method picker must be handled as such,
    # including the all-unavailable case so the state machine can report the
    # absence of any usable verification method accurately.
    if has_selection_copy:
        return "challenge_selection"

    if has_device_prompt:
        # "Try again later", "too many attempts", or a disabled device card is
        # not an active prompt. Continue inspecting the selection page instead
        # of returning verification_required for the unavailable device alone.
        if method_state.get("explicitBlock") or method_state.get("devicePresent"):
            return "challenge_selection"
        return "device_prompt"

    return None


def _find_free_port() -> int:
    """Get a random free TCP port for ChromeDriver to bind on."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        return s.getsockname()[1]


def _find_free_display() -> int:
    """Find a free X display number by checking Xvfb lock files (/tmp/.XN-lock)."""
    for n in range(100, 300):
        if not os.path.exists(f"/tmp/.X{n}-lock"):
            return n
    return random.randint(300, 399)


# ── Structured debug logging ───────────────────────────────────────────────────
#
# Browser behavior is deliberately isolated from these helpers. They only write
# JSON diagnostics to stderr, which Node forwards to the existing job SSE stream.
# Never put a plaintext proxy password or TOTP code in a debug event.

_DEBUG_PREFIX = "[VBC_DEBUG] "
_debug_step = None
_debug_step_started_at = None
_debug_current_url = None
_debug_last_ip = None
_debug_proxy_retries = 0
_proxy_session_id = None
_proxy_sticky_mode = None
_proxy_continuity = None


def _sanitize_debug_value(value):
    """Mask URL passwords while preserving useful account, IP, and error context."""
    import re

    safe = str(value)
    # http(s)://username:password@host → http(s)://username:****@host
    safe = re.sub(
        r"((?:https?|socks5?)://[^:/\s]+):[^@/\s]*@",
        r"\1:****@",
        safe,
        flags=re.IGNORECASE,
    )
    # Avoid emitting numeric one-time codes in a verbose exception message.
    safe = re.sub(r"\b\d{6}\b", "[code]", safe)
    return safe


def debug_event(category: str, message: str, level: str = "info", **fields):
    """Emit a machine-readable debug event for the Browser Check panel."""
    payload = {
        "timestamp": int(time.time() * 1000),
        "level": level,
        "category": category,
        "message": _sanitize_debug_value(message),
    }
    for key, value in fields.items():
        if value is None:
            continue
        payload[key] = _sanitize_debug_value(value) if isinstance(value, str) else value
    print(f"{_DEBUG_PREFIX}{json.dumps(payload, ensure_ascii=False)}", file=sys.stderr, flush=True)


def log(msg: str):
    """Record an existing operational message without changing browser behavior."""
    message = _sanitize_debug_value(msg)
    level = "error" if any(token in message.lower() for token in ("error", "exception", "failed", "traceback")) else "info"
    debug_event("message", message, level)


def debug_step(step: str):
    """Record the active browser milestone and the elapsed time of the prior one."""
    global _debug_step, _debug_step_started_at
    now = time.time()
    previous_duration = None
    if _debug_step_started_at is not None:
        previous_duration = int((now - _debug_step_started_at) * 1000)
    debug_event(
        "step",
        f"Current step: {step}",
        step=step,
        previousStep=_debug_step,
        durationMs=previous_duration,
    )
    _debug_step = step
    _debug_step_started_at = now


def debug_url(url: str):
    """Publish the active browser URL when it changes."""
    global _debug_current_url
    if url and url != _debug_current_url:
        _debug_current_url = url
        debug_event("url", f"Current URL: {url}", url=url)


def debug_ip(label: str, ip: str | None):
    """Publish network identity and make every observed IP change explicit."""
    global _debug_last_ip
    if not ip:
        return
    previous_ip = _debug_last_ip
    debug_event("network", f"{label}: {ip}", event=label.lower().replace(" ", "_"), ip=ip)
    if previous_ip and previous_ip != ip:
        debug_event(
            "network",
            f"IP changed: {previous_ip} → {ip}",
            level="warn",
            event="ip_change",
            ip=ip,
            previousIp=previous_ip,
        )
    _debug_last_ip = ip


def start_proxy_continuity(session_id: str | None, sticky_mode: str | None):
    """Start one immutable exit-IP record for one account execution."""
    global _proxy_session_id, _proxy_sticky_mode, _proxy_continuity
    _proxy_session_id = session_id
    _proxy_sticky_mode = sticky_mode
    _proxy_continuity = {
        "initialExitIp": None,
        "chromeExitIp": None,
        "finalExitIp": None,
        "ipChanged": False,
        "ipChangeReason": None,
    }
    debug_event(
        "proxy",
        f"Sticky proxy session locked for this account: {session_id or 'provider-managed'}",
        event="sticky_session_locked",
        sessionId=session_id,
    )


def observe_proxy_exit_ip(stage: str, ip: str | None) -> bool:
    """Record one Chrome-observed exit IP; a change is diagnostic only."""
    global _proxy_continuity
    if not ip:
        return False
    if _proxy_continuity is None:
        start_proxy_continuity(_proxy_session_id, _proxy_sticky_mode)

    if _proxy_continuity["initialExitIp"] is None:
        _proxy_continuity["initialExitIp"] = ip
        debug_event(
            "proxy",
            f"Initial Exit IP locked at {ip} ({stage})",
            event="initial_exit_ip",
            sessionId=_proxy_session_id,
            ip=ip,
        )
    elif _proxy_continuity["initialExitIp"] != ip:
        _proxy_continuity["ipChanged"] = True
        _proxy_continuity["ipChangeReason"] = (
            f"Provider returned a different exit IP on the {stage} Chrome proxy "
            f"connection while sticky session {_proxy_session_id or 'provider-managed'} was active"
        )

    if stage == "chrome":
        _proxy_continuity["chromeExitIp"] = ip
    elif stage == "final":
        _proxy_continuity["finalExitIp"] = ip

    debug_ip(f"{stage.title()} Exit IP", ip)
    if _proxy_continuity["ipChanged"]:
        debug_event(
            "proxy",
            _proxy_continuity["ipChangeReason"],
            "warn",
            event="exit_ip_changed",
            sessionId=_proxy_session_id,
            ip=ip,
            previousIp=_proxy_continuity["initialExitIp"],
        )
    return bool(_proxy_continuity["ipChanged"])


def proxy_continuity_result() -> dict:
    """Return the audit fields persisted with the account result."""
    continuity = _proxy_continuity or {}
    initial = continuity.get("initialExitIp")
    chrome = continuity.get("chromeExitIp")
    final = continuity.get("finalExitIp")
    changed = bool(continuity.get("ipChanged"))
    reason = continuity.get("ipChangeReason")
    debug_event(
        "proxy",
        "Proxy continuity report — "
        f"sticky session={_proxy_session_id or 'provider-managed'} | "
        f"Initial Exit IP={initial or 'unavailable'} | "
        f"Chrome Exit IP={chrome or 'unavailable'} | "
        f"Final Exit IP={final or 'unavailable'} | "
        f"IP changed={'YES' if changed else 'NO'}"
        + (f" | reason={reason}" if reason else ""),
        "warn" if changed else "info",
        event="proxy_continuity_report",
        sessionId=_proxy_session_id,
        ip=final or chrome or initial,
    )
    return {
        "initialExitIp": initial,
        "finalExitIp": final,
        "ipChanged": changed,
        "ipChangeReason": reason,
    }


def debug_proxy_details(proxy_url: str | None):
    """Expose the assigned proxy user/session while permanently masking password."""
    if not proxy_url:
        debug_event("proxy", "No proxy assigned to this account", level="warn", event="proxy_missing")
        return
    try:
        from urllib.parse import urlsplit, unquote

        proxy = urlsplit(normalize_http_proxy_url(proxy_url))
        username = unquote(proxy.username or "")
        endpoint = f"{proxy.hostname or 'unknown'}:{proxy.port or 3128}"
        session_match = re.search(r"(?:^|-)session-([a-z0-9]+)", username, flags=re.IGNORECASE)
        debug_event(
            "proxy",
            f"Proxy assigned: {username}:****@{endpoint}",
            event="proxy_assigned",
            proxyUsername=username,
            proxyEndpoint=endpoint,
            sessionId=session_match.group(1) if session_match else None,
        )
    except Exception as error:
        debug_event("proxy", f"Unable to inspect assigned proxy: {error}", "error", event="proxy_parse_error")


def debug_server_ip():
    """Log the server's direct egress IP for diagnostics only — never used for Gmail."""
    try:
        import requests as _requests

        response = _requests.get("https://api.ipify.org?format=json", timeout=8)
        response.raise_for_status()
        server_ip = response.json().get("ip")
        debug_event(
            "network",
            f"Server direct IP (debug only, Gmail uses proxy): {server_ip}",
            event="server_ip",
            ip=server_ip,
        )
    except Exception as error:
        debug_event("network", f"Server IP lookup failed: {error}", "warn", event="server_ip_unavailable")


def browser_result_category(result: dict) -> str:
    """Return the stable UI category for a browser-check result."""
    status = result.get("status", "")
    if status == "opened":
        return "open"

    # wrong_password and 2fa_required are definitive negative signals — not_open
    if status in ("wrong_password", "2fa_required"):
        return "not_open"

    if status != "verification_required":
        return "unknown"

    reason = str(result.get("reason", "")).lower()
    is_delete_reason = any(marker in reason for marker in (
        "silently bounced back to password page (automation detected)",
        "google is asking for phone/device verification",
        "uplevelingstep/selection",
    ))
    return "delete" if is_delete_reason else "not_open"


# ── Helpers ───────────────────────────────────────────────────────────────────

def rand_sleep(min_ms: int, max_ms: int):
    time.sleep(random.uniform(min_ms / 1000, max_ms / 1000))


def human_type(element, text: str):
    """Type text quickly like a fast human doing copy-paste — 15-40ms per char.
    Simulates ~150-200 WPM typist. Very rare micro-pause (0.5%) to avoid robotic rhythm.
    Re-finds the element if a stale reference is hit."""
    from selenium.common.exceptions import StaleElementReferenceException
    for char in text:
        for _attempt in range(3):
            try:
                element.send_keys(char)
                break
            except StaleElementReferenceException:
                time.sleep(0.15)
        delay = random.uniform(0.015, 0.040)
        if random.random() < 0.005:          # 0.5% chance — very rare thinking pause
            delay += random.uniform(0.06, 0.12)
        time.sleep(delay)


def reliable_type(driver, element, text: str) -> bool:
    """
    Type into Google login fields using native input events. This avoids the
    brittle xdotool path on private Xvfb displays and looks more like mobile
    keyboard input than bulk send_keys.
    """
    from selenium.common.exceptions import StaleElementReferenceException

    def _set_value(el) -> bool:
        driver.execute_script("""
            var el = arguments[0];
            var value = String(arguments[1] || '');
            el.focus();
            try {
                var proto = window.HTMLInputElement.prototype;
                var setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
                setter.call(el, '');
                setter.call(el, value);
            } catch (e) {
                el.value = value;
            }
            el.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: value,
            }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        """, el, text)
        rand_sleep(80, 180)
        try:
            val = driver.execute_script("return arguments[0].value || '';", el) or ""
            return len(val) >= max(1, len(text) - 2)
        except Exception:
            return True

    for _attempt in range(3):
        try:
            touch_click(driver, element)
            rand_sleep(80, 160)
            if _set_value(element):
                return True
        except StaleElementReferenceException:
            time.sleep(0.12)

    try:
        driver.execute_cdp_cmd("Input.insertText", {"text": text})
        rand_sleep(100, 200)
        val = driver.execute_script("return arguments[0].value || '';", element) or ""
        if len(val) >= max(1, len(text) - 2):
            return True
    except Exception:
        pass

    human_type(element, text)
    try:
        val = driver.execute_script("return arguments[0].value || '';", element) or ""
        return len(val) >= max(1, len(text) - 2)
    except Exception:
        return False


# ── xdotool availability check (cached at module level) ──────────────────────
_XDOTOOL_PATH: str | None = None
_XDOTOOL_CHECKED = False

def _get_xdotool() -> str | None:
    global _XDOTOOL_PATH, _XDOTOOL_CHECKED
    if not _XDOTOOL_CHECKED:
        try:
            p = subprocess.check_output(["which", "xdotool"], encoding="utf8",
                                         stderr=subprocess.DEVNULL).strip()
            _XDOTOOL_PATH = p if p else None
        except Exception:
            _XDOTOOL_PATH = None
        _XDOTOOL_CHECKED = True
    return _XDOTOOL_PATH


def _get_chrome_win_id() -> str | None:
    """Find the Chrome/Chromium window ID via xdotool for targeted typing.
    Returns the window ID string, or None if not found.
    Note: does NOT use --onlyvisible — Xvfb without a window manager never
    marks windows as visible, so --onlyvisible always returns empty."""
    xdt = _get_xdotool()
    if not xdt:
        return None
    display = os.environ.get("DISPLAY", ":0")
    # Try multiple class names — Nix Chromium may register under any of these
    for class_name in ("chromium", "Chromium", "chromium-browser", "google-chrome", "Chrome"):
        try:
            out = subprocess.check_output(
                [xdt, "search", "--class", class_name],
                encoding="utf8", stderr=subprocess.DEVNULL,
                env={**os.environ, "DISPLAY": display},
                timeout=3
            ).strip()
            ids = [i for i in out.splitlines() if i.strip()]
            if ids:
                return ids[-1]  # most recently opened window
        except Exception:
            continue
    return None


def clipboard_type(driver, element, text: str):
    """Simulate clipboard paste — instant text entry like a human Ctrl+V'ing.
    Uses xdotool with explicit Chrome window targeting for authentic key events.
    Falls back to fast send_keys (5–12ms/char ≈ 400 WPM) if xdotool fails or
    if field-value verification shows the text was not actually entered.
    This is the primary typing method — much faster than human_type per character."""
    from selenium.webdriver.common.keys import Keys as _K
    from selenium.common.exceptions import StaleElementReferenceException

    xdt = _get_xdotool()
    display = os.environ.get("DISPLAY", ":0")
    if xdt:
        try:
            # Focus and clear the field first via Selenium
            for _a in range(2):
                try:
                    element.click()
                    element.send_keys(_K.CONTROL + 'a')
                    break
                except Exception:
                    time.sleep(0.05)
            time.sleep(random.uniform(0.03, 0.06))

            # Get Chrome window ID so xdotool types into the right window
            win_id = _get_chrome_win_id()
            xdt_cmd = [xdt, 'type', '--clearmodifiers', '--delay', '0']
            if win_id:
                # Focus the Chrome window explicitly before typing
                subprocess.run(
                    [xdt, 'windowfocus', '--sync', win_id],
                    capture_output=True, timeout=3,
                    env={**os.environ, "DISPLAY": display}
                )
                time.sleep(random.uniform(0.02, 0.04))
                xdt_cmd += ['--window', win_id]
            xdt_cmd += ['--', text]

            result = subprocess.run(
                xdt_cmd, capture_output=True, timeout=10,
                env={**os.environ, "DISPLAY": display}
            )
            if result.returncode == 0:
                time.sleep(random.uniform(0.04, 0.08))
                # Verify the field actually received the text before returning.
                try:
                    val = driver.execute_script("return arguments[0].value;", element) or ""
                    if len(val) >= max(1, len(text) - 2):
                        # Field has the text — xdotool worked
                        return
                    # Field is empty or too short — fall through to send_keys
                    log(f"[clipboard_type] xdotool exit 0 but field value short ({len(val)}/{len(text)}) — using send_keys fallback")
                except Exception:
                    # Can't read value (e.g. password field may block it) — trust xdotool
                    return
            # Non-zero exit or value check failed — fall through to send_keys
        except Exception:
            pass  # fall through to fast send_keys

    # Fallback: fast character-by-character (5–12ms/char ≈ 400+ WPM)
    for char in text:
        for _attempt in range(2):
            try:
                element.send_keys(char)
                break
            except StaleElementReferenceException:
                time.sleep(0.05)
        time.sleep(random.uniform(0.005, 0.012))


def natural_mouse_move(driver, element):
    """Move mouse in a natural curved path to element — overshoot + correction.
    More realistic than straight-line move_to_element. Uses ActionChains offset
    to simulate human hand movement with slight overshoot and course correction."""
    try:
        from selenium.webdriver.common.action_chains import ActionChains
        # Overshoot slightly past the element, pause, then correct to center
        overshoot_x = random.randint(-20, 20)
        overshoot_y = random.randint(-12, 12)
        ac = ActionChains(driver)
        ac.move_to_element_with_offset(element, overshoot_x, overshoot_y)
        ac.pause(random.uniform(0.03, 0.08))
        # Correct to element center
        ac.move_to_element(element)
        ac.pause(random.uniform(0.05, 0.14))
        ac.perform()
    except Exception:
        # Fallback to simple move
        try:
            from selenium.webdriver.common.action_chains import ActionChains
            ActionChains(driver).move_to_element(element).pause(
                random.uniform(0.06, 0.15)).perform()
        except Exception:
            pass


def move_to_element(driver, element):
    """Move mouse naturally to element before interacting (kept for compatibility).
    Delegates to natural_mouse_move for realistic curved path."""
    natural_mouse_move(driver, element)


def touch_click(driver, element):
    """Simulate a real finger tap via JS TouchEvent — critical for Android UA.
    When Chrome's UA is Android mobile, mouse events look robotic. Real phones
    fire touchstart → touchend → click. This replaces ActionChains mouse clicks
    for all login form interactions (email, password, Next buttons, TOTP).

    Falls back to element.click() if JS dispatch fails."""
    try:
        rand_sleep(40, 100)
        driver.execute_script("""
            var el = arguments[0];
            var rect = el.getBoundingClientRect();
            // Random tap point within middle 60% of element (avoids edges)
            var x = Math.round(rect.left + rect.width  * (0.2 + Math.random() * 0.6));
            var y = Math.round(rect.top  + rect.height * (0.2 + Math.random() * 0.6));
            var id = Date.now();
            var initDict = {
                bubbles: true, cancelable: true, composed: true,
                touches: [], targetTouches: [], changedTouches: []
            };
            try {
                var t = new Touch({
                    identifier: id, target: el,
                    clientX: x, clientY: y,
                    screenX: x + window.screenX, screenY: y + window.screenY,
                    pageX: x + window.scrollX, pageY: y + window.scrollY,
                    radiusX: 12, radiusY: 14,
                    rotationAngle: Math.random() * 10,
                    force: 0.7 + Math.random() * 0.2
                });
                var ts = new TouchEvent('touchstart', Object.assign({}, initDict,
                    {touches: [t], targetTouches: [t], changedTouches: [t]}));
                var te = new TouchEvent('touchend', Object.assign({}, initDict,
                    {changedTouches: [t]}));
                el.dispatchEvent(ts);
                el.dispatchEvent(te);
            } catch(touchErr) {
                // TouchEvent constructor not supported (older Chromium) — fire click only
            }
            // Always fire click so the form actually submits
            el.dispatchEvent(new MouseEvent('click', {
                bubbles: true, cancelable: true, composed: true,
                clientX: x, clientY: y
            }));
        """, element)
        rand_sleep(40, 90)
    except Exception:
        try:
            element.click()
        except Exception:
            pass


# ── Phone device profiles — each account gets one assigned randomly ───────────
# Modelled on real flagship Android phones; covers different GPU, screen, memory.
PHONE_PROFILES = [
    # ── Google Pixel ──────────────────────────────────────────────────────────
    {
        "model": "Pixel 6",       "androidVersion": "14",   # Tensor G1
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G78 MP20",
    },
    {
        "model": "Pixel 6a",      "androidVersion": "14",   # Tensor G1
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 6,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G78 MP20",
    },
    {
        "model": "Pixel 7",       "androidVersion": "14",   # Tensor G2
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 730",
    },
    {
        "model": "Pixel 7a",      "androidVersion": "14",   # Tensor G2
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G710 MP7",
    },
    {
        "model": "Pixel 8",       "androidVersion": "14",   # Tensor G3
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 915, "availH": 891, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "Pixel 8 Pro",   "androidVersion": "14",   # Tensor G3
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "Pixel 9",       "androidVersion": "15",   # Tensor G4
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 9, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G715 MP7",
    },
    {
        "model": "Pixel 9 Pro",   "androidVersion": "15",   # Tensor G4
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 9, "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G715 MP7",
    },
    # ── Samsung Galaxy S-series ───────────────────────────────────────────────
    {
        "model": "SM-G991B",      "androidVersion": "14",   # Samsung Galaxy S21
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "ARM", "webglRenderer": "Mali-G78 MP14",
    },
    {
        "model": "SM-S901B",      "androidVersion": "14",   # Samsung Galaxy S22
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 920",
    },
    {
        "model": "SM-S908B",      "androidVersion": "14",   # Samsung Galaxy S22 Ultra
        "chromeVersion": "138.0.7204.100",
        "screenW": 384, "screenH": 854, "availH": 830, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 920",
    },
    {
        "model": "SM-S911B",      "androidVersion": "14",   # Samsung Galaxy S23
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 773, "availH": 749, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "SM-S711B",      "androidVersion": "14",   # Samsung Galaxy S23 FE
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 920",
    },
    {
        "model": "SM-S926B",      "androidVersion": "14",   # Samsung Galaxy S24+
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 940",
    },
    # ── Samsung Galaxy A-series ───────────────────────────────────────────────
    {
        "model": "SM-A536B",      "androidVersion": "14",   # Samsung Galaxy A53
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 2.0,
        "hwConcurrency": 8, "deviceMemory": 6,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "ARM", "webglRenderer": "Mali-G68 MC4",
    },
    {
        "model": "SM-A546B",      "androidVersion": "14",   # Samsung Galaxy A54
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 2.0,
        "hwConcurrency": 8, "deviceMemory": 6,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "ARM", "webglRenderer": "Mali-G68",
    },
    {
        "model": "SM-A346B",      "androidVersion": "14",   # Samsung Galaxy A34
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 2.0,
        "hwConcurrency": 8, "deviceMemory": 6,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "ARM", "webglRenderer": "Mali-G68",
    },
    {
        "model": "SM-A736B",      "androidVersion": "14",   # Samsung Galaxy A73
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 3.0,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 642L",
    },
    # ── OnePlus ───────────────────────────────────────────────────────────────
    {
        "model": "CPH2423",       "androidVersion": "14",   # OnePlus 11
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "CPH2447",       "androidVersion": "14",   # OnePlus 12
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    {
        "model": "CPH2493",       "androidVersion": "14",   # OnePlus Nord 3
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G710 MC10",
    },
    # ── Xiaomi / Redmi ────────────────────────────────────────────────────────
    {
        "model": "2211133G",      "androidVersion": "14",   # Xiaomi 13
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "23049PCD8G",    "androidVersion": "14",   # Xiaomi 14
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    {
        "model": "23078PND5G",    "androidVersion": "14",   # Xiaomi 13T Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G715 MC11",
    },
    {
        "model": "22101316G",     "androidVersion": "13",   # Redmi Note 12 Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G68 MC4",
    },
    # ── Others ────────────────────────────────────────────────────────────────
    {
        "model": "RMX3706",       "androidVersion": "14",   # Realme GT 5
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    {
        "model": "A065",          "androidVersion": "14",   # Nothing Phone 2
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 730",
    },
    {
        "model": "XT2303-2",      "androidVersion": "14",   # Motorola Edge 40
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G77 MC9",
    },
    {
        "model": "V2246",         "androidVersion": "14",   # Vivo V29
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 642L",
    },
    {
        "model": "PGEM10",        "androidVersion": "14",   # Oppo Find X6
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G715 MC11",
    },
    # ── Google Pixel (additional) ─────────────────────────────────────────────
    {
        "model": "Pixel 9 Pro XL", "androidVersion": "15",  # Tensor G4
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 932, "availH": 908, "dpr": 2.625,
        "hwConcurrency": 9, "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G715 MP7",
    },
    # ── Samsung Galaxy S-series (additional) ──────────────────────────────────
    {
        "model": "SM-S921B",      "androidVersion": "14",   # Samsung Galaxy S24 (Exynos 2400)
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 10, "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 940",
    },
    {
        "model": "SM-S928B",      "androidVersion": "14",   # Samsung Galaxy S24 Ultra
        "chromeVersion": "138.0.7204.100",
        "screenW": 384, "screenH": 854, "availH": 830, "dpr": 3.0,
        "hwConcurrency": 12, "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    {
        "model": "SM-S931B",      "androidVersion": "15",   # Samsung Galaxy S25
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 830",
    },
    # ── Samsung Galaxy A-series (additional) ──────────────────────────────────
    {
        "model": "SM-A556B",      "androidVersion": "14",   # Samsung Galaxy A55 (Exynos 1480)
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 800, "availH": 776, "dpr": 2.625,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Samsung Electronics Co., Ltd.", "webglRenderer": "Xclipse 530",
    },
    # ── OnePlus (additional) ──────────────────────────────────────────────────
    {
        "model": "CPH2655",       "androidVersion": "15",   # OnePlus 13
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8,  "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 830",
    },
    # ── Xiaomi / Redmi (additional) ───────────────────────────────────────────
    {
        "model": "24030PN60G",    "androidVersion": "14",   # Xiaomi 14 Ultra
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    {
        "model": "23127PN0CG",    "androidVersion": "14",   # Xiaomi 14T Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Immortalis-G720 MC12",
    },
    {
        "model": "23013PC75G",    "androidVersion": "13",   # Redmi Note 13 Pro+
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G610 MC4",
    },
    # ── Others (additional) ───────────────────────────────────────────────────
    {
        "model": "AI2401",        "androidVersion": "14",   # ASUS ROG Phone 8
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    {
        "model": "XT2403-3",      "androidVersion": "14",   # Motorola Edge 50 Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 720",
    },
    {
        "model": "XQ-EC54",       "androidVersion": "14",   # Sony Xperia 1 VI
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 750",
    },
    # ── Samsung Galaxy S-series (additional) ──────────────────────────────────
    {
        "model": "SM-S936B",      "androidVersion": "15",   # Samsung Galaxy S25+
        "chromeVersion": "138.0.7204.100",
        "screenW": 360, "screenH": 780, "availH": 756, "dpr": 3.0,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 830",
    },
    {
        "model": "SM-S938B",      "androidVersion": "15",   # Samsung Galaxy S25 Ultra
        "chromeVersion": "138.0.7204.100",
        "screenW": 384, "screenH": 854, "availH": 830, "dpr": 3.0,
        "hwConcurrency": 8,  "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux aarch64",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 830",
    },
    # ── Google Pixel (additional) ─────────────────────────────────────────────
    {
        "model": "Pixel 8a",      "androidVersion": "14",   # Tensor G3
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 740",
    },
    # ── OnePlus (additional) ──────────────────────────────────────────────────
    {
        "model": "CPH2609",       "androidVersion": "14",   # OnePlus Nord 4
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 919, "availH": 895, "dpr": 2.625,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 735",
    },
    # ── Xiaomi (additional) ───────────────────────────────────────────────────
    {
        "model": "24129PN74G",    "androidVersion": "15",   # Xiaomi 15
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 16, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 830",
    },
    {
        "model": "24117RA73G",    "androidVersion": "14",   # Redmi Note 14 Pro+
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 720",
    },
    # ── Others (additional) ───────────────────────────────────────────────────
    {
        "model": "A142",          "androidVersion": "14",   # Nothing Phone (2a)
        "chromeVersion": "138.0.7204.100",
        "screenW": 412, "screenH": 892, "availH": 868, "dpr": 2.625,
        "hwConcurrency": 8,  "deviceMemory": 8,  "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Mali-G610 MC4",
    },
    {
        "model": "RMX3851",       "androidVersion": "14",   # Realme GT 6
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 851, "availH": 827, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "Qualcomm", "webglRenderer": "Adreno (TM) 735",
    },
    {
        "model": "CPH2629",       "androidVersion": "14",   # Oppo Reno 12 Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Immortalis-G720 MC12",
    },
    {
        "model": "V2324A",        "androidVersion": "14",   # vivo X100 Pro
        "chromeVersion": "138.0.7204.100",
        "screenW": 393, "screenH": 873, "availH": 849, "dpr": 2.75,
        "hwConcurrency": 8,  "deviceMemory": 12, "maxTouchPoints": 5,
        "platform": "Linux armv8l",
        "webglVendor": "ARM", "webglRenderer": "Immortalis-G720 MC12",
    },
]


# ── Country code → Accept-Language mapping ────────────────────────────────────
_COUNTRY_LANG: dict[str, str] = {
    # English-primary
    "US": "en-US", "CA": "en-CA", "GB": "en-GB", "AU": "en-AU",
    "NZ": "en-NZ", "IE": "en-GB", "IN": "en-IN", "PK": "en-US",
    "NG": "en-US", "GH": "en-US", "ZA": "en-ZA", "SG": "en-SG",
    "PH": "en-PH", "MY": "en-MY", "BD": "en-US", "LK": "en-US",
    "KE": "en-US", "UG": "en-US", "TZ": "en-US",
    # European
    "DE": "de-DE", "AT": "de-AT", "CH": "de-CH",
    "FR": "fr-FR", "BE": "fr-BE",
    "ES": "es-ES",
    "IT": "it-IT",
    "PT": "pt-PT",
    "NL": "nl-NL",
    "PL": "pl-PL",
    "RU": "ru-RU",
    "TR": "tr-TR",
    "SE": "sv-SE", "NO": "nb-NO", "DK": "da-DK", "FI": "fi-FI",
    "CZ": "cs-CZ", "SK": "sk-SK", "RO": "ro-RO", "HU": "hu-HU",
    "GR": "el-GR", "UA": "uk-UA", "HR": "hr-HR", "BG": "bg-BG",
    # Latin America
    "MX": "es-MX", "AR": "es-AR", "CO": "es-CO", "CL": "es-CL",
    "PE": "es-PE", "VE": "es-VE", "BR": "pt-BR",
    # Asia-Pacific
    "JP": "ja-JP", "KR": "ko-KR",
    "CN": "zh-CN", "TW": "zh-TW", "HK": "zh-HK",
    "TH": "th-TH", "VN": "vi-VN", "ID": "id-ID",
    # Middle East / Africa
    "SA": "ar-SA", "AE": "ar-AE", "EG": "ar-EG", "MA": "ar-MA",
    "IQ": "ar-IQ", "JO": "ar-JO", "KW": "ar-KW",
    "IL": "he-IL",
}

# Browser-visible location is intentionally fixed for every account. Exit-IP
# metadata is still recorded separately for diagnostics, but it must not
# overwrite Chrome's locale, language, timezone, or navigator geolocation.
_FIXED_BROWSER_GEO = {
    "timezone": "America/New_York",
    "language": "en-US",
    "countryCode": "US",
    "lat": 40.7128,
    "lon": -74.0060,
    "city": "New York",
    "region": "New York",
    "country": "United States",
}


def geo_lookup_proxy(proxy_url: str, _label: str = "", _retries: int = 3) -> dict | None:
    """Fetch exit IP geo info through the proxy. Tries three services in order per attempt:
      1. ip-api.com  (HTTP, comprehensive)
      2. ipwho.is    (HTTPS fallback, comprehensive)
      3. ipinfo.io   (HTTPS fallback, minimal)
    Returns timezone/language/geo fields (for fingerprint) + full IP info (for display).
    Retries up to _retries times (2 s sleep between) across all services.
    Geo-lock MUST succeed — timezone/language mismatch flags accounts."""
    import time as _time
    from urllib.parse import urlparse, quote
    import requests as req

    tag = f"[geo{(' ' + _label) if _label else ''}]"

    # Parse + re-encode proxy URL once — proxy usernames can contain + and other special
    # chars that Python's urllib mis-handles. We parse manually and re-encode each part.
    try:
        _parsed = urlparse(normalize_http_proxy_url(proxy_url))
        _user   = quote(_parsed.username or "", safe="")
        _pass   = quote(_parsed.password or "", safe="")
        _host   = _parsed.hostname or ""
        _port   = _parsed.port or 6060
        _scheme = "http"
        _safe_proxy = f"{_scheme}://{_user}:{_pass}@{_host}:{_port}"
        proxies = {"http": _safe_proxy, "https": _safe_proxy}
    except Exception as _parse_err:
        log(f"{tag} Failed to parse proxy URL: {_parse_err}")
        return None

    def _build_result(ip, tz, cc, lat, lon, city=None, region=None, country=None,
                      continent=None, continentCode=None, isp=None, org=None,
                      asn=None, zip_=None, district=None, reverse=None,
                      currency=None, offset=None, mobile=None, proxy_flag=None, hosting=None):
        lg = _COUNTRY_LANG.get(cc, "en-US")
        log(f"{tag} Got IP {ip} — {city}, {cc} / {isp or org or 'unknown ISP'}")
        debug_ip("Proxy Exit IP", ip)
        return {
            "timezone": _FIXED_BROWSER_GEO["timezone"],
            "language": _FIXED_BROWSER_GEO["language"],
            "countryCode": _FIXED_BROWSER_GEO["countryCode"],
            "lat": float(lat or 39.8283), "lon": float(lon or -98.5795),
            "ip": ip, "city": city, "district": district, "zip": zip_,
            "region": region, "country": country,
            "continent": continent, "continentCode": continentCode,
            "isp": isp, "org": org, "as": asn,
            "reverse": reverse, "currency": currency, "offset": offset,
            "mobile": mobile, "proxy": proxy_flag, "hosting": hosting,
        }

    for _attempt in range(1, _retries + 1):
        # ── Service 1: ip-api.com (HTTP, most comprehensive) ─────────────────
        try:
            log(f"{tag} [1/3] ip-api.com attempt {_attempt}/{_retries}")
            r = req.get(
                "http://ip-api.com/json?fields=status,query,country,countryCode,continent,"
                "continentCode,regionName,city,district,zip,isp,org,as,asname,mobile,proxy,"
                "hosting,reverse,currency,offset,timezone,lat,lon",
                proxies=proxies, timeout=15
            )
            d = r.json()
            if d.get("status") == "success":
                return _build_result(
                    ip=d.get("query"), tz=d.get("timezone"), cc=d.get("countryCode", "US"),
                    lat=d.get("lat"), lon=d.get("lon"), city=d.get("city"),
                    region=d.get("regionName"), country=d.get("country"),
                    continent=d.get("continent"), continentCode=d.get("continentCode"),
                    isp=d.get("isp"), org=d.get("org"), asn=d.get("as"),
                    zip_=d.get("zip"), district=d.get("district"), reverse=d.get("reverse"),
                    currency=d.get("currency"), offset=d.get("offset"),
                    mobile=d.get("mobile"), proxy_flag=d.get("proxy"), hosting=d.get("hosting"),
                )
            log(f"{tag} ip-api.com non-success: {d.get('message', d)}")
        except Exception as _e1:
            log(f"{tag} ip-api.com failed: {_e1}")

        # ── Service 2: ipwho.is (HTTPS, comprehensive fallback) ───────────────
        try:
            log(f"{tag} [2/3] ipwho.is attempt {_attempt}/{_retries}")
            r2 = req.get("https://ipwho.is/", proxies=proxies, timeout=15)
            d2 = r2.json()
            if d2.get("success"):
                tz2  = (d2.get("timezone") or {}).get("id") or d2.get("timezone")
                off2 = (d2.get("timezone") or {}).get("offset")
                con2 = d2.get("connection") or {}
                return _build_result(
                    ip=d2.get("ip"), tz=tz2, cc=d2.get("country_code", "US"),
                    lat=d2.get("latitude"), lon=d2.get("longitude"),
                    city=d2.get("city"), region=d2.get("region"),
                    country=d2.get("country"), zip_=d2.get("postal"),
                    isp=con2.get("isp"), org=con2.get("org"),
                    asn=f"AS{con2['asn']}" if con2.get("asn") else None,
                    offset=off2,
                )
            log(f"{tag} ipwho.is non-success: {d2.get('message', d2)}")
        except Exception as _e2:
            log(f"{tag} ipwho.is failed: {_e2}")

        # ── Service 3: ipinfo.io (HTTPS, minimal but very reliable) ──────────
        try:
            log(f"{tag} [3/3] ipinfo.io attempt {_attempt}/{_retries}")
            r3 = req.get("https://ipinfo.io/json", proxies=proxies, timeout=15)
            d3 = r3.json()
            if d3.get("ip") and not d3.get("bogon"):
                cc3  = d3.get("country", "US")
                tz3  = d3.get("timezone")
                loc3 = d3.get("loc", "39.8283,-98.5795").split(",")
                lat3 = float(loc3[0]) if len(loc3) == 2 else 39.8283
                lon3 = float(loc3[1]) if len(loc3) == 2 else -98.5795
                org3 = d3.get("org")  # e.g. "AS7922 Comcast Cable"
                return _build_result(
                    ip=d3.get("ip"), tz=tz3, cc=cc3, lat=lat3, lon=lon3,
                    city=d3.get("city"), region=d3.get("region"),
                    country=d3.get("country"), zip_=d3.get("postal"),
                    org=org3, asn=org3.split(" ")[0] if org3 else None,
                )
            log(f"{tag} ipinfo.io returned bogon/empty: {d3}")
        except Exception as _e3:
            log(f"{tag} ipinfo.io failed: {_e3}")

        if _attempt < _retries:
            log(f"{tag} All 3 services failed on attempt {_attempt}/{_retries}, retrying in 3s…")
            _time.sleep(3)

    log(f"{tag} ⚠️ GEO LOCK FAILED after {_retries} attempts (all 3 services) — timezone/language mismatch risk!")
    return None


def geo_lookup_ip(ip: str) -> dict | None:
    """Look up the already Chrome-verified exit IP without opening a proxy connection."""
    import requests as req

    try:
        r = req.get(
            "http://ip-api.com/json/"
            f"{ip}?fields=status,query,country,countryCode,continent,continentCode,"
            "regionName,city,district,zip,isp,org,as,mobile,proxy,hosting,reverse,"
            "currency,offset,timezone,lat,lon",
            timeout=12,
        )
        data = r.json()
        if data.get("status") != "success":
            raise ValueError(data.get("message", "IP geo service did not return success"))
        country_code = data.get("countryCode", "US")
        return {
            "timezone": _FIXED_BROWSER_GEO["timezone"],
            "language": _FIXED_BROWSER_GEO["language"],
            "countryCode": _FIXED_BROWSER_GEO["countryCode"],
            "lat": float(data.get("lat") or 39.8283),
            "lon": float(data.get("lon") or -98.5795),
            "ip": data.get("query") or ip,
            "city": data.get("city"),
            "district": data.get("district"),
            "zip": data.get("zip"),
            "region": data.get("regionName"),
            "country": data.get("country"),
            "continent": data.get("continent"),
            "continentCode": data.get("continentCode"),
            "isp": data.get("isp"),
            "org": data.get("org"),
            "as": data.get("as"),
            "reverse": data.get("reverse"),
            "currency": data.get("currency"),
            "offset": data.get("offset"),
            "mobile": data.get("mobile"),
            "proxy": data.get("proxy"),
            "hosting": data.get("hosting"),
        }
    except Exception as error:
        debug_event(
            "network",
            f"Direct geo lookup for verified exit IP failed: {error}",
            "warn",
            event="geo_lookup_unavailable",
            ip=ip,
        )
        return None


def apply_geo_to_fingerprint(fp: dict, geo: dict | None, profile_dir: str | None = None):
    """Store verified exit-IP metadata without changing the fixed browser locale."""
    if not geo:
        return
    for key, value in geo.items():
        if value is not None and key not in _FIXED_BROWSER_GEO:
            fp[key] = value
    fp.update(_FIXED_BROWSER_GEO)
    fp["geoLocked"] = True
    if profile_dir:
        try:
            with open(os.path.join(profile_dir, "fingerprint.json"), "w") as fpf:
                json.dump(fp, fpf, indent=2)
        except Exception as error:
            log(f"Geo fingerprint save failed: {error}")


def _proxy_country_hint(proxy_url: str) -> str:
    """Extract the intended country code from a proxy URL's username field.
    Supports formats like: username-country-us-session-xxx  →  'US'
                            username-country-in-session-xxx  →  'IN'
    Returns '' if no country hint found."""
    try:
        from urllib.parse import urlparse
        import re as _re2
        _u = urlparse(proxy_url).username or ""
        _m = _re2.search(r'country[-_]([a-z]{2})', _u.lower())
        if _m:
            return _m.group(1).upper()
    except Exception:
        pass
    return ""


def get_or_create_fingerprint(profile_dir: str, proxy: str | None = None) -> dict:
    """Load the saved fingerprint for this profile, or generate & save a new one.
    This makes every account look like a consistent, unique device — same as
    antidetect/cloner behaviour.
    If proxy is given and geo-lookup hasn't run yet, timezone + language are
    derived from the proxy's exit IP (so they match the IP location).
    Session 45: also re-locks when the proxy's country hint (e.g. -country-us-)
    doesn't match the cached countryCode — fixes stale timezones after proxy switch."""
    fp_path = os.path.join(profile_dir, "fingerprint.json")
    if os.path.exists(fp_path):
        try:
            with open(fp_path, "r") as f:
                existing = json.load(f)
            if all(k in existing for k in ("model", "screenW", "canvasSeed")):
                existing.update(_FIXED_BROWSER_GEO)
                try:
                    with open(fp_path, "w") as f:
                        json.dump(existing, f, indent=2)
                except Exception:
                    pass
                return existing
        except Exception:
            pass
    fp = random.choice(PHONE_PROFILES).copy()
    fp["canvasSeed"]  = random.randint(1, 254)        # unique canvas XOR per account
    fp["audioNoise"]  = round(random.uniform(0.00001, 0.00009), 7)  # unique audio shift
    fp.update(_FIXED_BROWSER_GEO)
    fp["geoLocked"] = True
    # ── App-cloner style: every account has its own unique device identity ────
    # Battery — real phones vary; always discharging (mobile check, plugged-in is rare)
    fp["batteryLevel"]    = round(random.uniform(0.15, 0.94), 2)
    fp["batteryCharging"] = False  # mobile users rarely plugged in while browsing
    # Do Not Track — vary per account (most users leave it off)
    fp["doNotTrack"] = random.choice([None, None, None, "1", "unspecified"])
    # Network connection — stable values per account (not randomised per page)
    fp["connectionRtt"]      = random.randint(8, 35)          # WiFi RTT (5–35ms) not cellular (50–150ms)
    fp["connectionDownlink"] = round(random.uniform(25.0, 120.0), 1)  # Home broadband (25–120 Mbps) not cellular (7–15)
    # Browser history depth — simulates an account that has been used before
    fp["historyLength"] = random.randint(3, 14)
    # Unique WebGL noise per account (shifts float precision slightly)
    fp["webglNoise"] = round(random.uniform(0.000001, 0.000009), 8)
    # Per-account stable discharging time (seconds) — avoids Math.random() on every call
    fp["dischargingTime"] = random.randint(2400, 28800)   # 40 min – 8 hours
    try:
        with open(fp_path, "w") as f:
            json.dump(fp, f, indent=2)
    except Exception:
        pass
    return fp


def _webgl_extensions(vendor: str, renderer: str) -> tuple[list[str], list[str]]:
    """Return (webgl1_exts, webgl2_exts) that match a real Android Chrome device.

    Key rule: real Android GPUs expose ASTC/ETC/ETC1 compression — NOT S3TC/DXT
    (which is desktop-only).  Headless Linux/ANGLE exposes the opposite set, so
    the extension list is one of the strongest headless-detection signals.
    """
    # ── Base set present on every modern Android Chrome GPU ──────────────────
    wgl1: list[str] = [
        "ANGLE_instanced_arrays", "EXT_blend_minmax", "EXT_color_buffer_half_float",
        "EXT_disjoint_timer_query", "EXT_float_blend", "EXT_frag_depth",
        "EXT_shader_texture_lod", "EXT_texture_filter_anisotropic",
        "EXT_texture_norm16", "KHR_parallel_shader_compile",
        "OES_depth24", "OES_depth32", "OES_element_index_uint",
        "OES_fbo_render_mipmap", "OES_standard_derivatives",
        "OES_texture_float", "OES_texture_float_linear",
        "OES_texture_half_float", "OES_texture_half_float_linear",
        "OES_vertex_array_object", "WEBGL_color_buffer_float",
        "WEBGL_compressed_texture_astc",   # Android — NOT on Linux desktop
        "WEBGL_compressed_texture_etc",    # Android ETC2 — NOT on Linux desktop
        "WEBGL_compressed_texture_etc1",   # Android ETC1 — NOT on Linux desktop
        "WEBGL_debug_renderer_info", "WEBGL_debug_shaders",
        "WEBGL_depth_texture", "WEBGL_draw_buffers",
        "WEBGL_lose_context", "WEBGL_multi_draw",
    ]
    wgl2: list[str] = [
        "EXT_color_buffer_float", "EXT_color_buffer_half_float",
        "EXT_disjoint_timer_query_webgl2", "EXT_float_blend",
        "EXT_texture_filter_anisotropic", "EXT_texture_norm16",
        "KHR_parallel_shader_compile", "OES_draw_buffers_indexed",
        "OES_texture_float_linear", "WEBGL_compressed_texture_astc",
        "WEBGL_compressed_texture_etc", "WEBGL_debug_renderer_info",
        "WEBGL_debug_shaders", "WEBGL_lose_context", "WEBGL_multi_draw",
    ]
    # ── BPTC texture compression + OVR_multiview2 for newer GPU generations ──
    # Adreno 720+, Mali G610/G710/G715/G720/Immortalis, all Xclipse
    newer = False
    if vendor == "Qualcomm":
        newer = any(x in renderer for x in ("720", "730", "735", "740", "750", "830"))
    elif "Xclipse" in renderer or vendor in ("Samsung Electronics Co., Ltd.", "AMD"):
        newer = True
    else:  # ARM Mali / Immortalis
        newer = any(x in renderer for x in ("G610", "G710", "G715", "G720", "Immortalis"))

    if newer:
        # Insert BPTC after EXT_texture_filter_anisotropic (alphabetical position)
        i1 = wgl1.index("EXT_texture_norm16")
        wgl1.insert(i1, "EXT_texture_compression_bptc")
        i2 = wgl2.index("EXT_texture_norm16")
        wgl2.insert(i2, "EXT_texture_compression_bptc")
        wgl2.append("OVR_multiview2")

    return wgl1, wgl2


def _webgl_gl_version(vendor: str, renderer: str) -> str:
    """Return a realistic GL_VERSION string matched to the GPU vendor and renderer model.

    Each GPU family has its own driver version format:
      Qualcomm Adreno  → 'OpenGL ES 3.2 V@<driver> (GIT@<hash>, ...)'
      ARM Mali         → 'OpenGL ES 3.2 v1.r<N>p0-01eac0'
      Samsung Xclipse  → 'OpenGL ES 3.2'   (bare — real devices report this)
    """
    if vendor == "Qualcomm":
        # V@ driver numbers match the real Qualcomm OpenGL driver released with each SoC gen.
        if "830" in renderer:          # Snapdragon 8 Elite (SD 8s Gen 4)
            return "OpenGL ES 3.2 V@0720.0 (GIT@7f9f5d9, I8e3c47a6d5, 1be3571ebb, 1425f5b6da, 1)"
        if "750" in renderer:          # Snapdragon 8 Gen 3
            return "OpenGL ES 3.2 V@0615.0 (GIT@ae0c09c, I4b09e844d7, 1be3571ebb, 1425f5b6da, 1)"
        if "740" in renderer:          # Snapdragon 8 Gen 2
            return "OpenGL ES 3.2 V@0502.0 (GIT@c4a0898, I37649b2cee, 1be3571ebb, 1425f5b6da, 1)"
        if "730" in renderer or "735" in renderer:  # SD 8 Gen 1 / 7s Gen 2
            return "OpenGL ES 3.2 V@0490.0 (GIT@de90a5a, Ia5f5d518dc, 1be3571ebb, 1425f5b6da, 1)"
        if "720" in renderer:          # Snapdragon 7 Gen 3
            return "OpenGL ES 3.2 V@0502.0 (GIT@c4a0898, I37649b2cee, 1be3571ebb, 1425f5b6da, 1)"
        if "642" in renderer:          # Snapdragon 778G
            return "OpenGL ES 3.2 V@0490.0 (GIT@de90a5a, Ia5f5d518dc, 1be3571ebb, 1425f5b6da, 1)"
        return "OpenGL ES 3.2 V@0490.0 (GIT@de90a5a, Ia5f5d518dc, 1be3571ebb, 1425f5b6da, 1)"
    if "Xclipse" in renderer or vendor in ("Samsung Electronics Co., Ltd.", "AMD"):
        # Samsung Xclipse (RDNA-based) — real Galaxy S22/S23/S24/A55 devices return a bare string
        return "OpenGL ES 3.2"
    # ARM Mali / Immortalis — driver revision varies by architecture generation
    if "G78" in renderer or "G68" in renderer:
        return "OpenGL ES 3.2 v1.r40p0-01eac0"
    if "G710" in renderer or "G610" in renderer:
        return "OpenGL ES 3.2 v1.r44p0-01eac0"
    if "G77" in renderer:
        return "OpenGL ES 3.2 v1.r37p0-01eac0"
    if "G715" in renderer or "G720" in renderer or "Immortalis" in renderer:
        return "OpenGL ES 3.2 v1.r47p0-01eac0"
    return "OpenGL ES 3.2 v1.r44p0-01eac0"


def make_stealth_js(fp: dict) -> str:
    """Build the CDP stealth script with values from this account's fingerprint.
    Covers every modern fingerprinting surface: canvas, audio, WebGL, navigator,
    screen, connection, battery, timezone, UA-CH — all unique per account (app-cloner style)."""
    cs   = fp["canvasSeed"]
    an   = fp["audioNoise"]
    wv   = fp["webglVendor"].replace("'", "\\'")
    wr   = fp["webglRenderer"].replace("'", "\\'")
    gl_ver = _webgl_gl_version(fp["webglVendor"], fp["webglRenderer"]).replace("'", "\\'")
    import json as _json
    _wgl1, _wgl2 = _webgl_extensions(fp["webglVendor"], fp["webglRenderer"])
    wgl1_js = _json.dumps(_wgl1)
    wgl2_js = _json.dumps(_wgl2)
    cv   = fp["chromeVersion"]
    av   = fp["androidVersion"]
    mdl  = fp["model"].replace("'", "\\'")
    tz   = fp.get("timezone", "America/New_York").replace("'", "\\'")
    lg   = fp.get("language", "en-US").replace("'", "\\'")
    bat  = fp.get("batteryLevel", 0.72)
    bchg = "true" if fp.get("batteryCharging", False) else "false"
    dnt  = fp.get("doNotTrack")
    dnt_val = f"'{dnt}'" if dnt else "null"
    rtt  = fp.get("connectionRtt", 65)
    dl   = fp.get("connectionDownlink", 10.5)
    hist = fp.get("historyLength", 5)
    wn   = fp.get("webglNoise", 0.000002)
    dt   = fp.get("dischargingTime", 14400)
    # Stable media device IDs derived from canvas seed (no extra fingerprint fields)
    import hashlib as _hl
    _h = lambda s: _hl.sha256(s.encode()).hexdigest()
    _cs = str(fp["canvasSeed"])
    cam_rear_id  = _h(_cs + "cr")[:32]
    cam_front_id = _h(_cs + "cf")[:32]
    mic_id       = _h(_cs + "mc")[:32]
    cam_group    = _h(_cs + "cg")[:32]
    mic_group    = _h(_cs + "mg")[:32]
    # appVersion = UA minus "Mozilla/" prefix
    av_str = (
        f"5.0 (Linux; Android {fp['androidVersion']}; {fp['model']}) "
        f"AppleWebKit/537.36 (KHTML, like Gecko) "
        f"Chrome/{cv} Mobile Safari/537.36"
    )
    sw   = fp["screenW"]
    sh   = fp["screenH"]
    ah   = fp["availH"]
    lat  = fp.get("lat", 39.8283)
    lon  = fp.get("lon", -98.5795)
    # Compute real timezone offset in minutes (positive = west of UTC, e.g. EST=300)
    try:
        from zoneinfo import ZoneInfo as _ZI
        from datetime import datetime as _dt2
        _tz_offset = int(-_dt2.now(_ZI(fp.get("timezone", "America/New_York"))).utcoffset().total_seconds() / 60)
    except Exception:
        _tz_offset = 300   # CDT fallback
    return f"""
(function(){{var _nts=Function.prototype.toString,_ntm=new WeakMap();Function.prototype.toString=function(){{return _ntm.has(this)?_ntm.get(this):_nts.call(this);}};_ntm.set(Function.prototype.toString,'function toString() {{ [native code] }}');Object.defineProperty(window,'__nr',{{value:function(fn,n,g){{if(fn&&typeof fn==='function')_ntm.set(fn,'function '+(g?'get ':'')+n+'() {{ [native code] }}');}},configurable:true,enumerable:false,writable:false}});}})();
Object.defineProperty(navigator,'webdriver',{{get:()=>undefined}});
Object.defineProperty(navigator,'plugins',{{get:()=>{{var p=[];p.length=0;return p;}}}});
Object.defineProperty(navigator,'languages',{{get:()=>['{lg}','en']}});
try{{Object.defineProperty(navigator,'language',{{get:()=>'{lg}'}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'userLanguage',{{get:()=>'{lg}'}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'browserLanguage',{{get:()=>'{lg}'}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'systemLanguage',{{get:()=>'{lg}'}});}}catch(e){{}} 
Object.defineProperty(navigator,'hardwareConcurrency',{{get:()=>{fp['hwConcurrency']}}});
Object.defineProperty(navigator,'deviceMemory',{{get:()=>{fp['deviceMemory']}}});
Object.defineProperty(navigator,'cookieEnabled',{{get:()=>true}});
Object.defineProperty(navigator,'doNotTrack',{{get:()=>{dnt_val}}});
try{{Object.defineProperty(navigator,'globalPrivacyControl',{{get:()=>undefined}});}}catch(e){{}}
Object.defineProperty(screen,'width',      {{get:()=>{fp['screenW']}}});
Object.defineProperty(screen,'height',     {{get:()=>{fp['screenH']}}});
Object.defineProperty(screen,'availWidth', {{get:()=>{fp['screenW']}}});
Object.defineProperty(screen,'availHeight',{{get:()=>{fp['availH']}}});
Object.defineProperty(screen,'colorDepth', {{get:()=>24}});
Object.defineProperty(screen,'pixelDepth', {{get:()=>24}});
try{{Object.defineProperty(screen,'isExtended',{{get:()=>false}});}}catch(e){{}}
Object.defineProperty(window,'devicePixelRatio',{{get:()=>{fp['dpr']}}});
Object.defineProperty(window,'innerWidth',  {{get:()=>{fp['screenW']}}});
Object.defineProperty(window,'innerHeight', {{get:()=>{fp['availH']}}});
Object.defineProperty(navigator,'maxTouchPoints',{{get:()=>{fp['maxTouchPoints']}}});
Object.defineProperty(navigator,'platform',{{get:()=>'{fp['platform']}'}});
Object.defineProperty(navigator,'vendor',  {{get:()=>'Google Inc.'}});
Object.defineProperty(navigator,'appVersion',{{get:()=>'{av_str}'}});
try{{Object.defineProperty(window.history,'length',{{get:()=>{hist},configurable:true}});}}catch(e){{}}
(function(){{
  var d={{brands:[{{brand:'Not(A;Brand',version:'8'}},{{brand:'Chromium',version:'138'}},{{brand:'Google Chrome',version:'138'}}],mobile:true,platform:'Android',
    getHighEntropyValues:function(h){{return Promise.resolve({{brands:this.brands,mobile:this.mobile,platform:this.platform,platformVersion:'{av}',architecture:'',bitness:'',model:'{mdl}',uaFullVersion:'{cv}',fullVersionList:[{{brand:'Not(A;Brand',version:'8.0.0.0'}},{{brand:'Chromium',version:'{cv}'}},{{brand:'Google Chrome',version:'{cv}'}}]}});}},
    toJSON:function(){{return{{brands:this.brands,mobile:this.mobile,platform:this.platform}};}}}};
  try{{Object.defineProperty(navigator,'userAgentData',{{get:()=>d}});}}catch(e){{}}
}})();
(function(){{
  if(!window.chrome)window.chrome={{}};
  if(!window.chrome.runtime){{
    window.chrome.runtime={{
      connect:function(){{throw new Error('Could not establish connection. Receiving end does not exist.');}},
      sendMessage:function(){{throw new Error('Could not establish connection. Receiving end does not exist.');}},
      onMessage:{{addListener:function(){{}},removeListener:function(){{}},hasListener:function(){{return false;}}}},
      onConnect:{{addListener:function(){{}},removeListener:function(){{}},hasListener:function(){{return false;}}}},
      id:undefined
    }};
  }}
  try{{delete window.chrome.app;}}catch(e){{}}
  if(!window.chrome.loadTimes){{var _lt=Date.now()/1000;window.chrome.loadTimes=function(){{var _t=Date.now()/1000;return{{requestTime:_t-0.5,startLoadTime:_t-0.5,commitLoadTime:_t-0.3,finishDocumentLoadTime:_t-0.1,finishLoadTime:_t,firstPaintTime:_lt-0.25,firstPaintAfterLoadTime:_lt-0.18,navigationType:'Other',wasFetchedViaSpdy:false,wasNpnNegotiated:false,npnNegotiatedProtocol:'',wasAlternateProtocolAvailable:false,connectionInfo:''}}}};if(window.__nr)window.__nr(window.chrome.loadTimes,'loadTimes');}}
  if(!window.chrome.csi)window.chrome.csi=function(){{return{{startE:Date.now()-1000,onloadT:Date.now()-500,pageT:500,tran:15}}}};
}})();
if(window.Notification){{Object.defineProperty(Notification,'permission',{{get:()=>'default'}});}}
try{{
  if(navigator.permissions&&navigator.permissions.query){{
    var _origPQ=navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query=function(p){{
      if(p&&p.name==='notifications')return Promise.resolve({{state:Notification.permission,onchange:null}});
      return _origPQ(p);
    }};
    if(window.__nr)window.__nr(navigator.permissions.query,'query');
  }}
}}catch(e){{}}
try{{
  navigator.getBattery&&navigator.getBattery().then(function(b){{
    try{{Object.defineProperty(b,'charging',{{get:()=>{bchg}}});}}catch(e){{}}
    try{{Object.defineProperty(b,'level',{{get:()=>{bat}}});}}catch(e){{}}
    try{{Object.defineProperty(b,'chargingTime',{{get:()=>{bchg}?0:Infinity}});}}catch(e){{}}
    try{{Object.defineProperty(b,'dischargingTime',{{get:()=>{dt}}});}}catch(e){{}}
  }});
}}catch(e){{}}
window.ontouchstart=function(){{}};
try{{
  var _sOrient={{type:'portrait-primary',angle:0,onchange:null,
    lock:function(o){{return Promise.resolve();}},
    unlock:function(){{}},
    addEventListener:function(){{}},removeEventListener:function(){{}},dispatchEvent:function(){{return true;}}
  }};
  Object.defineProperty(screen,'orientation',{{get:function(){{return _sOrient;}},configurable:true}});
}}catch(e){{}}
try{{
  var conn={{'effectiveType':'4g','rtt':{rtt},'downlink':{dl},'downlinkMax':{dl},'saveData':false,'type':'wifi','onchange':null,
    addEventListener:function(){{}},removeEventListener:function(){{}},dispatchEvent:function(){{return true;}}
  }};
  Object.defineProperty(navigator,'connection',{{get:()=>conn,configurable:true}});
  Object.defineProperty(navigator,'mozConnection',{{get:()=>undefined}});
  Object.defineProperty(navigator,'webkitConnection',{{get:()=>undefined}});
}}catch(e){{}}
try{{Object.defineProperty(navigator,'keyboard',{{get:()=>undefined}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'pdfViewerEnabled',{{get:()=>true}});}}catch(e){{}}
(function(){{
  var _ws={wn};
  function _phash(p){{var h=p^0xDEAD;h=((h>>16)^h)*0x45d9f3b|0;h=((h>>16)^h)*0x45d9f3b|0;return(h^(h>>16))&0xFFFF;}}
  var _wv='{wv}';var _wr='{wr}';
  var _e1={wgl1_js};
  var _e2={wgl2_js};
  function patch(ctx,extList){{
    var gp=ctx.prototype.getParameter;
    ctx.prototype.getParameter=function(p){{
      if(p===37445)return _wv;          // UNMASKED_VENDOR_WEBGL
      if(p===37446)return _wr;          // UNMASKED_RENDERER_WEBGL
      if(p===7936) return _wv;          // GL_VENDOR
      if(p===7937) return _wr;          // GL_RENDERER
      if(p===7938) return '{gl_ver}';   // GL_VERSION — vendor-matched
      if(p===35724)return 'OpenGL ES GLSL ES 3.20'; // SHADING_LANGUAGE_VERSION
      if(p===3379) return 16384;        // MAX_TEXTURE_SIZE (SwiftShader returns 8192 — wrong)
      if(p===34024)return 16384;        // MAX_RENDERBUFFER_SIZE
      if(p===34076)return 16384;        // MAX_CUBE_MAP_TEXTURE_SIZE
      var v=gp.call(this,p);
      if(typeof v==='number'){{var n=(_phash(p)/65535)*_ws*4-_ws*2;return v+n*Math.sign(v||1);}}
      return v;
    }};
    ctx.prototype.getSupportedExtensions=function(){{return extList.slice();}};
    var _origGE=ctx.prototype.getExtension;
    ctx.prototype.getExtension=function(name){{
      if(extList.indexOf(name)===-1)return null;
      return _origGE.call(this,name);
    }};
    if(window.__nr){{window.__nr(ctx.prototype.getParameter,'getParameter');window.__nr(ctx.prototype.getSupportedExtensions,'getSupportedExtensions');window.__nr(ctx.prototype.getExtension,'getExtension');}}
  }}
  patch(WebGLRenderingContext,_e1);
  if(window.WebGL2RenderingContext)patch(WebGL2RenderingContext,_e2);
}})();
(function(){{
  var seed={cs};
  function _xc(d){{if(!d||d.data.length<4)return;d.data[0]=d.data[0]^seed;d.data[3]=d.data[3]^((seed*7)&0xFF);if(d.data.length>8){{d.data[4]=d.data[4]^((seed*3)&0xFF);}}}}
  var o=HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL=function(){{var c=this.getContext('2d');if(c){{var d=c.getImageData(0,0,this.width||1,this.height||1);_xc(d);c.putImageData(d,0,0);}}return o.apply(this,arguments);}};
  var ob=HTMLCanvasElement.prototype.toBlob;
  if(ob)HTMLCanvasElement.prototype.toBlob=function(cb,t,q){{var c=this.getContext('2d');if(c){{var d=c.getImageData(0,0,this.width||1,this.height||1);_xc(d);c.putImageData(d,0,0);}}return ob.call(this,cb,t,q);}};
  var og=CanvasRenderingContext2D.prototype.getImageData;
  CanvasRenderingContext2D.prototype.getImageData=function(){{var d=og.apply(this,arguments);_xc(d);return d;}};
  if(window.__nr){{window.__nr(HTMLCanvasElement.prototype.toDataURL,'toDataURL');if(HTMLCanvasElement.prototype.toBlob)window.__nr(HTMLCanvasElement.prototype.toBlob,'toBlob');window.__nr(CanvasRenderingContext2D.prototype.getImageData,'getImageData');}}
}})();
(function(){{
  var noise={an};
  var orig=AudioBuffer&&AudioBuffer.prototype.getChannelData;
  if(orig)AudioBuffer.prototype.getChannelData=function(){{
    var d=orig.apply(this,arguments);
    if(d&&d.length>0){{
      try{{d[0]=d[0]+noise;}}catch(e){{}}
      try{{if(d.length>1)d[1]=d[1]-noise*0.7;}}catch(e){{}}
      try{{if(d.length>3)d[3]=d[3]+noise*0.4;}}catch(e){{}}
    }}
    return d;
  }};
  if(window.__nr&&AudioBuffer&&AudioBuffer.prototype.getChannelData)window.__nr(AudioBuffer.prototype.getChannelData,'getChannelData');
}})();
try{{var _tz='{tz}';var _dto=Intl.DateTimeFormat;function _dtow(l,o){{o=o||{{}};if(!o.timeZone)o.timeZone=_tz;return new _dto(l,o);}}try{{Object.keys(_dto).forEach(function(k){{_dtow[k]=_dto[k];}});}}catch(e2){{}}try{{_dtow.prototype=_dto.prototype;}}catch(e3){{}}Intl.DateTimeFormat=_dtow;}}catch(e){{}}
(function(){{
  try{{
    var _origRTC=window.RTCPeerConnection;
    if(_origRTC){{
      window.RTCPeerConnection=function(cfg){{
        if(cfg&&cfg.iceServers)cfg.iceServers=[];
        return new _origRTC(cfg);
      }};
      window.RTCPeerConnection.prototype=_origRTC.prototype;
    }}
    window.webkitRTCPeerConnection=undefined;
    window.mozRTCPeerConnection=undefined;
  }}catch(e){{}}
}})();
Object.defineProperty(window,'outerWidth',{{get:()=>{fp['screenW']}}});
Object.defineProperty(window,'outerHeight',{{get:()=>{fp['screenH']}}});
try{{navigator.vibrate=function(){{return true;}};}}catch(e){{}}

try{{Object.defineProperty(window,'outerWidth',{{get:()=>{sw}}});}}catch(e){{}}
try{{Object.defineProperty(window,'outerHeight',{{get:()=>{sh}}});}}catch(e){{}}
try{{
  var _vvp=window.visualViewport;
  if(_vvp){{
    try{{Object.defineProperty(_vvp,'width',{{get:()=>{sw}}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'height',{{get:()=>{ah}}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'offsetLeft',{{get:()=>0}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'offsetTop',{{get:()=>0}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'pageLeft',{{get:()=>0}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'pageTop',{{get:()=>0}});}}catch(e){{}}
    try{{Object.defineProperty(_vvp,'scale',{{get:()=>1}});}}catch(e){{}}
  }}
}}catch(e){{}}
try{{Object.defineProperty(navigator,'appVersion',{{get:()=>'5.0 (Linux; Android {av}; {mdl}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{cv} Mobile Safari/537.36'}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'onLine',{{get:()=>true}});}}catch(e){{}}
try{{
  if(navigator.permissions&&navigator.permissions.query){{
    var _origPQ2=navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query=function(p){{
      if(p&&(p.name==='camera'||p.name==='microphone'||p.name==='geolocation'))
        return Promise.resolve({{state:'prompt',onchange:null}});
      if(p&&(p.name==='accelerometer'||p.name==='gyroscope'||p.name==='magnetometer'||p.name==='ambient-light-sensor'))
        return Promise.resolve({{state:'granted',onchange:null}});
      return _origPQ2(p);
    }};
  }}
}}catch(e){{}}
try{{
  if(navigator.mediaDevices){{
    navigator.mediaDevices.enumerateDevices=function(){{
      return Promise.resolve([
        {{kind:'videoinput',deviceId:'{cam_rear_id}',groupId:'{cam_group}',label:''}},
        {{kind:'videoinput',deviceId:'{cam_front_id}',groupId:'{cam_group}',label:''}},
        {{kind:'audioinput',deviceId:'{mic_id}',groupId:'{mic_group}',label:''}},
        {{kind:'audiooutput',deviceId:'default',groupId:'{mic_group}',label:''}},
      ]);
    }};
  }}
}}catch(e){{}}
try{{Object.defineProperty(screen,'availLeft',{{get:()=>0}});}}catch(e){{}}
try{{Object.defineProperty(screen,'availTop',{{get:()=>0}});}}catch(e){{}}
try{{Object.defineProperty(navigator,'javaEnabled',{{value:function(){{return false;}},writable:false,configurable:true}});}}catch(e){{}}
try{{
  var _origMimeTypes=navigator.mimeTypes;
  Object.defineProperty(navigator,'mimeTypes',{{get:()=>{{var m=Object.create(MimeTypeArray.prototype);Object.defineProperty(m,'length',{{value:0}});m.item=function(){{return null;}};m.namedItem=function(){{return null;}};return m;}}}});
}}catch(e){{}}
try{{document.hasFocus=function(){{return true;}};}}catch(e){{}}
try{{
  Object.defineProperty(navigator,'share',{{value:function(data){{return Promise.resolve();}},writable:false,configurable:true}});
}}catch(e){{}}
try{{
  if(!navigator.getInstalledRelatedApps){{
    Object.defineProperty(navigator,'getInstalledRelatedApps',{{value:function(){{return Promise.resolve([]);}},writable:false,configurable:true}});
  }}
}}catch(e){{}}
try{{
  if(!navigator.wakeLock){{
    Object.defineProperty(navigator,'wakeLock',{{get:function(){{return{{request:function(t){{return Promise.resolve({{type:t,released:false,release:function(){{return Promise.resolve();}},addEventListener:function(){{}},removeEventListener:function(){{}}}});}}}}}},configurable:true}});
  }}
}}catch(e){{}}
try{{
  if(!navigator.virtualKeyboard){{
    Object.defineProperty(navigator,'virtualKeyboard',{{get:function(){{return{{show:function(){{}},hide:function(){{}},overlaysContent:false,boundingRect:{{x:0,y:0,width:0,height:0,top:0,right:0,bottom:0,left:0}},addEventListener:function(){{}},removeEventListener:function(){{}}}}}},configurable:true}});
  }}
}}catch(e){{}}
try{{
  var _dMem={fp['deviceMemory']};
  var _heapLim=Math.round(_dMem*268435456);
  var _heapTot=Math.round((45+Math.random()*35)*1048576);
  var _heapUsd=Math.round((25+Math.random()*25)*1048576);
  if(window.performance&&!Object.getOwnPropertyDescriptor(performance,'memory')){{
    Object.defineProperty(performance,'memory',{{get:function(){{return{{jsHeapSizeLimit:_heapLim,totalJSHeapSize:_heapTot,usedJSHeapSize:_heapUsd}}}},configurable:true}});
  }}
}}catch(e){{}}
try{{
  if(typeof DeviceMotionEvent!=='undefined'&&!DeviceMotionEvent.requestPermission){{
    DeviceMotionEvent.requestPermission=function(){{return Promise.resolve('granted');}};
  }}
  if(typeof DeviceOrientationEvent!=='undefined'&&!DeviceOrientationEvent.requestPermission){{
    DeviceOrientationEvent.requestPermission=function(){{return Promise.resolve('granted');}};
  }}
}}catch(e){{}}
(function(){{
  try{{
    var _omm=window.matchMedia&&window.matchMedia.bind(window);
    if(!_omm)return;
    function _mmr(q,m){{return{{matches:m,media:q,onchange:null,addListener:function(){{}},removeListener:function(){{}},addEventListener:function(){{}},removeEventListener:function(){{}},dispatchEvent:function(){{return true;}}}};}}
    window.matchMedia=function(q){{
      var s=(q||'').replace(/\s+/g,'').toLowerCase();
      if(s==='(pointer:coarse)')return _mmr(q,true);
      if(s==='(pointer:fine)')return _mmr(q,false);
      if(s==='(hover:none)')return _mmr(q,true);
      if(s==='(hover:hover)')return _mmr(q,false);
      if(s==='(any-pointer:coarse)')return _mmr(q,true);
      if(s==='(any-pointer:fine)')return _mmr(q,false);
      if(s==='(any-hover:hover)')return _mmr(q,false);
      if(s==='(any-hover:none)')return _mmr(q,true);
      if(s==='(prefers-color-scheme:dark)')return _mmr(q,true);
      if(s==='(prefers-color-scheme:light)')return _mmr(q,false);
      if(s==='(orientation:portrait)')return _mmr(q,true);
      if(s==='(orientation:landscape)')return _mmr(q,false);
      if(s==='(display-mode:browser)')return _mmr(q,true);
      if(s==='(display-mode:standalone)')return _mmr(q,false);
      if(s==='(prefers-reduced-motion:reduce)')return _mmr(q,false);
      if(s==='(prefers-reduced-motion:no-preference)')return _mmr(q,true);
      if(s==='(color-gamut:srgb)')return _mmr(q,true);
      if(s==='(color-gamut:p3)')return _mmr(q,false);
      if(s==='(color-gamut:rec2020)')return _mmr(q,false);
      if(s==='(prefers-contrast:no-preference)')return _mmr(q,true);
      if(s==='(prefers-contrast:more)')return _mmr(q,false);
      if(s==='(prefers-contrast:less)')return _mmr(q,false);
      if(s==='(prefers-contrast:forced)')return _mmr(q,false);
      if(s==='(forced-colors:none)')return _mmr(q,true);
      if(s==='(forced-colors:active)')return _mmr(q,false);
      if(s==='(inverted-colors:none)')return _mmr(q,true);
      if(s==='(inverted-colors:inverted)')return _mmr(q,false);
      if(s==='(update:fast)')return _mmr(q,true);
      if(s==='(update:slow)')return _mmr(q,false);
      if(s==='(update:none)')return _mmr(q,false);
      if(s==='(dynamic-range:standard)')return _mmr(q,true);
      if(s==='(dynamic-range:high)')return _mmr(q,false);
      if(s==='(overflow-block:scroll)')return _mmr(q,true);
      if(s==='(overflow-block:optional-paged)')return _mmr(q,false);
      if(s==='(overflow-inline:scroll)')return _mmr(q,true);
      return _omm(q);
    }};
    if(window.__nr)window.__nr(window.matchMedia,'matchMedia');
  }}catch(e){{}}
}})();
try{{
  Date.prototype.getTimezoneOffset=function(){{return {_tz_offset};}};
}}catch(e){{}}
try{{delete window.chrome.webstore;}}catch(e){{}}
try{{delete window.chrome.cast;}}catch(e){{}}
try{{
  // Proxy extension may set a real extension ID on chrome.runtime.id —
  // a strong bot-detection signal (real Android Chrome has no extensions).
  // Force it to undefined even if the extension already set it.
  if(window.chrome&&window.chrome.runtime)
    Object.defineProperty(window.chrome.runtime,'id',{{get:function(){{return undefined;}},configurable:true}});
}}catch(e){{}}
try{{
  if(window.speechSynthesis){{
    var _origGV=window.speechSynthesis.getVoices.bind(window.speechSynthesis);
    window.speechSynthesis.getVoices=function(){{
      var existing=_origGV();
      if(existing&&existing.length>0)return existing;
      function _v(n,l,d){{return{{name:n,lang:l,default:d,localService:false,voiceURI:n,
        toString:function(){{return'[object SpeechSynthesisVoice]';}}}};}}
      return[
        _v('Google US English','en-US',true),
        _v('Google UK English Female','en-GB',false),
        _v('Google UK English Male','en-GB',false),
        _v('Google Deutsch','de-DE',false),
        _v('Google español','es-ES',false),
      ];
    }};
    if(window.__nr)window.__nr(window.speechSynthesis.getVoices,'getVoices');
  }}
}}catch(e){{}}
try{{
  function _makeSensor(name){{
    if(!window[name]){{
      window[name]=function(opts){{
        this.start=function(){{}};this.stop=function(){{}};
        this.addEventListener=function(){{}};this.removeEventListener=function(){{}};
        this.x=0;this.y=0;this.z=0;this.quaternion=null;
        this.timestamp=performance.now();this.activated=false;this.hasReading=false;
      }};
      window[name].prototype=Object.create(EventTarget.prototype);
    }}
  }}
  _makeSensor('Accelerometer');_makeSensor('Gyroscope');
  _makeSensor('LinearAccelerationSensor');_makeSensor('GravitySensor');
  _makeSensor('AbsoluteOrientationSensor');_makeSensor('RelativeOrientationSensor');
  _makeSensor('Magnetometer');_makeSensor('AmbientLightSensor');
}}catch(e){{}}
try{{
  if(!navigator.bluetooth){{
    Object.defineProperty(navigator,'bluetooth',{{
      get:function(){{return{{
        requestDevice:function(){{return Promise.reject(new DOMException('No device selected','NotFoundError'));}},
        getAvailability:function(){{return Promise.resolve(true);}},
        addEventListener:function(){{}},removeEventListener:function(){{}}
      }}}},configurable:true
    }});
  }}
}}catch(e){{}}
try{{
  if(!navigator.contacts){{
    Object.defineProperty(navigator,'contacts',{{
      get:function(){{return{{
        select:function(){{return Promise.reject(new DOMException('Not allowed','SecurityError'));}},
        getProperties:function(){{return Promise.resolve(['name','email','tel']);}},
      }}}},configurable:true
    }});
  }}
}}catch(e){{}}
try{{
  if(!navigator.mediaSession){{
    Object.defineProperty(navigator,'mediaSession',{{
      get:function(){{return{{
        metadata:null,playbackState:'none',
        setActionHandler:function(){{}},setPositionState:function(){{}},
        setMicrophoneActive:function(){{}},setCameraActive:function(){{}}
      }}}},configurable:true
    }});
  }}
}}catch(e){{}}
try{{
  if(navigator.storage&&navigator.storage.estimate){{
    var _origEst=navigator.storage.estimate.bind(navigator.storage);
    var _storageUsage=Math.round((80+Math.random()*120)*1048576);
    navigator.storage.estimate=function(){{
      var _dMem={fp['deviceMemory']};
      return Promise.resolve({{
        quota:Math.round(_dMem*1073741824*0.6),
        usage:_storageUsage,
        usageDetails:{{caches:Math.round(20*1048576),indexedDB:Math.round(5*1048576),serviceWorkerRegistrations:Math.round(1*1048576)}}
      }});
    }};
  }}
}}catch(e){{}}
try{{
  if(window.speechSynthesis){{
    var _fv=[
      {{default:true,lang:'{lg}',name:'Google US English',localService:false,voiceURI:'Google US English'}},
      {{default:false,lang:'en-GB',name:'Google UK English Female',localService:false,voiceURI:'Google UK English Female'}},
      {{default:false,lang:'en-GB',name:'Google UK English Male',localService:false,voiceURI:'Google UK English Male'}},
    ];
    Object.defineProperty(window.speechSynthesis,'onvoiceschanged',{{get:()=>null,set:function(fn){{if(fn)setTimeout(fn,0);}}}});
    var _ogv=window.speechSynthesis.getVoices.bind(window.speechSynthesis);
    window.speechSynthesis.getVoices=function(){{var r=_ogv();return(r&&r.length)?r:_fv;}};
    if(window.__nr)window.__nr(window.speechSynthesis.getVoices,'getVoices');
  }}
}}catch(e){{}}
try{{
  if(navigator.mediaCapabilities&&navigator.mediaCapabilities.decodingInfo){{
    var _origDI=navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
    navigator.mediaCapabilities.decodingInfo=function(cfg){{
      return _origDI(cfg).then(function(r){{
        return{{supported:true,smooth:true,powerEfficient:true}};
      }}).catch(function(){{
        return{{supported:true,smooth:true,powerEfficient:true}};
      }});
    }};
  }}
}}catch(e){{}}
try{{
  if(!window.SpeechRecognition&&window.webkitSpeechRecognition){{
    window.SpeechRecognition=window.webkitSpeechRecognition;
  }}
  if(!window.SpeechRecognition){{
    window.SpeechRecognition=function(){{
      this.start=function(){{}};this.stop=function(){{}};this.abort=function(){{}};
      this.continuous=false;this.interimResults=false;this.lang='{lg}';
      this.addEventListener=function(){{}};this.removeEventListener=function(){{}};
    }};
  }}
}}catch(e){{}}
try{{
  if(!navigator.scheduling){{
    Object.defineProperty(navigator,'scheduling',{{
      get:function(){{return{{isInputPending:function(){{return false;}}}}}},configurable:true
    }});
  }}
}}catch(e){{}}
try{{
  if(!navigator.devicePosture){{
    Object.defineProperty(navigator,'devicePosture',{{
      get:function(){{return{{type:'continuous',
        addEventListener:function(){{}},removeEventListener:function(){{}},dispatchEvent:function(){{return true;}}}}}},
      configurable:true
    }});
  }}
}}catch(e){{}}
try{{
  var _pnBase=performance.now.bind(performance);
  var _pnJ=(Math.random()-0.5)*0.4;
  performance.now=function(){{return _pnBase()+_pnJ;}};
  if(window.__nr)window.__nr(performance.now,'now');
}}catch(e){{}}
try{{
  var _geoLat={lat};var _geoLon={lon};
  var _geoAcc=Math.round(10+Math.random()*25);
  var _geoAlt=Math.round(20+Math.random()*80);
  if(navigator.geolocation){{
    var _origGeo=navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    var _origGeoW=navigator.geolocation.watchPosition.bind(navigator.geolocation);
    function _mkPos(){{
      var coords={{latitude:_geoLat,longitude:_geoLon,accuracy:_geoAcc,altitude:_geoAlt,
        altitudeAccuracy:Math.round(3+Math.random()*7),heading:null,speed:null,
        toJSON:function(){{return{{latitude:_geoLat,longitude:_geoLon,accuracy:_geoAcc}};}}}};
      return{{coords:coords,timestamp:Date.now(),toJSON:function(){{return{{coords:coords,timestamp:this.timestamp}};}}}};
    }}
    navigator.geolocation.getCurrentPosition=function(ok,err,opts){{
      try{{ok(_mkPos());}}catch(e){{if(err)err(e);}}
    }};
    navigator.geolocation.watchPosition=function(ok,err,opts){{
      try{{ok(_mkPos());}}catch(e){{if(err)err(e);}}
      return Math.floor(Math.random()*1000)+1;
    }};
  }}
}}catch(e){{}}
try{{
  var _dmAlpha=Math.random()*0.3-0.15;
  var _dmBeta= Math.random()*0.4-0.2;
  var _dmGamma=Math.random()*0.2-0.1;
  var _origAEL=window.addEventListener.bind(window);
  window.addEventListener=function(type,fn,opts){{
    _origAEL(type,fn,opts);
    if(type==='deviceorientation'&&fn){{
      setTimeout(function(){{
        try{{fn(new DeviceOrientationEvent('deviceorientation',
          {{alpha:_dmAlpha,beta:_dmBeta,gamma:_dmGamma,absolute:false}}));}}catch(e){{}}
      }},50);
    }}
    if(type==='devicemotion'&&fn){{
      setTimeout(function(){{
        try{{
          var _evt=new DeviceMotionEvent('devicemotion',{{
            accelerationIncludingGravity:{{x:_dmGamma*9.8,y:_dmBeta*9.8,z:9.8+_dmAlpha}},
            acceleration:{{x:_dmGamma*0.1,y:_dmBeta*0.1,z:_dmAlpha*0.05}},
            rotationRate:{{alpha:_dmAlpha*10,beta:_dmBeta*8,gamma:_dmGamma*5}},
            interval:16
          }});
          fn(_evt);
        }}catch(e){{}}
      }},60);
    }}
  }};
}}catch(e){{}}
try{{
  var _androidFonts=['Roboto','Noto Sans','Noto Serif','Droid Sans','Droid Serif',
    'Droid Sans Mono','Cutive Mono','Coming Soon','Dancing Script','Carrois Gothic SC',
    'Noto Color Emoji','Android Emoji','sans-serif','serif','monospace','cursive'];
  if(document.fonts&&document.fonts.check){{
    var _origFCheck=document.fonts.check.bind(document.fonts);
    document.fonts.check=function(font,text){{
      var _f=(font||'').replace(/[0-9]+px\s*/,'').replace(/["']/g,'').trim();
      if(_androidFonts.indexOf(_f)!==-1)return true;
      return _origFCheck(font,text);
    }};
  }}
}}catch(e){{}}
"""


def get_chromium_path() -> str | None:
    for cmd in ("chromium", "chromium-browser", "google-chrome"):
        try:
            p = subprocess.check_output(["which", cmd], encoding="utf8", stderr=subprocess.DEVNULL).strip()
            if p:
                return p
        except Exception:
            pass
    nix = "/nix/store/qa9cnw4v5xkxyip6mb9kxqfq1z4x2dx1-chromium-138.0.7204.100/bin/chromium"
    if os.path.exists(nix):
        return nix
    return None


def parse_proxy(proxy_url: str) -> dict | None:
    try:
        from urllib.parse import urlparse
        p = urlparse(normalize_http_proxy_url(proxy_url))
        return {
            "scheme": "http",
            "host": p.hostname,
            "port": p.port or 3128,
            "username": p.username,
            "password": p.password,
        }
    except Exception:
        return None


def normalize_http_proxy_url(proxy_url: str) -> str:
    """Return an HTTP-gateway URL accepted by Chrome and Python requests.

    Residential proxy providers sometimes label their endpoint ``https://``,
    but the endpoint itself is commonly an HTTP CONNECT proxy. Chrome's proxy
    extension is configured for HTTP as well, so use the same protocol for
    pre-flight geo lookups and browser sessions.
    """
    from urllib.parse import urlsplit, urlunsplit

    raw = proxy_url.strip()
    if "://" not in raw:
        raw = f"http://{raw}"
    parsed = urlsplit(raw)
    if not parsed.hostname:
        raise ValueError("Proxy host missing")
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("Only HTTP proxy URLs are supported")
    return urlunsplit(("http", parsed.netloc, parsed.path, parsed.query, parsed.fragment))


def preflight_proxy(proxy_url: str, retries: int = 2, timeout: int = 12) -> dict:
    """Verify the exact per-account proxy URL Chrome is about to use (including
    a sticky-session suffix when the provider supports it) is reachable — BEFORE Xvfb or
    Chrome are started. Uses the same IP-echo endpoint Chrome verifies
    against after launch (api.ipify.org) so the two IPs are directly
    comparable and a broken sticky session is caught early instead of after
    a full (wasted) Chrome launch.
    Returns {"ok": True, "ip": ...} or {"ok": False, "error": ...}.
    """
    import requests as _req

    try:
        normalized = normalize_http_proxy_url(proxy_url)
    except Exception as e:
        return {"ok": False, "error": f"Invalid proxy URL: {e}"}

    proxies = {"http": normalized, "https": normalized}
    last_err = "unknown error"
    for attempt in range(1, retries + 1):
        debug_event(
            "proxy",
            f"Proxy preflight attempt {attempt}/{retries}",
            event="proxy_preflight_attempt",
            retry=attempt,
            retries=retries,
        )
        try:
            r = _req.get("https://api.ipify.org?format=json", proxies=proxies, timeout=timeout)
            r.raise_for_status()
            ip = r.json().get("ip")
            if ip:
                debug_ip("Proxy Exit IP", ip)
                debug_event("proxy", "Proxy preflight passed", event="proxy_preflight_ok")
                return {"ok": True, "ip": ip}
            last_err = "IP service returned no IP address"
        except _req.exceptions.ProxyError as e:
            msg = str(e)
            last_err = ("407 — username/password galat hai ya plan expire ho gaya"
                        if "407" in msg else f"Proxy connection failed: {msg[:200]}")
        except _req.exceptions.ConnectTimeout:
            last_err = "Proxy timeout — host unreachable ya port band hai"
        except Exception as e:
            last_err = str(e)[:200]
        if attempt < retries:
            debug_event(
                "proxy",
                f"Proxy preflight retrying after failure: {last_err}",
                "warn",
                event="proxy_preflight_retry",
                retry=attempt,
                retries=retries,
            )
            time.sleep(1.5)
    debug_event("proxy", f"Dead proxy node detected: {last_err}", "error", event="dead_node", retries=retries)
    return {"ok": False, "error": last_err}


def make_proxy_extension(host: str, port: int, username: str, password: str) -> str:
    """
    Build an unpacked Manifest-V3 Chrome extension that handles proxy auth.

    Chrome 138 no longer activates the old packaged Manifest-V2 extension
    passed through Selenium's ``add_extension`` capability.  Chrome does load
    this unpacked MV3 extension through ``--load-extension``, including in
    headless mode, so every browser navigation uses the authenticated proxy.
    Returns the extension directory (caller must delete it).
    """
    manifest = json.dumps({
        "version": "1.0.0",
        "manifest_version": 3,
        "name": "Proxy Auth",
        "permissions": ["proxy", "webRequest", "webRequestAuthProvider"],
        "host_permissions": ["<all_urls>"],
        "background": {"service_worker": "background.js"},
        "minimum_chrome_version": "111.0.0",
    })
    background_js = f"""
const config = {{
    mode: "fixed_servers",
    rules: {{
        singleProxy: {{ scheme: "http", host: {json.dumps(host)}, port: parseInt("{port}") }},
        bypassList: ["localhost", "127.0.0.1", "::1"]
    }}
}};
chrome.proxy.settings.set({{value: config, scope: "regular"}});
chrome.webRequest.onAuthRequired.addListener(
    () => ({{authCredentials: {{ username: {json.dumps(username)}, password: {json.dumps(password)} }}}}),
    {{urls: ["<all_urls>"]}},
    ["blocking"]
);
"""
    path = tempfile.mkdtemp(prefix="vanguard_proxy_")
    with open(os.path.join(path, "manifest.json"), "w") as f:
        f.write(manifest)
    with open(os.path.join(path, "background.js"), "w") as f:
        f.write(background_js)
    return path


def generate_totp(secret: str) -> str | None:
    try:
        import pyotp
        # Strip spaces and uppercase (Google Authenticator shows keys with spaces)
        clean = secret.replace(" ", "").replace("\t", "").upper()
        return pyotp.TOTP(clean).now()
    except Exception as e:
        log(f"TOTP error: {e}")
        return None


APP_PASSWORD_FALSE_POSITIVES = frozenset({
    # UI/help copy on Google's App Passwords page — not real generated secrets.
    "specificpassword",
    "appspecificpassword",
    "applicationpassword",
    "yourapppasswordhere",
})


def normalize_app_password(value: object) -> str | None:
    """
    Google shows an app password as four groups of four characters. Normalize
    that presentation for copy/export, while accepting only an exact 16-letter
    app-password value. This helper deliberately never logs the secret.
    """
    if not isinstance(value, str):
        return None
    normalized = re.sub(r"\s+", "", value)
    if not re.fullmatch(r"[A-Za-z]{16}", normalized):
        return None
    lowered = normalized.lower()
    if lowered in APP_PASSWORD_FALSE_POSITIVES:
        return None
    return lowered


INDIAN_APP_NAMES = (
    "Aarav", "Vivaan", "Aditya", "Arjun", "Rohan", "Kabir", "Ishaan", "Reyansh",
    "Vihaan", "Ayaan", "Dhruv", "Krishna", "Laksh", "Neel", "Om", "Shaurya",
    "Ananya", "Diya", "Myra", "Kiara", "Pari", "Anika", "Navya", "Ira",
    "Saanvi", "Aadhya", "Ishita", "Meera", "Riya", "Tara", "Zara", "Avni",
    "Rahul", "Amit", "Suresh", "Rajesh", "Vikram", "Sanjay", "Manoj", "Ravi",
    "Priya", "Neha", "Pooja", "Kavya", "Shreya", "Divya", "Nisha", "Sneha",
    "Kiran", "Deepak", "Harish", "Gaurav", "Nitin", "Yash", "Harsh", "Kunal",
    "Tanvi", "Simran", "Jaspreet", "Harleen", "Manpreet", "Gurleen", "Navdeep",
)


APP_PASSWORD_URL = "https://myaccount.google.com/apppasswords"

APP_PASSWORD_UNAVAILABLE_MARKERS = (
    "2-step verification is required",
    "turn on 2-step verification",
    "app passwords aren't available",
    "app passwords are not available",
    "app passwords is not available",
    "advanced protection",
    "managed by your organization",
)


def is_google_sign_in_page(url: str, text: str) -> bool:
    """Return whether the browser is still on a Google sign-in or challenge page."""
    low_url = (url or "").lower()
    low_text = (text or "").lower()
    if "accounts.google.com" in low_url:
        if any(marker in low_url for marker in (
            "signin/identifier", "challenge/pwd", "challenge/totp",
            "challenge/dp", "challenge/selection", "challenge/ipp",
            "signin/v2", "servicelogin",
        )):
            return True
    return any(marker in low_text for marker in (
        "email or phone", "create account", "forgot email",
    )) and "sign in" in low_text


def is_app_passwords_page(url: str, text: str) -> bool:
    """Return whether the browser is on Google's App Passwords management page."""
    if is_google_sign_in_page(url, text):
        return False
    try:
        from urllib.parse import urlparse
        parsed = urlparse(url or "")
        host = (parsed.hostname or "").lower()
        path = (parsed.path or "").lower()
        if host == "myaccount.google.com" and "apppassword" in path:
            return True
    except Exception:
        pass
    low_text = (text or "").lower()
    return ("app passwords" in low_text or "app password" in low_text) and (
        "sign in" not in low_text and "email or phone" not in low_text
    )


def resolve_app_password_label(label: str | None) -> str:
    """Pick a random Indian first name for the Google App Password label."""
    custom = (label or "").strip()
    if custom and custom.lower() not in {"vanguard mx", "app", "vanguard"}:
        return custom[:50]
    return random.choice(INDIAN_APP_NAMES)


def read_page_state(driver) -> tuple[str, str]:
    """Read the current browser URL and lower-cased body text."""
    try:
        url = driver.current_url
    except Exception:
        url = ""
    try:
        text = driver.execute_script(
            "return ((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();"
        )
    except Exception:
        text = ""
    return url, text if isinstance(text, str) else ""


def should_force_credential_login(login_target: str, url: str, text: str) -> bool:
    """App Password mode must complete email/password/TOTP before any success result."""
    return login_target == "app_password" and is_google_sign_in_page(url, text)


def wait_for_app_passwords_page(driver, email: str, timeout: int = 35) -> tuple[bool, str, str, str | None]:
    """Open App Passwords and wait until the authenticated page is ready."""
    log(f"{email} — Waiting for authenticated App Passwords page")
    try:
        driver.get(APP_PASSWORD_URL)
    except Exception:
        pass
    deadline = time.time() + timeout
    while time.time() < deadline:
        url, text = read_page_state(driver)
        if is_app_passwords_page(url, text):
            return True, url, text, None
        if is_google_sign_in_page(url, text):
            return False, url, text, "Login did not complete — Google sign-in page is still showing"
        time.sleep(0.3)
    url, text = read_page_state(driver)
    return False, url, text, f"App Passwords page did not load: {url[:120]}"


def ensure_xvfb() -> str | None:
    """Start Xvfb on :99 if DISPLAY is not set. Returns display string or None."""
    display = os.environ.get("DISPLAY")
    if display:
        return display
    try:
        # Kill any stale Xvfb first
        subprocess.run(["pkill", "-f", "Xvfb :99"], capture_output=True)
        time.sleep(0.3)
        subprocess.Popen(
            ["Xvfb", ":99", "-screen", "0", "1366x768x24", "-ac"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
        )
        time.sleep(1.0)
        os.environ["DISPLAY"] = ":99"
        log("Xvfb started on :99")
        return ":99"
    except Exception as e:
        log(f"Xvfb unavailable: {e}")
        return None


# ── Main entry ────────────────────────────────────────────────────────────────

def main():
    global _debug_proxy_retries
    _debug_proxy_retries = 0
    try:
        raw = sys.stdin.read()
        data = json.loads(raw)
    except Exception as e:
        print(json.dumps({"status": "unknown", "reason": f"Bad input JSON: {e}", "totpCode": None}), flush=True)
        return

    email             = data.get("email", "")
    password          = data.get("password", "")
    totp_secret       = data.get("totp")
    proxy             = data.get("proxy")
    # The Node runner sends the exact URL assigned to this account's Chrome
    # session. Chrome is the only in-account proxy consumer.
    proxy_for_ip_check = data.get("proxyForIpCheck") or proxy
    require_stable_proxy_ip = bool(data.get("requireStableProxyIp", True))
    proxy_session_id  = data.get("proxySessionId")
    proxy_sticky_mode = data.get("proxyStickyMode")
    fresh_profile     = bool(data.get("freshProfile", False))
    action            = data.get("action", "check")
    if action not in ("check", "create_app_password"):
        action = "check"
    app_password_label = resolve_app_password_label(data.get("appPasswordLabel"))

    _t0 = time.time()
    start_proxy_continuity(proxy_session_id, proxy_sticky_mode)
    debug_event("account", "Account browser check initialized", event="account_initialized")
    debug_server_ip()
    debug_proxy_details(proxy)
    debug_step("Proxy Verify")
    result = check_gmail(
        email, password, totp_secret, proxy, fresh_profile,
        proxy_for_ip_check, require_stable_proxy_ip, action, app_password_label,
    )

    result["category"] = browser_result_category(result)
    result["durationMs"] = int((time.time() - _t0) * 1000)
    result.update(proxy_continuity_result())
    debug_step("Result")
    debug_event(
        "result",
        f"Account finished: {result.get('status', 'unknown')} — {result.get('reason', 'No reason returned')}",
        "error" if result.get("status") == "unknown" else "info",
        event="account_result",
        totalDurationMs=result["durationMs"],
        retry=_debug_proxy_retries,
        retries=3,
    )
    log(f"{email} — Total duration: {result['durationMs']}ms ({result['durationMs']//1000}s)")
    print(json.dumps(result), flush=True)


# ── Browser check ─────────────────────────────────────────────────────────────

def check_gmail(
    email: str,
    password: str,
    totp_secret: str | None,
    proxy: str | None,
    fresh_profile: bool = False,
    proxy_for_ip_check: str | None = None,
    require_stable_proxy_ip: bool = False,
    action: str = "check",
    app_password_label: str = "Vanguard MX",
) -> dict:
    totp_code = generate_totp(totp_secret) if totp_secret else None

    if not proxy or not str(proxy).strip():
        return {
            "status": "unknown",
            "reason": (
                "Proxy required — Gmail check sirf aapke residential proxy se hoga. "
                "Replit/datacenter IP se login allowed nahi (account disable ho sakta hai)."
            ),
            "totpCode": totp_code,
            "exitIp": None,
        }

    try:
        import undetected_chromedriver as uc
        from selenium.webdriver.common.by import By
    except ImportError:
        return {
            "status": "unknown",
            "reason": "Browser checker dependencies are not installed. Run: pip install -r requirements.txt",
            "totpCode": totp_code,
        }

    # ── Do not preflight through requests ────────────────────────────────────
    # A requests preflight opens its own upstream HTTP CONNECT connection. Some
    # residential gateways choose an exit per CONNECT, so doing that before
    # Chrome can rotate the account before its first browser request. Chrome
    # therefore establishes the initial exit identity itself below; no separate
    # process is allowed to touch the account proxy while it is running.
    preflight_ip: str | None = None
    if proxy:
        debug_step("Proxy Verify")
        log(
            "Proxy Verify is reserved for Chrome's first authenticated request; "
            "skipping external proxy preflight to avoid a second upstream connection"
        )

    debug_step("Open Chrome")
    display = ensure_xvfb()
    headless = display is None
    chromium_path = get_chromium_path()
    log(f"Chromium: {chromium_path}, headless={headless}, display={display}")

    # Profile directory — wiped on fresh_profile=True so Google sees a brand-new device
    safe_email = email.replace("@", "_at_").replace(".", "_")
    profile_dir = os.path.join(tempfile.gettempdir(), "gmail_checker_profiles", safe_email)

    if fresh_profile and os.path.exists(profile_dir):
        import shutil
        try:
            shutil.rmtree(profile_dir)
            log("Fresh profile mode — wiped saved browser profile")
        except Exception as e:
            log(f"Warning: could not wipe profile dir: {e}")

    os.makedirs(profile_dir, exist_ok=True)

    # ── Clean up Chrome crash/kill lock files from previous sessions ─────────
    # If Chrome was SIGKILLed or crashed, it leaves SingletonLock / SingletonSocket
    # behind. These prevent clean startup and can cause abnormal behavior that
    # Google flags as suspicious (e.g. session-restore prompts, broken cookies).
    _stale_locks = [
        os.path.join(profile_dir, "SingletonLock"),
        os.path.join(profile_dir, "SingletonSocket"),
        os.path.join(profile_dir, "SingletonCookie"),
    ]
    for _lf in _stale_locks:
        if os.path.exists(_lf) or os.path.islink(_lf):
            try:
                os.remove(_lf)
                log(f"Removed stale Chrome lock: {os.path.basename(_lf)}")
            except Exception:
                pass

    log(f"Chrome profile prepared (fresh={fresh_profile})")

    # ── Load or generate unique fingerprint (fresh_profile → always new) ──────
    # Geo is applied only after Chrome has locked the initial exit IP. Calling
    # get_or_create_fingerprint(..., proxy=proxy) would run requests through the
    # gateway and create another upstream connection before Chrome starts.
    fp = get_or_create_fingerprint(profile_dir, proxy=None)
    fp_summary = (f"{fp['model']} | {fp['webglRenderer']} | "
                  f"{fp['screenW']}x{fp['screenH']} dpr={fp['dpr']} | canvas={fp['canvasSeed']}")
    geo_info = (f"tz={fp.get('timezone','?')} lang={fp.get('language','?')} "
                f"cc={fp.get('countryCode','?')} geoLocked={fp.get('geoLocked', False)}")
    log(f"Fingerprint: {fp_summary}")
    log(f"Geo fingerprint: {geo_info}")
    MOBILE_UA = (
        f"Mozilla/5.0 (Linux; Android {fp['androidVersion']}; {fp['model']}) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        f"Chrome/{fp['chromeVersion']} Mobile Safari/537.36"
    )

    options = uc.ChromeOptions()
    # Google serves many non-critical resources through residential proxies.
    # Continue once the sign-in DOM is interactive instead of waiting for every
    # image/script/network request to finish (the Selenium default is "normal").
    options.page_load_strategy = "eager"
    options.add_argument(f"--user-data-dir={profile_dir}")
    proxy_ext_path: str | None = None

    # Proxy configuration
    if proxy:
        proxy_info = parse_proxy(proxy)
        if proxy_info and proxy_info["host"]:
            log(f"Proxy configured: {proxy_info['host']}:{proxy_info['port']}")
            if proxy_info.get("username"):
                # Selenium's packaged-extension capability is silently ignored
                # by Chromium 138 in UC sessions.  Load the unpacked MV3
                # extension directly so the proxy and its credentials apply to
                # Chrome itself in both Xvfb and headless modes.
                proxy_ext_path = make_proxy_extension(
                    proxy_info["host"], proxy_info["port"],
                    proxy_info["username"], proxy_info.get("password") or ""
                )
                options.add_argument(f"--load-extension={proxy_ext_path}")
                options.add_argument("--disable-quic")
                log(f"Proxy auth extension configured (headless={headless})")
                debug_event(
                    "proxy",
                    "Chrome proxy auth extension configured",
                    event="chrome_proxy_auth_start",
                )
            else:
                options.add_argument(
                    f'--proxy-server=http://{proxy_info["host"]}:{proxy_info["port"]}'
                )

    # Exit IP will be fetched from inside Chrome after launch (uses the same proxy Chrome uses).
    exit_ip: str | None = None

    # Chrome flags — use fingerprint dimensions/UA
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-setuid-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument(f"--window-size={fp['screenW']},{fp['screenH']}")
    options.add_argument("--lang=en-US,en;q=0.9")
    options.add_argument("--disable-save-password-bubble")
    options.add_argument("--password-store=basic")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    options.add_argument("--disable-blink-features=AutomationControlled")
    options.add_argument("--disable-features=ChromeWhatsNewUI,EnablePasswordsAccountStorage,OptimizationHints,AutofillServerCommunication,InterestFeedContentSuggestions")
    options.add_argument("--disable-sync")
    options.add_argument("--no-pings")
    # NOTE: --disable-background-networking, --disable-client-side-phishing-detection,
    # --disable-domain-reliability, --disable-hang-monitor intentionally removed —
    # these are well-known Selenium/automation fingerprint flags that Google's bot
    # detection actively checks for. They are not needed for the login flow.
    options.add_argument("--disable-component-update")
    options.add_argument("--disable-default-apps")
    options.add_argument("--disable-prompt-on-repost")
    options.add_argument(f"--user-agent={MOBILE_UA}")
    options.add_argument("--touch-events=enabled")
    # Match the fingerprint DPR so window.devicePixelRatio equals screen.dpr
    options.add_argument(f"--force-device-scale-factor={fp['dpr']}")
    if headless:
        options.add_argument("--disable-gpu")

    log(f"Launching Chrome (UC)…")

    # ── Start private Xvfb display OUTSIDE the Chrome lock ─────────────────
    # A separate short-lived display-allocation lock ensures no two accounts
    # pick the same Xvfb display number.  The 0.5s Xvfb startup wait happens
    # OUTSIDE the Chrome lock, so all accounts can initialise their displays
    # in parallel rather than one at a time.
    _DISPLAY_ALLOC_LOCK = "/tmp/gmail_checker_display_alloc.lock"
    _xvfb_proc = None
    _disp_num = 99
    _disp_lock_fd = open(_DISPLAY_ALLOC_LOCK, "w")
    try:
        fcntl.flock(_disp_lock_fd, fcntl.LOCK_EX)
        _disp_num = _find_free_display()
        try:
            _xvfb_proc = subprocess.Popen(
                ["Xvfb", f":{_disp_num}", "-screen", "0", "1440x1024x24", "-ac"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            os.environ["DISPLAY"] = f":{_disp_num}"
            log(f"Private Xvfb on :{_disp_num} (pid={_xvfb_proc.pid})")
            debug_event("browser", f"Private Xvfb display started on :{_disp_num}", event="xvfb_start")
        except Exception as _xvfb_err:
            log(f"Private Xvfb failed (:{_disp_num}): {_xvfb_err} — using shared display")
            _xvfb_proc = None
    finally:
        fcntl.flock(_disp_lock_fd, fcntl.LOCK_UN)
        _disp_lock_fd.close()
    time.sleep(0.5)  # Xvfb startup wait — runs in parallel while other accounts wait for Chrome lock

    # ── Step B.5: Chrome session slot — held for ENTIRE login session ────────
    # Prevents OOM kill: only ONE full Chrome instance runs at a time.
    # Other concurrent accounts queue here and start after current one finishes.
    _session_lock_fd = open(_CHROME_SESSION_LOCK_PATH, "w")
    log("Waiting for Chrome session slot (OOM guard)…")
    fcntl.flock(_session_lock_fd, fcntl.LOCK_EX)
    log("Chrome session slot acquired")

    # ── Step C: Chrome launch lock — now only covers the fast Chrome start ──
    # With chromedriver pre-patched and Xvfb already running, this lock holds
    # for only ~2-4s (Chrome process start + brief CDP settle) instead of ~13s.
    _lock_fd = open(_CHROME_LAUNCH_LOCK_PATH, "w")
    log("Waiting for Chrome launch slot…")
    fcntl.flock(_lock_fd, fcntl.LOCK_EX)
    log("Chrome launch slot acquired — starting Chrome")
    _cd_port = _find_free_port()
    log(f"ChromeDriver port: {_cd_port}")
    try:
        # NOTE: Do NOT pass driver_executable_path — UC's Patcher renames the
        # binary internally and passing the path causes [Errno 2] No such file.
        # Pre-patching above (uc.Patcher.auto()) already warmed the on-disk cache,
        # so uc.Chrome() will find the cached patched binary instantly without
        # re-downloading or re-patching — all the speed benefit, no rename conflict.
        driver = uc.Chrome(
            options=options,
            browser_executable_path=chromium_path,
            headless=headless,
            version_main=138,
            use_subprocess=True,
            port=_cd_port,
        )
        # A slow proxy must not let one navigation block the whole account for
        # Selenium's default 300-second page-load timeout.
        driver.set_page_load_timeout(30)
        # Expose driver + xvfb to the SIGTERM handler so they're cleaned up on pause/cancel.
        global _active_driver, _active_xvfb, _active_locks
        _active_driver = driver
        _active_xvfb   = _xvfb_proc
        _active_locks  = [_session_lock_fd]
        # Reduced from 2.5s → 1.0s: Chrome process is already running, just
        # letting CDP settle.  Lock is released sooner so next account can start.
        time.sleep(1.0)
    except Exception as e:
        fcntl.flock(_lock_fd, fcntl.LOCK_UN)
        _lock_fd.close()
        try:
            fcntl.flock(_session_lock_fd, fcntl.LOCK_UN)
            _session_lock_fd.close()
        except Exception:
            pass
        _cleanup(proxy_ext_path, _xvfb_proc)
        return {
            "status": "unknown",
            "reason": f"Chrome launch failed: {str(e)[:300]}",
            "totpCode": totp_code,
            "exitIp": exit_ip,
            "fingerprint": fp_summary,
        }
    fcntl.flock(_lock_fd, fcntl.LOCK_UN)
    _lock_fd.close()
    log("Chrome launch slot released")

    log("Chrome launched")

    # Inject stealth patches on every new page (fingerprint-specific values)
    try:
        driver.execute_cdp_cmd("Page.addScriptToEvaluateOnNewDocument",
                               {"source": make_stealth_js(fp)})
        log("Stealth JS injected via CDP")
    except Exception as e:
        log(f"Stealth JS warning: {e}")

    # Fix UA Client Hints in actual HTTP headers using fingerprint values
    try:
        driver.execute_cdp_cmd("Network.enable", {})
        driver.execute_cdp_cmd("Network.setUserAgentOverride", {
            "userAgent": MOBILE_UA,
            "acceptLanguage": "en-US,en;q=0.9",
            "platform": fp["platform"],
            "userAgentMetadata": {
                "brands": [
                    {"brand": "Not(A;Brand",   "version": "8"},
                    {"brand": "Chromium",       "version": "138"},
                    {"brand": "Google Chrome",  "version": "138"},
                ],
                "fullVersion": fp["chromeVersion"],
                "platform": "Android",
                "platformVersion": fp["androidVersion"],
                "architecture": "",
                "model": fp["model"],
                "mobile": True,
                "bitness": "",
                "wow64": False,
            },
        })
        log(f"Network UA override applied → {fp['model']} / Android {fp['androidVersion']}")
    except Exception as e:
        log(f"Network UA override warning: {e}")

    # Set Chrome's actual timezone + locale via CDP at startup.
    # The stealth JS (line ~1116) only fakes Intl.DateTimeFormat at the JS level —
    # Chrome's underlying OS timezone stays UTC (Replit's system TZ) unless we set it here.
    # This must be called BEFORE any page navigation so every request/Date reflects the proxy's locale.
    try:
        driver.execute_cdp_cmd("Emulation.setTimezoneOverride",
                               {"timezoneId": _FIXED_BROWSER_GEO["timezone"]})
        driver.execute_cdp_cmd("Emulation.setLocaleOverride",
                               {"locale": _FIXED_BROWSER_GEO["language"]})
        driver.execute_cdp_cmd("Emulation.setGeolocationOverride", {
            "latitude": _FIXED_BROWSER_GEO["lat"],
            "longitude": _FIXED_BROWSER_GEO["lon"],
            "accuracy": 20,
        })
        log(
            "CDP browser locale pinned → "
            f"{_FIXED_BROWSER_GEO['timezone']} / {_FIXED_BROWSER_GEO['language']} / "
            f"{_FIXED_BROWSER_GEO['city']}, {_FIXED_BROWSER_GEO['country']}"
        )
    except Exception as e:
        log(f"CDP timezone/locale warning (non-fatal): {e}")

    # Verify Chrome's own network path before entering the Gmail flow. This is
    # the FIRST permitted proxy request for the account and therefore locks the
    # authoritative Initial Exit IP. Fail only if Chrome cannot obtain an IP,
    # which would indicate a proxy bypass or an unusable proxy.
    if proxy:
        try:
            debug_step("Proxy Verify")
            driver.get("https://api.ipify.org/?format=json")
            time.sleep(0.5)
            _exit_payload = json.loads(driver.find_element(By.TAG_NAME, "body").text)
            exit_ip = _exit_payload.get("ip")
            if not exit_ip:
                raise ValueError("IP service returned no IP address")
            log("Chrome proxy exit IP verified")
            preflight_ip = exit_ip
            if observe_proxy_exit_ip("chrome", exit_ip):
                debug_event(
                    "proxy",
                    "IP continuity warning — continuing because Chrome is proxied and login remains authoritative",
                    "warn",
                    event="exit_ip_change_warning",
                    sessionId=_proxy_session_id,
                    ip=exit_ip,
                )

            # Geo is a direct lookup of the already verified IP, not another
            # request through the proxy. It is retained for IP diagnostics only;
            # browser-visible New York locale values remain pinned.
            _initial_geo = geo_lookup_ip(exit_ip)
            apply_geo_to_fingerprint(fp, _initial_geo, profile_dir)
            if _initial_geo and _initial_geo.get("hosting"):
                debug_event(
                    "proxy",
                    f"Datacenter exit IP detected ({exit_ip}) — auto-retrying with fresh proxy connection",
                    "warn",
                    event="datacenter_exit_ip",
                    ip=exit_ip,
                    sessionId=_proxy_session_id,
                )
                try:
                    driver.quit()
                except Exception:
                    pass
                _cleanup(proxy_ext_path, _xvfb_proc)
                try:
                    fcntl.flock(_session_lock_fd, fcntl.LOCK_UN)
                    _session_lock_fd.close()
                except Exception:
                    pass
                return {
                    "status": "unknown",
                    "reason": (
                        f"Datacenter exit IP detected ({exit_ip}) — "
                        "auto-retrying with fresh residential proxy connection"
                    ),
                    "totpCode": totp_code,
                    "exitIp": exit_ip,
                    "fingerprint": fp_summary,
                    "ipInfo": {
                        k: _initial_geo.get(k)
                        for k in ("ip", "isp", "org", "mobile", "proxy", "hosting", "city", "region", "country")
                        if _initial_geo.get(k) is not None
                    },
                }
            if _initial_geo:
                log(
                    "Verified exit-IP metadata recorded; browser locale remains pinned → "
                    f"{_FIXED_BROWSER_GEO['timezone']} / {_FIXED_BROWSER_GEO['language']}"
                )
        except Exception as e:
            log(f"Chrome proxy verification failed: {e}")
            try:
                driver.quit()
            except Exception:
                pass
            _cleanup(proxy_ext_path, _xvfb_proc)
            try:
                fcntl.flock(_session_lock_fd, fcntl.LOCK_UN)
                _session_lock_fd.close()
            except Exception:
                pass
            return {
                "status": "unknown",
                "reason": f"Chrome proxy verification failed: {str(e)[:240]}",
                "totpCode": totp_code,
                "exitIp": None,
                "fingerprint": fp_summary,
            }
    else:
        exit_ip = None

    _login_result: dict = {}
    try:
        debug_step("Google")
        login_target = "app_password" if action == "create_app_password" else "gmail"
        _login_result = _do_login(
            driver, email, password, totp_code, totp_secret, fresh_profile,
            login_target=login_target,
        )
        if action == "create_app_password" and _login_result.get("status") == "opened":
            _cur_url, _cur_text = read_page_state(driver)
            if should_force_credential_login("app_password", _cur_url, _cur_text):
                _login_result = {
                    "status": "unknown",
                    "reason": "Login incomplete — account never left Google sign-in",
                    "totpCode": _login_result.get("totpCode") or totp_code,
                }
            else:
                if not is_app_passwords_page(_cur_url, _cur_text):
                    _ready, _cur_url, _cur_text, _err = wait_for_app_passwords_page(
                        driver, email,
                    )
                    if not _ready:
                        _login_result = {
                            "status": "unknown",
                            "reason": _err or "App Passwords page did not load",
                            "totpCode": _login_result.get("totpCode") or totp_code,
                        }
                    else:
                        _login_result = _create_app_password(
                            driver, email, _login_result.get("totpCode") or totp_code,
                            app_password_label, skip_navigation=True,
                        )
                else:
                    _login_result = _create_app_password(
                        driver, email, _login_result.get("totpCode") or totp_code,
                        app_password_label, skip_navigation=True,
                    )

        # ── Final Chrome exit audit, before browser cleanup/logout ─────────────
        # This is deliberately in Chrome rather than requests: no second
        # process may open an upstream proxy connection for the active account.
        # Skip the final proxy audit for App Password jobs — it reloads a new page,
        # costs several seconds, and can rotate the provider exit IP after success.
        if proxy and action != "create_app_password":
            debug_step("Final Exit")
            driver.get("https://api.ipify.org/?format=json")
            time.sleep(0.5)
            _final_payload = json.loads(driver.find_element(By.TAG_NAME, "body").text)
            _final_exit_ip = _final_payload.get("ip")
            if not _final_exit_ip:
                raise ValueError("Final Chrome IP service returned no IP address")
            if observe_proxy_exit_ip("final", _final_exit_ip):
                debug_event(
                    "proxy",
                    "IP continuity warning — final exit differs but mailbox result is preserved",
                    "warn",
                    event="exit_ip_change_warning",
                    sessionId=_proxy_session_id,
                    ip=_final_exit_ip,
                )
            exit_ip = _final_exit_ip

    except Exception as e:
        log(f"Login exception: {e}")
        _login_result = {"status": "unknown", "reason": f"Login error: {str(e)[:300]}", "totpCode": totp_code}
    finally:
        try:
            driver.quit()
        except Exception:
            pass
        _cleanup(proxy_ext_path, _xvfb_proc)
        if proxy_ext_path:
            debug_event("proxy", "Chrome proxy auth extension stopped", event="chrome_proxy_auth_stop")
        # Release Chrome session slot — next queued account can now start its Chrome
        try:
            fcntl.flock(_session_lock_fd, fcntl.LOCK_UN)
            _session_lock_fd.close()
            log("Chrome session slot released")
        except Exception:
            pass

    _login_result["exitIp"] = exit_ip
    _login_result.update(proxy_continuity_result())
    _login_result["fingerprint"] = fp_summary
    # Build fingerprintData after applying the direct lookup of Chrome's verified
    # exit IP so it reflects the IP-bound timezone and locale.
    _FP_DISPLAY_KEYS = (
        "model", "androidVersion", "chromeVersion", "platform",
        "screenW", "screenH", "dpr",
        "webglVendor", "webglRenderer",
        "hwConcurrency", "deviceMemory", "maxTouchPoints",
        "language", "timezone", "countryCode", "geoLocked",
        "batteryLevel", "batteryCharging", "dischargingTime",
        "doNotTrack", "connectionRtt", "connectionDownlink",
        "historyLength", "canvasSeed", "audioNoise", "webglNoise",
    )
    _login_result["fingerprintData"] = {k: fp[k] for k in _FP_DISPLAY_KEYS if k in fp}

    # Full IP details come from the direct lookup of Chrome's verified exit IP.
    if fp.get("ip"):
        _login_result["ipInfo"] = {k: fp.get(k) for k in ("ip","city","district","zip","region","country","continent","continentCode","countryCode","isp","org","as","asname","reverse","currency","offset","mobile","proxy","hosting") if fp.get(k) is not None}
        log(f"Exit IP: {fp.get('ip')} | {fp.get('city')}, {fp.get('countryCode')} | {fp.get('isp')}")
    else:
        _login_result["ipInfo"] = None
        log("Exit IP: unavailable (direct geo lookup of Chrome exit IP failed)")
    return _login_result


def _cleanup(path: str | None, xvfb_proc=None):
    # Clear SIGTERM handler refs so a late signal doesn't double-quit
    global _active_driver, _active_xvfb, _active_locks
    _active_driver = None
    _active_xvfb   = None
    _active_locks  = []
    if path and os.path.exists(path):
        try:
            if os.path.isdir(path):
                shutil.rmtree(path)
            else:
                os.unlink(path)
        except Exception:
            pass
    if xvfb_proc is not None:
        try:
            xvfb_proc.terminate()
            xvfb_proc.wait(timeout=3)
        except Exception:
            pass


def _create_app_password(
    driver,
    email: str,
    totp_code: str | None,
    label: str,
    skip_navigation: bool = False,
) -> dict:
    """
    Create a Google App Password in the already-authenticated Chrome session.

    This intentionally follows the successful Browser Check login in the same
    tab and does not re-run sign-in, change the profile/device fingerprint, or
    establish a new proxy path. Google can still require a user verification or
    disable App Passwords for a particular account; those states are reported
    clearly and are never bypassed.
    """
    from selenium.common.exceptions import TimeoutException

    APP_PASSWORD_URL = "https://myaccount.google.com/apppasswords"

    def screenshot_b64() -> str | None:
        try:
            return f"data:image/jpeg;base64,{base64.b64encode(driver.get_screenshot_as_png()).decode()}"
        except Exception:
            return None

    def page_state() -> tuple[str, str]:
        try:
            url = driver.current_url
        except Exception:
            url = ""
        try:
            text = driver.execute_script(
                "return ((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();"
            )
        except Exception:
            text = ""
        return url, text if isinstance(text, str) else ""

    def _shadow_collect_js() -> str:
        return """
                function collect(root, selector, out) {
                    out.push.apply(out, Array.from(root.querySelectorAll(selector)));
                    Array.from(root.querySelectorAll('*')).forEach(function(node) {
                        if (node.shadowRoot) collect(node.shadowRoot, selector, out);
                    });
                }
                function visible(el) {
                    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && rect.width > 0 && rect.height > 0;
                }
        """

    def first_named_input():
        """Find the App Password name field on myaccount.google.com/apppasswords."""
        try:
            return driver.execute_script(_shadow_collect_js() + """
                function hintFor(el) {
                    return [
                        el.getAttribute('aria-label'), el.getAttribute('placeholder'),
                        el.getAttribute('name'), el.id
                    ].join(' ').toLowerCase();
                }
                var inputs = [];
                collect(document, 'input, textarea', inputs);
                for (var i = 0; i < inputs.length; i++) {
                    var el = inputs[i];
                    if (!visible(el)) continue;
                    var type = (el.getAttribute('type') || 'text').toLowerCase();
                    if (['text', 'search', ''].indexOf(type) === -1) continue;
                    if (el.id === 'identifierId' || el.name === 'identifier') continue;
                    var hint = hintFor(el);
                    if (/email|phone|identifier/.test(hint)) continue;
                    if (/app\\s*name|name for it|device name/.test(hint)) return el;
                }
                var labels = [];
                collect(document, 'label, span, div, p', labels);
                for (var j = 0; j < labels.length; j++) {
                    var label = labels[j];
                    var text = (label.innerText || label.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                    if (text !== 'app name' && text.indexOf('app name') === -1) continue;
                    var forId = label.getAttribute('for');
                    if (forId) {
                        var linked = document.getElementById(forId);
                        if (linked && visible(linked)) return linked;
                    }
                    var parent = label.closest('div, form, section, li');
                    if (parent) {
                        var local = [];
                        collect(parent, 'input, textarea', local);
                        for (var k = 0; k < local.length; k++) {
                            if (visible(local[k])) return local[k];
                        }
                    }
                }
                var body = ((document.body && document.body.innerText) || '').toLowerCase();
                if (body.indexOf('type a name for it below') !== -1) {
                    var visibleInputs = inputs.filter(function(el) {
                        var type = (el.getAttribute('type') || 'text').toLowerCase();
                        return visible(el) && ['text', 'search', ''].indexOf(type) !== -1
                            && el.id !== 'identifierId' && el.name !== 'identifier';
                    });
                    if (visibleInputs.length) return visibleInputs[visibleInputs.length - 1];
                }
                return null;
            """)
        except Exception:
            return None

    def find_app_name_input():
        """JS + Selenium fallback for Google's App Password name field."""
        from selenium.webdriver.common.by import By

        app_name_input = first_named_input()
        if app_name_input:
            return app_name_input
        selectors = [
            (By.CSS_SELECTOR, 'input[aria-label="App name"]'),
            (By.CSS_SELECTOR, 'input[aria-label*="App name"]'),
            (By.CSS_SELECTOR, 'input[aria-label*="app name"]'),
            (By.XPATH, "//label[contains(normalize-space(.), 'App name')]/following::input[1]"),
            (By.XPATH, "//*[contains(translate(., 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), 'type a name for it below')]/following::input[1]"),
        ]
        for by, selector in selectors:
            try:
                el = driver.find_element(by, selector)
                if el.is_displayed():
                    return el
            except Exception:
                pass
        return None

    def delete_existing_app_passwords() -> int:
        """Delete existing app passwords before creating a new one."""
        try:
            deleted = int(driver.execute_script(_shadow_collect_js() + """
                function labelFor(el) {
                    return (el.getAttribute('aria-label') || el.innerText || el.textContent || '')
                        .replace(/\\s+/g, ' ').trim().toLowerCase();
                }
                var deleted = 0;
                var buttons = [];
                collect(document, 'button, [role="button"]', buttons);
                for (var i = 0; i < buttons.length; i++) {
                    var btn = buttons[i];
                    if (!visible(btn)) continue;
                    var label = labelFor(btn);
                    if (!label || label.indexOf('create') !== -1) continue;
                    if (/delete|remove|revoke|trash/.test(label)) {
                        btn.click();
                        deleted++;
                    }
                }
                return deleted;
            """) or 0)
        except Exception:
            deleted = 0
        if deleted:
            log(f"{email} — Deleted {deleted} existing app password(s)")
            time.sleep(0.4)
            click_action(["delete", "remove", "revoke", "ok", "yes"])
            time.sleep(0.5)
        return deleted

    def click_action(labels: list[str]) -> bool:
        """Click a named visible control across regular and shadow DOM."""
        try:
            return bool(driver.execute_script("""
                function collect(root, out) {
                    out.push.apply(out, Array.from(root.querySelectorAll(
                        'button, [role="button"], input[type="submit"], input[type="button"], a'
                    )));
                    Array.from(root.querySelectorAll('*')).forEach(function(node) {
                        if (node.shadowRoot) collect(node.shadowRoot, out);
                    });
                }
                function visible(el) {
                    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && rect.width > 0 && rect.height > 0;
                }
                var labels = arguments[0].map(function(label) { return label.toLowerCase(); });
                var candidates = [];
                collect(document, candidates);
                for (var i = 0; i < labels.length; i++) {
                    for (var j = 0; j < candidates.length; j++) {
                        var el = candidates[j];
                        var text = (el.innerText || el.value || el.textContent
                            || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
                        if (visible(el) && text && text.length <= 60
                            && (text === labels[i] || text.indexOf(labels[i]) !== -1)) {
                            el.click();
                            return true;
                        }
                    }
                }
                return false;
            """, labels))
        except Exception:
            return False

    def capture_page_text_snapshot() -> str:
        try:
            text = driver.execute_script(
                "return (document.body && (document.body.innerText || document.body.textContent)) || '';"
            )
            return text if isinstance(text, str) else ""
        except Exception:
            return ""

    def try_copy_button_password() -> str | None:
        """Click Google's copy control and read the generated password from clipboard."""
        try:
            clicked = bool(driver.execute_script(_shadow_collect_js() + """
                var labels = ['copy', 'copy password', 'copy app password'];
                var buttons = [];
                collect(document, 'button, [role="button"], a', buttons);
                for (var i = 0; i < buttons.length; i++) {
                    var el = buttons[i];
                    if (!visible(el)) continue;
                    var text = (el.innerText || el.textContent || el.getAttribute('aria-label') || '')
                        .replace(/\\s+/g, ' ').trim().toLowerCase();
                    if (!text) continue;
                    for (var j = 0; j < labels.length; j++) {
                        if (text.indexOf(labels[j]) !== -1) {
                            el.click();
                            return true;
                        }
                    }
                }
                return false;
            """))
            if not clicked:
                return None
            time.sleep(0.4)
            clip = driver.execute_async_script("""
                var done = arguments[arguments.length - 1];
                if (!navigator.clipboard || !navigator.clipboard.readText) {
                    done('');
                    return;
                }
                navigator.clipboard.readText()
                    .then(function(text) { done(text || ''); })
                    .catch(function() { done(''); });
            """)
            if isinstance(clip, str):
                return normalize_app_password(clip)
        except Exception:
            pass
        return None

    def extract_generated_password(baseline_text: str, app_name: str) -> str | None:
        """
        Read the generated value only from Google's success UI. Reject page copy
        such as 'app-specific password' that can look like 16 letters.
        """
        baseline_compact = re.sub(r"\s+", "", baseline_text).lower()
        app_name_compact = re.sub(r"\s+", "", app_name).lower()
        try:
            candidate = driver.execute_script("""
                var baselineCompact = arguments[0];
                var appNameCompact = arguments[1];
                function collect(root, selector, out) {
                    out.push.apply(out, Array.from(root.querySelectorAll(selector)));
                    Array.from(root.querySelectorAll('*')).forEach(function(node) {
                        if (node.shadowRoot) collect(node.shadowRoot, selector, out);
                    });
                }
                function visible(el) {
                    if (!el) return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && rect.width > 0 && rect.height > 0;
                }
                function normalize(value) {
                    return String(value || '').replace(/\\s+/g, '').toLowerCase();
                }
                function isCandidate(value) {
                    var compact = normalize(value);
                    if (!/^[a-z]{16}$/.test(compact)) return null;
                    if (compact === appNameCompact) return null;
                    if (baselineCompact.indexOf(compact) !== -1) return null;
                    return compact;
                }
                function labelFor(el) {
                    return (el.getAttribute('aria-label') || el.getAttribute('placeholder') || '')
                        .replace(/\\s+/g, ' ').trim().toLowerCase();
                }
                function scanInputs(root) {
                    var inputs = [];
                    collect(root, 'input, textarea', inputs);
                    for (var i = 0; i < inputs.length; i++) {
                        var el = inputs[i];
                        if (!visible(el)) continue;
                        var label = labelFor(el);
                        if (label.indexOf('app name') !== -1) continue;
                        var type = (el.getAttribute('type') || 'text').toLowerCase();
                        if (type === 'password' || type === 'email' || type === 'search') continue;
                        var readonly = el.readOnly || el.getAttribute('readonly') !== null
                            || el.getAttribute('aria-readonly') === 'true';
                        var fromInput = isCandidate(el.value);
                        if (!fromInput) continue;
                        if (readonly || label.indexOf('password') !== -1) return fromInput;
                    }
                    return null;
                }
                function scanSpacedText(root) {
                    var text = ((root.innerText || root.textContent) || '');
                    var matches = text.match(/\\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\\b/ig) || [];
                    for (var j = 0; j < matches.length; j++) {
                        var fromText = isCandidate(matches[j]);
                        if (fromText) return fromText;
                    }
                    var compactMatches = text.replace(/[^A-Za-z]/g, ' ').match(/\\b[a-z]{16}\\b/ig) || [];
                    for (var k = 0; k < compactMatches.length; k++) {
                        var fromCompact = isCandidate(compactMatches[k]);
                        if (fromCompact) return fromCompact;
                    }
                    return null;
                }
                function scanRoot(root, requireDialogContext) {
                    var fromInput = scanInputs(root);
                    if (fromInput) return fromInput;
                    var fromText = scanSpacedText(root);
                    if (!fromText) return null;
                    if (!requireDialogContext) return fromText;
                    var context = ((root.innerText || root.textContent) || '').toLowerCase();
                    if (/your app password|generated app password|app password generated|copy app password/.test(context)) {
                        return fromText;
                    }
                    return null;
                }
                var dialogs = [];
                collect(document, '[role="dialog"], [aria-modal="true"], c-wiz, material-dialog', dialogs);
                for (var d = 0; d < dialogs.length; d++) {
                    var fromDialog = scanRoot(dialogs[d], true);
                    if (fromDialog) return fromDialog;
                }
                return scanRoot(document.body || document.documentElement, false);
            """, baseline_compact, app_name_compact)
            return normalize_app_password(candidate)
        except Exception:
            return None

    debug_step("App Passwords")
    _cur_url, _cur_text = page_state()
    if is_google_sign_in_page(_cur_url, _cur_text):
        return {
            "status": "unknown",
            "reason": "Cannot create App Password before account login completes",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }
    if skip_navigation:
        _cur_url, _cur_text = page_state()
        if is_app_passwords_page(_cur_url, _cur_text):
            log(f"{email} — Already on App Passwords page after direct sign-in; creating password")
        else:
            log(f"{email} — Sign-in finished but App Passwords page not visible yet; navigating there")
            try:
                driver.get(APP_PASSWORD_URL)
            except TimeoutException:
                log(f"{email} — App Password page reached the load limit; inspecting rendered page")
            except Exception as exc:
                return {
                    "status": "unknown",
                    "reason": f"Could not open App Passwords page: {str(exc)[:220]}",
                    "totpCode": totp_code,
                    "debugScreenshot": screenshot_b64(),
                }
    else:
        log(f"{email} — Navigating authenticated session to myaccount.google.com/apppasswords")
        try:
            driver.get(APP_PASSWORD_URL)
        except TimeoutException:
            # Eager page loading can time out through slow residential proxies while
            # the usable App Password UI has already rendered.
            log(f"{email} — App Password page reached the load limit; inspecting rendered page")
        except Exception as exc:
            return {
                "status": "unknown",
                "reason": f"Could not open App Passwords page: {str(exc)[:220]}",
                "totpCode": totp_code,
                "debugScreenshot": screenshot_b64(),
            }

    page_deadline = time.time() + 35
    url, text = page_state()
    while time.time() < page_deadline:
        if is_app_passwords_page(url, text):
            break
        if any(marker in text for marker in (
            "verify it’s you", "verify it's you", "confirm it's you",
            "enter your password", "sign in",
        )):
            return {
                "status": "verification_required",
                "reason": "Google requires an additional verification before App Passwords can be opened",
                "totpCode": totp_code,
                "debugScreenshot": screenshot_b64(),
            }
        time.sleep(0.3)
        url, text = page_state()

    if not is_app_passwords_page(url, text):
        return {
            "status": "unknown",
            "reason": f"App Passwords page did not load: {url[:120]}",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }

    unavailable_markers = APP_PASSWORD_UNAVAILABLE_MARKERS
    if any(marker in text for marker in unavailable_markers):
        return {
            "status": "2fa_required",
            "reason": "App Passwords are unavailable for this Google account (2-Step Verification, Advanced Protection, or Workspace policy)",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }

    delete_existing_app_passwords()

    input_deadline = time.time() + 20
    app_name_input = None
    while time.time() < input_deadline:
        app_name_input = find_app_name_input()
        if app_name_input:
            break
        time.sleep(0.2)

    if not app_name_input:
        return {
            "status": "unknown",
            "reason": "App Passwords opened, but Google did not show an app-name field",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }

    try:
        driver.execute_script("arguments[0].scrollIntoView({block:'center'});", app_name_input)
        touch_click(driver, app_name_input)
        try:
            app_name_input.clear()
        except Exception:
            pass
        reliable_type(driver, app_name_input, label)
        driver.execute_script(
            "arguments[0].dispatchEvent(new Event('input', { bubbles: true }));"
            "arguments[0].dispatchEvent(new Event('change', { bubbles: true }));",
            app_name_input,
        )
        log(f"{email} — App name set to {label}")
    except Exception as exc:
        return {
            "status": "unknown",
            "reason": f"Could not enter the App Password name: {str(exc)[:180]}",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }

    # Google has used both "Create" and "Generate" button copy. Only these
    # positive action labels are considered; this avoids accidental deletion of
    # an existing app password listed on the same page.
    create_clicked = False
    create_deadline = time.time() + 8
    while time.time() < create_deadline:
        if click_action(["create", "generate"]):
            create_clicked = True
            break
        time.sleep(0.2)
    if not create_clicked:
        return {
            "status": "unknown",
            "reason": "App Password name was entered, but Google did not show a Create button",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }

    baseline_text = capture_page_text_snapshot()

    # Give Google's modal a moment to render the generated password.
    time.sleep(1.2)

    password_deadline = time.time() + 30
    while time.time() < password_deadline:
        app_password = extract_generated_password(baseline_text, label)
        if app_password:
            log(f"{email} — App password captured from page")
            return {
                "status": "opened",
                "reason": "App password created successfully",
                "totpCode": totp_code,
                "appPassword": app_password,
                "debugScreenshot": screenshot_b64(),
            }
        app_password = try_copy_button_password()
        if app_password:
            log(f"{email} — App password captured from copy button")
            return {
                "status": "opened",
                "reason": "App password created successfully",
                "totpCode": totp_code,
                "appPassword": app_password,
                "debugScreenshot": screenshot_b64(),
            }
        time.sleep(0.35)

    url, text = page_state()
    if any(marker in text for marker in unavailable_markers):
        return {
            "status": "2fa_required",
            "reason": "Google did not allow this account to create an App Password",
            "totpCode": totp_code,
            "debugScreenshot": screenshot_b64(),
        }
    return {
        "status": "unknown",
        "reason": "Google accepted the App Password request, but the generated password could not be read",
        "totpCode": totp_code,
        "debugScreenshot": screenshot_b64(),
    }


# ── Login flow ────────────────────────────────────────────────────────────────

def _do_login(
    driver,
    email: str,
    password: str,
    totp_code: str | None,
    totp_secret: str | None = None,
    fresh_profile: bool = False,
    login_target: str = "gmail",
) -> dict:
    from selenium.common.exceptions import TimeoutException
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys

    def page_state():
        url = driver.current_url
        debug_url(url)
        try:
            text = driver.find_element(By.TAG_NAME, "body").text.lower()
        except Exception:
            text = ""
        return url, text

    def screenshot_b64() -> str | None:
        try:
            return f"data:image/jpeg;base64,{base64.b64encode(driver.get_screenshot_as_png()).decode()}"
        except Exception:
            return None

    def get_hostname(url: str) -> str:
        """Return the actual hostname from the URL (not query string)."""
        try:
            from urllib.parse import urlparse
            return urlparse(url).hostname or ""
        except Exception:
            return ""

    def is_mobile_gmail_url(url: str) -> bool:
        """Return whether this is Gmail's mobile HTML mailbox route."""
        try:
            from urllib.parse import urlparse
            parsed = urlparse(url)
            host = parsed.hostname or ""
            return (
                (host == "mail.google.com" or host.endswith(".mail.google.com"))
                and parsed.path.lower().startswith("/mail/mu")
            )
        except Exception:
            return False

    def has_mobile_gmail_mailbox_content(text: str) -> bool:
        """
        Gmail's /mail/mu route does not expose the desktop Compose selectors.
        This helper remains available for diagnostics, but the route itself is
        the definitive success signal after Google completes authentication.
        """
        low = text.lower()
        if "sign in" in low or "create an account" in low:
            return False
        return any(marker in low for marker in (
            "inbox", "compose", "starred", "sent", "drafts",
        ))

    def classify(
        url: str,
        text: str,
        final_screenshot: str | None = None,
        allow_logout: bool = True,
        final_only: bool = False,
    ) -> dict | None:
        if "challenge/recaptcha" in url.lower():
            return {
                "status": "unknown",
                "reason": "Google presented a reCAPTCHA challenge",
                "totpCode": totp_code,
                "debugScreenshot": final_screenshot or screenshot_b64(),
            }

        # App Password mode: success is the App Passwords page, not Gmail inbox.
        if login_target == "app_password" and is_app_passwords_page(url, text):
            if any(marker in text for marker in APP_PASSWORD_UNAVAILABLE_MARKERS):
                return {
                    "status": "2fa_required",
                    "reason": "App Passwords are unavailable for this Google account (2-Step Verification, Advanced Protection, or Workspace policy)",
                    "totpCode": totp_code,
                    "debugScreenshot": final_screenshot or screenshot_b64(),
                }
            shot = final_screenshot or screenshot_b64()
            return {
                "status": "opened",
                "reason": "App Passwords page opened successfully ✅",
                "totpCode": totp_code,
                "debugScreenshot": shot,
            }

        host = get_hostname(url)
        # Must literally BE at mail.google.com — not just have it in a ?continue= param
        at_mailbox = host == "mail.google.com" or host.endswith(".mail.google.com")
        is_mobile_mailbox = is_mobile_gmail_url(url)

        has_compose = False
        if at_mailbox and not is_mobile_mailbox:
            try:
                has_compose = len(driver.find_elements(By.CSS_SELECTOR,
                    '[gh="cm"],[data-tooltip="Compose"],[aria-label="Compose"]')) > 0
            except Exception:
                pass

        has_inbox_text = False
        if at_mailbox:
            has_inbox_text = (
                "compose" in text
                or ("inbox" in text and "sign in" not in text and "create an account" not in text)
                or ("primary" in text and at_mailbox)
            )

        # /mail/mu is Gmail's authenticated mobile mailbox route. It can arrive
        # before Inbox text has painted, so do not wait for those DOM markers
        # after TOTP — capture the browser exactly as this successful URL lands.
        if at_mailbox and (is_mobile_mailbox or has_compose or has_inbox_text):
            if login_target == "app_password":
                return None
            shot = final_screenshot or screenshot_b64()
            # ── Logout only on fresh_profile=True (profile gets wiped anyway) ──────
            # When fresh_profile=False we keep the session alive so Google sees a
            # returning known device on the next check — immediate login+logout on a
            # "new" device every run is what triggers account flags after 2-3 days.
            if fresh_profile and allow_logout:
                try:
                    log("Mailbox opened — logging out (fresh profile mode)")
                    driver.get("https://accounts.google.com/Logout?continue=https://mail.google.com")
                    rand_sleep(700, 1200)
                    log("Logout complete")
                except Exception as _le:
                    log(f"Logout warning (non-fatal): {_le}")
            elif not allow_logout:
                log("Mailbox opened — final post-password classification complete")
            else:
                log("Mailbox opened — keeping session (same-device mode, no logout)")
            return {
                "status": "opened",
                "reason": "Mailbox opened successfully ✅",
                "totpCode": totp_code,
                "debugScreenshot": shot,
            }

        # ── "Verify that it's you — Google Authenticator" fallback ───────────
        # URL: accounts.google.com/v3/signin/TL=... (not standard challenge/ format)
        # This is the TOTP *input* page (code entry field visible), NOT the method
        # selection page (challenge/dp, challenge/selection).
        # "challenge" NOT in url ensures we never trigger on v3/signin/challenge/dp.
        # Google showed this page AFTER accepting the password → password is correct.
        # The TOTP entry path (Step 4 / _on_totp_url) should have handled this already,
        # but if it falls through here attempt to enter the TOTP, reach the inbox,
        # then logout cleanly before returning opened.
        _low = text.lower()
        # A Google Prompt device-approval page can use the same broad v3/signin
        # URL family as Authenticator. Never attempt TOTP entry from it: the
        # post-password state machine owns this route and must click
        # "Try another way" before a method can be selected.
        _device_prompt_text = [
            "check your phone",
            "check the phone",
            "tap yes",
            "google sent a notification",
            "sent a notification to",
            "notification was sent",
            "approve sign-in",
            "approve the sign-in",
            "is it you trying to sign in",
            "open your google app",
            "use your phone to sign in",
            "confirm on your phone",
        ]
        if any(x in _low for x in _device_prompt_text):
            log(f"{email} — Device approval page seen in fallback classifier; not attempting TOTP")
            return {
                "status": "verification_required",
                "reason": "Google is requesting device approval",
                "totpCode": totp_code,
                "debugScreenshot": screenshot_b64(),
            }
        # ── "This browser or app may not be secure" ──────────────────────────
        # Google blocks when it detects automation signals (UA-CH mismatch, etc.)
        # Clear the persistent profile so next attempt gets a fresh device identity.
        if (
            "couldn't sign you in" in text
            or "not be secure" in text
            or "browser or app may not" in text
            or "signin/blocked" in url
            or ("blocked" in url and "accounts.google.com" in url)
        ):
            shot = screenshot_b64()
            # Wipe the persistent profile — it may be tainted / flagged by Google
            try:
                import shutil
                _safe = email.replace("@", "_at_").replace(".", "_")
                _prof = os.path.join(tempfile.gettempdir(), "gmail_checker_profiles", _safe)
                if os.path.exists(_prof):
                    shutil.rmtree(_prof, ignore_errors=True)
                    log(f"Wiped stale Chrome profile: {_prof}")
            except Exception as _pe:
                log(f"Profile wipe warning: {_pe}")
            return {
                "status": "verification_required",
                "reason": (
                    "Google blocked this browser (automation detected). "
                    "Profile wiped — retry once to get a fresh device identity. "
                    "If persists, try a different proxy or wait 10-15 min."
                ),
                "totpCode": totp_code,
                "debugScreenshot": shot,
            }

        if any(x in text for x in [
            "couldn't find your google account", "no account found",
            "find your google account", "no google account found",
            "couldn't find an account", "email or phone number",
        ]):
            return {"status": "wrong_password", "reason": "Google account not found", "totpCode": totp_code}

        if any(x in text for x in [
            "wrong password", "didn't recognize", "password you entered",
            "incorrect password", "that password is incorrect",
            "the password you entered is incorrect",
            "the email or password you entered is incorrect",
            "password is wrong", "access was denied",
        ]) or any(x in url for x in ["WrongPassword", "wrongpassword"]):
            return {"status": "wrong_password", "reason": "Wrong password", "totpCode": totp_code}

        # ── "This might not be safe" — dismissible Google security interstitial ─
        # Appears when Google detects unusual connection (proxy extension, new IP, etc.)
        # Has a "Continue to sign in" button — NOT a hard block, can be bypassed.
        _ltext = text.lower()
        _is_might_not_safe = (
            "might not be safe" in _ltext
            or ("noticed something unusual" in _ltext and (
                "continue to sign in" in _ltext or "check the web address" in _ltext
            ))
        )
        if _is_might_not_safe:
            return {
                "status": "verification_required",
                "reason": "Google displayed a sign-in security interstitial",
                "totpCode": totp_code,
                "debugScreenshot": screenshot_b64(),
            }

        # Google can redirect an account to this account-upgrade selection page
        # immediately after accepting a TOTP code. In the browser checker this is
        # a definitive delete-list outcome, not an unresolved verification page.
        if "uplevelingstep/selection" in url.lower():
            return {
                "status": "verification_required",
                "reason": "Google redirected to uplevelingstep/selection after TOTP",
                "totpCode": totp_code,
                "debugScreenshot": final_screenshot or screenshot_b64(),
            }

        if final_only:
            return None

        # "challenge/pwd" is the normal password page — do NOT flag it as verification
        # "challenge/dp"  is the device-protection / 2FA selection page — handle separately
        # "challenge/totp" / "challenge/ipp" are TOTP pages — handle separately
        _2fa_urls = ("challenge/dp", "challenge/totp", "challenge/ipp",
                     "challenge/selection", "challenge/sk")
        is_real_challenge = (
            (
                "challenge" in url
                and "challenge/pwd" not in url
                and not any(x in url for x in _2fa_urls)
            )
            or "InterstitialConfirmation" in url
            or ("verify" in url and "mail" not in url and "challenge/pwd" not in url)
        )
        # uplevelingstep = Google account upgrade prompt (not a real security block)
        is_uplevel = "uplevelingstep" in url
        if not is_uplevel and (any(x in text for x in [
            "verify your identity", "verify it's you", "choose a way to verify",
            "confirm it's you", "unusual activity", "suspicious activity",
            "protect your account"
        ]) or is_real_challenge):
            shot = screenshot_b64()
            return {
                "status": "verification_required",
                "reason": "Google is asking for phone/device verification",
                "totpCode": totp_code,
                "debugScreenshot": shot,
            }

        return None

    def wait_for_any(selectors: list[str], timeout: int = 12) -> object | None:
        """Wait for any of the CSS selectors and return the first visible element."""
        deadline = time.time() + timeout
        while time.time() < deadline:
            for sel in selectors:
                try:
                    el = driver.find_element(By.CSS_SELECTOR, sel)
                    if el.is_displayed():
                        return el
                except Exception:
                    pass
            time.sleep(0.15)
        return None

    # ── Step 1: Navigate to sign-in entry point ─────────────────────────────
    debug_step("Google")
    try:
        driver.get("https://www.google.com/")
        rand_sleep(1200, 2200)
    except Exception:
        pass
    if login_target == "app_password":
        log(f"{email} — Step 1: opening myaccount.google.com/apppasswords (sign-in then App Passwords)")
        _entry_url = APP_PASSWORD_URL
    else:
        log(f"{email} — Step 1: navigating to Gmail sign-in page")
        _entry_url = (
            "https://accounts.google.com/v3/signin/identifier"
            "?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F"
            "&service=mail&flowName=GlifWebSignIn&flowEntry=ServiceLogin"
        )
    try:
        driver.get(_entry_url)
    except TimeoutException:
        # With eager navigation this only happens when the proxy stalls after
        # the page starts. The identifier field may already be usable, so let
        # the existing element wait determine whether sign-in can continue.
        log(f"{email} — Sign-in navigation reached 30s load limit; checking rendered form")
    except Exception as e:
        return {"status": "unknown", "reason": f"Navigation failed: {str(e)[:200]}", "totpCode": totp_code}
    rand_sleep(600, 1000)

    url, text = page_state()
    log(f"{email} — After nav: {url[:70]}")

    if "signin/rejected" in url:
        shot = screenshot_b64()
        return {
            "status": "verification_required",
            "reason": "Google rejected sign-in (automation detected). Auto-retrying with fresh proxy session + device.",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    # Already-authenticated session in persistent profile — skip credential entry
    # Do NOT fall through to Steps 2-4 (no email field on these pages)
    if "signin/continue" in url or "accounts.google.com/o/oauth2/auth" in url:
        if login_target == "app_password":
            log(f"{email} — Session still active (signin/continue), navigating to App Passwords directly")
            _shortcut_destination = APP_PASSWORD_URL
            _shortcut_success = is_app_passwords_page
        else:
            log(f"{email} — Session still active (signin/continue), navigating to Gmail directly")
            _shortcut_destination = "https://mail.google.com/mail/u/0/#inbox"
            _shortcut_success = lambda u, t: "mail.google.com" in get_hostname(u)
        try:
            driver.get(_shortcut_destination)
            rand_sleep(2500, 3500)
        except Exception:
            pass
        # Mini interstitial loop — dismiss recovery/uplevelingstep pages then land on target
        _uplevel_hits = 0
        for _si in range(8):
            url, text = page_state()
            log(f"{email} — [shortcut loop {_si}] {url[:70]}")
            if _shortcut_success(url, text):
                break
            result = classify(url, text)
            if result:
                return result
            _host = get_hostname(url)
            if "uplevelingstep" in url:
                _uplevel_hits += 1
                if _uplevel_hits == 1:
                    # Try "Not now" / "Skip" on any element including plain <a>
                    try:
                        driver.execute_script("""
                            var skip_texts=['not now','skip','later','no thanks','dismiss','cancel'];
                            var els=Array.from(document.querySelectorAll('button,a,[role="button"],[role="link"]'));
                            for(var t of skip_texts){
                                var f=els.find(b=>b.innerText&&b.innerText.trim().toLowerCase()===t);
                                if(f){f.click();return;}
                            }
                            // partial match
                            for(var t of skip_texts){
                                var f=els.find(b=>b.innerText&&b.innerText.trim().toLowerCase().indexOf(t)===0);
                                if(f){f.click();return;}
                            }
                        """)
                    except Exception:
                        pass
                elif _uplevel_hits == 2 and login_target != "app_password":
                    # Try Gmail HTML version (browser-check mode only)
                    try:
                        driver.get("https://mail.google.com/mail/h/?zy=e")
                        rand_sleep(2000, 3000)
                        _hu = driver.current_url
                        if "mail.google.com" in get_hostname(_hu) and "uplevelingstep" not in _hu:
                            break  # HTML Gmail loaded — continue to classify below
                    except Exception:
                        pass
                else:
                    # uplevelingstep persists after multiple dismiss attempts →
                    # mandatory phone/QR verification that cannot be bypassed automatically
                    log(f"{email} — shortcut: uplevelingstep persists → verification_required")
                    shot = screenshot_b64()
                    return {
                        "status": "verification_required",
                        "reason": "Google requires phone or device verification to continue (cannot bypass automatically)",
                        "totpCode": totp_code,
                        "debugScreenshot": shot,
                    }
            elif "gds.google.com" in _host:
                try:
                    driver.execute_script("""
                        var skip_texts=['not now','skip','later','no thanks','dismiss','cancel'];
                        var btns=Array.from(document.querySelectorAll('button,a[role="button"]'));
                        for(var t of skip_texts){
                            var f=btns.find(b=>b.innerText&&b.innerText.trim().toLowerCase()===t);
                            if(f){f.click();return;}
                        }
                        if(btns.length>=2)btns[btns.length-2].click();
                    """)
                except Exception:
                    pass
            elif "signin/continue" in url:
                try:
                    driver.get(_shortcut_destination)
                except Exception:
                    pass
            else:
                try:
                    driver.execute_script("""
                        var btn=document.querySelector('button[type="submit"],#confirm,button');
                        if(btn)btn.click();
                    """)
                except Exception:
                    pass
            rand_sleep(2000, 3000)
        url, text = page_state()
        result = classify(url, text)
        if result and not should_force_credential_login(login_target, url, text):
            return result
        shot = screenshot_b64()
        _fail_reason = (
            "Session active but App Passwords page not reached after interstitials"
            if login_target == "app_password"
            else "Session active but Gmail not reached after interstitials"
        )
        return {
            "status": "unknown",
            "reason": f"{_fail_reason}: {url[:80]}",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    result = classify(url, text)
    if result and not should_force_credential_login(login_target, url, text):
        return result

    EMAIL_SELECTORS = [
        "#identifierId",
        'input[type="email"]',
        'input[name="identifier"]',
        'input[autocomplete="username"]',
        'input[name="Email"]',
    ]

    # ── Step 2: Enter email ───────────────────────────────────────────────────
    debug_step("Email")
    log(f"{email} — Step 2: typing email")
    email_field = wait_for_any(EMAIL_SELECTORS, timeout=8)

    if not email_field:
        url, text = page_state()
        result = classify(url, text)
        if result:
            return result
        shot = screenshot_b64()
        return {
            "status": "unknown",
            "reason": f"Email field not found. URL: {url[:80]}",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    # click with stale-element retry (proxy extension can cause brief page reload)
    for _attempt in range(3):
        try:
            touch_click(driver, email_field)   # TouchEvent — real phone fires touch not mouse
            break
        except Exception:
            rand_sleep(200, 400)
            email_field = wait_for_any(EMAIL_SELECTORS, timeout=6) or email_field

    rand_sleep(80, 160)
    if not reliable_type(driver, email_field, email):
        log(f"{email} — reliable_type could not confirm email field value; continuing")
    rand_sleep(350, 750)
    # Click the "Next" button via touch — more human than Keys.ENTER (detectable as Selenium)
    _email_next = wait_for_any([
        '#identifierNext button', '#identifierNext', '[jsname="LgbsSe"]',
        'button[type="button"]', 'div[role="button"]',
    ], timeout=4)
    if _email_next:
        try:
            touch_click(driver, _email_next)   # TouchEvent tap on Next
        except Exception:
            email_field.send_keys(Keys.ENTER)
    else:
        email_field.send_keys(Keys.ENTER)

    # Wait for URL to advance past the email page (proxy latency can be 2-4s).
    # Poll until URL changes or timeout — more reliable than a fixed sleep.
    _pre_email_url = driver.current_url
    _nav_deadline = time.time() + 8
    while time.time() < _nav_deadline:
        try:
            _cur = driver.current_url
            if _cur != _pre_email_url and "signin/identifier" not in _cur:
                break
        except Exception:
            pass
        time.sleep(0.25)
    rand_sleep(300, 600)  # small extra settle after URL change

    url, text = page_state()
    log(f"{email} — After email submit: {url[:70]}")

    # ── Identifier-page stall fix (Session 8) ────────────────────────────────
    # If Google never navigated past the email page, the proxy IP was detected
    # at the email step (silent CAPTCHA or block). Falls to unknown otherwise.
    # Classify as verification_required so auto-retry fires with a fresh proxy IP.
    if ("signin/identifier" in url) and "challenge" not in url and "mail.google.com" not in url:
        shot = screenshot_b64()
        log(f"{email} — Identifier stall: page did not advance past email field (automation detected at email step)")
        return {
            "status": "verification_required",
            "reason": "automation detected at email step — page did not advance past email field. Auto-retrying with fresh proxy IP.",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    if "signin/rejected" in url:
        shot = screenshot_b64()
        return {
            "status": "verification_required",
            "reason": "Google rejected sign-in (automation detected). Auto-retrying with fresh proxy session + device.",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    # uplevelingstep after email = stale session cookies — dismiss and continue
    if "uplevelingstep" in url:
        log(f"{email} — uplevelingstep after email submit, dismissing and continuing")
        for _ui in range(4):
            try:
                driver.execute_script("""
                    var skip_texts=['not now','skip','later','no thanks','dismiss','cancel'];
                    var btns=Array.from(document.querySelectorAll('button,a[role="button"]'));
                    for(var t of skip_texts){
                        var f=btns.find(b=>b.innerText&&b.innerText.trim().toLowerCase()===t);
                        if(f){f.click();return 'clicked:'+t;}
                    }
                    if(btns.length>=2)btns[btns.length-2].click();
                """)
            except Exception:
                pass
            rand_sleep(700, 1200)
            url, text = page_state()
            if "uplevelingstep" not in url:
                break

    result = classify(url, text)
    if result:
        return result

    PW_SELECTORS = [
        'input[name="Passwd"]',
        'input[type="password"]:not([name="hiddenPassword"])',
        'input[name="password"]',
        '#password input',
    ]

    # ── Step 3: Enter password ────────────────────────────────────────────────
    debug_step("Password")
    log(f"{email} — Step 3: typing password")
    pw_field = wait_for_any(PW_SELECTORS, timeout=8)

    if not pw_field:
        url, text = page_state()
        result = classify(url, text)
        if result:
            return result
        shot = screenshot_b64()
        return {
            "status": "unknown",
            "reason": f"Password field not found. URL: {url[:80]}",
            "totpCode": totp_code,
            "debugScreenshot": shot,
        }

    touch_click(driver, pw_field)    # TouchEvent — real phone fires touch not mouse
    rand_sleep(80, 160)
    if not reliable_type(driver, pw_field, password):
        log(f"{email} — reliable_type could not confirm password field value; continuing")
    rand_sleep(350, 700)
    # Click the "Next" button via touch — more human than Keys.ENTER (detectable as Selenium)
    _pw_next = wait_for_any([
        '#passwordNext button', '#passwordNext', '[jsname="LgbsSe"]',
        'button[type="button"]', 'div[role="button"]',
    ], timeout=4)
    if _pw_next:
        try:
            touch_click(driver, _pw_next)    # TouchEvent tap on Next
        except Exception:
            pw_field.send_keys(Keys.ENTER)
    else:
        pw_field.send_keys(Keys.ENTER)

    # Wait for URL to advance past the password page (proxy latency can be 2-4s).
    # Polling is more reliable than a fixed sleep — catches fast AND slow responses.
    _pre_pwd_url = driver.current_url
    _nav_deadline = time.time() + 10
    while time.time() < _nav_deadline:
        try:
            _cur = driver.current_url
            if _cur != _pre_pwd_url and "challenge/pwd" not in _cur:
                break
        except Exception:
            pass
        time.sleep(0.25)
    rand_sleep(300, 600)  # extra settle after URL change

    # Broad TOTP input selectors — covers all known Google Authenticator input variants.
    TOTP_SELECTORS = [
        'input[name="totpPin"]', 'input[name="Pin"]', 'input[id="totpPin"]',
        'input[autocomplete="one-time-code"]', 'input[type="tel"]',
        'input[aria-label*="code"]', 'input[aria-label*="Code"]',
        'input[placeholder*="code"]', 'input[placeholder*="Code"]',
        'input[type="number"]', 'input[type="text"]',
    ]

    def _has_visible_totp_input() -> bool:
        """
        Return whether the current document has a visible verification-code
        input. This must be checked before any challenge-method classification:
        Google's TOTP form can include the same Authenticator wording as its
        method-selection card.
        """
        try:
            return bool(driver.execute_script("""
                function visible(el) {
                    if (!el) return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && style.opacity !== '0' && rect.width > 0 && rect.height > 0;
                }
                var url = window.location.href.toLowerCase();
                var bodyText = ((document.body && document.body.innerText) || '').toLowerCase();
                var codePage = url.indexOf('challenge/totp') !== -1
                    || url.indexOf('challenge/ipp') !== -1
                    || bodyText.indexOf('verification code') !== -1
                    || bodyText.indexOf('enter code') !== -1
                    || bodyText.indexOf('one-time code') !== -1;
                if (!codePage) return false;

                return Array.from(document.querySelectorAll('input')).some(function(input) {
                    if (!visible(input) || input.disabled || input.getAttribute('aria-disabled') === 'true') {
                        return false;
                    }
                    var type = (input.getAttribute('type') || 'text').toLowerCase();
                    if (['text', 'tel', 'number'].indexOf(type) === -1) return false;
                    var description = [
                        input.name, input.id, input.getAttribute('aria-label'),
                        input.getAttribute('placeholder'), input.autocomplete
                    ].join(' ').toLowerCase();
                    return url.indexOf('challenge/totp') !== -1
                        || url.indexOf('challenge/ipp') !== -1
                        || /code|pin|verification|one.time/.test(description);
                });
            """))
        except Exception as _totp_input_error:
            log(f"{email} — TOTP input visibility inspection failed: {_totp_input_error}")
            return False

    def _inspect_challenge_methods() -> dict:
        """
        Inspect Google's rendered challenge choices and distinguish a method that
        merely appears in page text from one the user can currently select.

        Google may leave an unavailable "Tap Yes" choice visible alongside an
        available Authenticator choice. Availability must therefore be evaluated
        for each option instead of treating the page-wide error message as a
        block for every method.
        """
        empty = {
            "authenticatorPresent": False,
            "authenticatorSelectable": False,
            "anySelectableMethod": False,
            "devicePresent": False,
            "selectableDeviceMethod": False,
            "selectableNonDeviceMethod": False,
            "explicitBlock": False,
        }
        try:
            observed = driver.execute_script("""
                var unavailablePhrases = [
                    'unavailable because', 'unavailable due to', 'not available',
                    'try again later', 'too many attempts', 'too many tries',
                    'temporarily unavailable', 'cannot use this method right now'
                ];

                function textOf(el) {
                    return ((el && (el.innerText || el.textContent)) || '')
                        .replace(/\\s+/g, ' ').trim().toLowerCase();
                }

                function isVisible(el) {
                    if (!el) return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && style.opacity !== '0' && rect.width > 0 && rect.height > 0;
                }

                function isDisabled(el) {
                    if (!el) return true;
                    if (el.disabled === true || el.getAttribute('aria-disabled') === 'true'
                        || el.getAttribute('data-disabled') === 'true') return true;
                    var disabledAncestor = el.closest(
                        '[disabled], [aria-disabled="true"], [data-disabled="true"]');
                    if (disabledAncestor) return true;
                    var classNames = String(el.className || '').toLowerCase();
                    return /(^|[\\s_-])(disabled|unavailable)([\\s_-]|$)/.test(classNames);
                }

                function hasUnavailableMessage(el) {
                    // Scope the message lookup to the method itself or its
                    // nearest method card. Do not walk to the whole dialog:
                    // a disabled Tap Yes card can coexist with an available
                    // Authenticator card in that same dialog.
                    var card = el.closest(
                        '[data-challengetype], [role="listitem"], li, [role="button"]'
                    );
                    var content = textOf(card || el);
                    return unavailablePhrases.some(function(phrase) {
                        return content.indexOf(phrase) !== -1;
                    });
                }

                function looksLikeMethod(el) {
                    var content = textOf(el);
                    return Boolean(content) && (
                        el.hasAttribute('data-challengetype')
                        || content.indexOf('get a verification code') !== -1
                        || content.indexOf('google authenticator') !== -1
                        || content.indexOf('authenticator app') !== -1
                        || content.indexOf('tap yes') !== -1
                        || content.indexOf('check your phone') !== -1
                    );
                }

                var candidates = Array.from(document.querySelectorAll(
                    '[data-challengetype], [role="button"], [role="listitem"], li, button, a'
                )).filter(looksLikeMethod);
                var authCandidates = candidates.filter(function(el) {
                    var content = textOf(el);
                    return el.getAttribute('data-challengetype') === '6'
                        || content.indexOf('google authenticator') !== -1
                        || content.indexOf('authenticator app') !== -1;
                });
                var deviceCandidates = candidates.filter(function(el) {
                    var content = textOf(el);
                    return content.indexOf('tap yes') !== -1
                        || content.indexOf('check your phone') !== -1
                        || content.indexOf('check the phone') !== -1
                        || content.indexOf('approve sign-in') !== -1
                        || content.indexOf('approve the sign-in') !== -1;
                });
                var selectable = candidates.filter(function(el) {
                    return isVisible(el) && !isDisabled(el) && !hasUnavailableMessage(el);
                });
                var authSelectable = authCandidates.some(function(el) {
                    return isVisible(el) && !isDisabled(el) && !hasUnavailableMessage(el);
                });
                var deviceSelectable = deviceCandidates.some(function(el) {
                    return isVisible(el) && !isDisabled(el) && !hasUnavailableMessage(el);
                });
                var nonDeviceSelectable = selectable.some(function(el) {
                    return deviceCandidates.indexOf(el) === -1;
                });
                var bodyText = textOf(document.body);
                var explicitBlock = unavailablePhrases.some(function(phrase) {
                    return bodyText.indexOf(phrase) !== -1;
                }) && selectable.length === 0;

                return {
                    authenticatorPresent: authCandidates.length > 0,
                    authenticatorSelectable: authSelectable,
                    anySelectableMethod: selectable.length > 0,
                    devicePresent: deviceCandidates.length > 0,
                    selectableDeviceMethod: deviceSelectable,
                    selectableNonDeviceMethod: nonDeviceSelectable,
                    explicitBlock: explicitBlock
                };
            """)
            if isinstance(observed, dict):
                empty.update({
                    key: bool(observed.get(key))
                    for key in empty
                })
        except Exception as _method_inspect_error:
            log(f"{email} — Challenge method availability inspection failed: {_method_inspect_error}")
        return empty

    def _click_try_another_way() -> bool:
        """Click 'Try another way'. Returns True if a button was found and clicked."""
        try:
            return bool(driver.execute_script("""
                var els = Array.from(document.querySelectorAll(
                    'a, button, [role="button"], [role="link"]'));
                var kw = ['try another way', 'more options', 'use another',
                          'different way', 'try a different'];
                for (var k of kw) {
                    var found = els.find(function(el) {
                        return (el.innerText || el.textContent || '')
                               .toLowerCase().indexOf(k) !== -1;
                    });
                    if (found) { found.click(); return true; }
                }
                return false;
            """))
        except Exception as _e:
            log(f"{email} — Try another way click error: {_e}")
            return False

    def _click_authenticator_option() -> bool:
        """
        Click the visible Google Authenticator selection card exactly once.

        Google often puts the accessible text on a nested element while the
        actual click target is its ancestor card. Resolve that card first and
        use Selenium's native click as a fallback when JavaScript click alone
        is not enough to advance the selection page.
        """
        _authenticator_card = None
        try:
            _authenticator_card = driver.execute_script("""
                function textOf(el) {
                    return ((el && (el.innerText || el.textContent)) || '')
                        .replace(/\\s+/g, ' ').trim().toLowerCase();
                }
                function isVisible(el) {
                    if (!el) return false;
                    var style = window.getComputedStyle(el);
                    var rect = el.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden'
                        && style.opacity !== '0' && rect.width > 0 && rect.height > 0;
                }
                function enabled(el) {
                    return isVisible(el)
                        && el.disabled !== true
                        && el.getAttribute('aria-disabled') !== 'true'
                        && !el.closest('[disabled], [aria-disabled="true"]');
                }
                // Google assigns challenge type 6 to the Authenticator method.
                // This is reliable even when its displayed sentence is split
                // across multiple nested spans.
                var byChallengeType = Array.from(document.querySelectorAll(
                    '[data-challengetype="6"]'
                )).find(enabled);
                if (byChallengeType) return byChallengeType;

                var nodes = Array.from(document.querySelectorAll(
                    '[data-challengetype], [role="button"], [role="listitem"], '
                    + 'button, a, li, div'
                ));
                var textMatch = nodes.find(function(el) {
                    var content = textOf(el);
                    return enabled(el) && (
                        content.indexOf('get a verification code from the') !== -1
                        || content.indexOf('google authenticator') !== -1
                        || content.indexOf('authenticator app') !== -1
                    );
                });
                if (!textMatch) return null;

                var card = textMatch.closest(
                    '[data-challengetype], [role="button"], [role="listitem"], '
                    + 'button, a, li'
                ) || textMatch;
                return enabled(card) ? card : null;
            """)
        except Exception as _e:
            log(f"{email} — Authenticator option click error: {_e}")
            return False
        if not _authenticator_card:
            try:
                _selection_diagnostics = driver.execute_script("""
                    return Array.from(document.querySelectorAll(
                        '[data-challengetype], [role="button"], [role="listitem"], button, a'
                    )).map(function(el) {
                        return {
                            challengeType: el.getAttribute('data-challengetype'),
                            role: el.getAttribute('role'),
                            text: ((el.innerText || el.textContent || '') + '')
                                .replace(/\\s+/g, ' ').trim().slice(0, 180)
                        };
                    }).filter(function(item) { return item.text; }).slice(0, 30);
                """)
                log(
                    f"{email} — Google Authenticator selection card was not found; "
                    f"candidates={json.dumps(_selection_diagnostics, ensure_ascii=False)}"
                )
            except Exception:
                log(f"{email} — Google Authenticator selection card was not found")
            return False
        try:
            driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", _authenticator_card)
            touch_click(driver, _authenticator_card)
            log(f"{email} — Google Authenticator selection card clicked")
            return True
        except Exception as _touch_error:
            try:
                _authenticator_card.click()
                log(f"{email} — Google Authenticator selection card clicked with Selenium fallback")
                return True
            except Exception as _native_error:
                log(
                    f"{email} — Authenticator card click failed: "
                    f"touch={_touch_error}; native={_native_error}"
                )
                return False

    def _wait_for_authenticator_option(timeout: int = 12) -> bool:
        """
        Wait for the Authenticator card to finish rendering after the selection
        URL appears. Google updates the URL before asynchronously mounting its
        methods, so an immediate click lookup races the DOM.
        """
        _deadline = min(time.time() + timeout, _login_deadline)
        while time.time() < _deadline:
            try:
                _has_card = bool(driver.execute_script("""
                    function visible(el) {
                        if (!el) return false;
                        var style = window.getComputedStyle(el);
                        var rect = el.getBoundingClientRect();
                        return style.display !== 'none' && style.visibility !== 'hidden'
                            && style.opacity !== '0' && rect.width > 0 && rect.height > 0;
                    }
                    return Array.from(document.querySelectorAll(
                        '[data-challengetype="6"], [data-challengetype], '
                        + '[role="button"], [role="listitem"], button, a, div'
                    )).some(function(el) {
                        var text = ((el.innerText || el.textContent || '') + '')
                            .replace(/\\s+/g, ' ').trim().toLowerCase();
                        return visible(el) && (
                            el.getAttribute('data-challengetype') === '6'
                            || text.indexOf('get a verification code from the') !== -1
                            || text.indexOf('google authenticator') !== -1
                            || text.indexOf('authenticator app') !== -1
                        );
                    });
                """))
                if _has_card:
                    return True
            except Exception as _render_wait_error:
                log(f"{email} — Authenticator render wait inspection failed: {_render_wait_error}")
                break
            time.sleep(0.25)
        return False

    def _enter_fresh_totp(attempt_label: str = "") -> bool:
        """
        Generate a completely fresh TOTP code (waiting for a clean window if the
        current one is ending), find the input field, and submit it.
        Updates the outer totp_code variable via nonlocal.
        Returns True if the code was successfully typed and submitted.
        """
        nonlocal totp_code
        if not totp_secret:
            log(f"{email} — No TOTP secret available ({attempt_label})")
            return False
        fresh = generate_totp(totp_secret)
        if not fresh:
            log(f"{email} — TOTP generation failed ({attempt_label})")
            return False
        secs_left = 30 - (int(time.time()) % 30)
        if fresh == totp_code or secs_left <= 4:
            log(f"{email} — TOTP window ending in {secs_left}s — waiting for next window ({attempt_label})")
            time.sleep(secs_left + 1)
            fresh = generate_totp(totp_secret)
        totp_code = fresh
        secs_remaining = 30 - (int(time.time()) % 30)
        log(f"{email} — TOTP {attempt_label}: code={fresh}, {secs_remaining}s left in window")
        tf = wait_for_any(TOTP_SELECTORS, timeout=12)
        if tf is None:
            log(f"{email} — TOTP field not found on page ({attempt_label})")
            return False
        try:
            touch_click(driver, tf)
            rand_sleep(60, 120)
            tf.clear()
            rand_sleep(40, 80)
            reliable_type(driver, tf, fresh)
            rand_sleep(250, 450)
            _next_clicked = False
            try:
                _next_clicked = bool(driver.execute_script("""
                    function visible(el) {
                        if (!el) return false;
                        var style = window.getComputedStyle(el);
                        var rect = el.getBoundingClientRect();
                        return style.display !== 'none' && style.visibility !== 'hidden'
                            && style.opacity !== '0' && rect.width > 0 && rect.height > 0;
                    }
                    var candidates = Array.from(document.querySelectorAll(
                        'button, [role="button"], input[type="submit"]'
                    ));
                    var next = candidates.find(function(el) {
                        var label = (
                            el.innerText || el.value || el.textContent
                            || el.getAttribute('aria-label') || ''
                        ).trim().toLowerCase();
                        return visible(el)
                            && !el.disabled
                            && el.getAttribute('aria-disabled') !== 'true'
                            && label === 'next';
                    });
                    if (!next) return false;
                    next.click();
                    return true;
                """))
            except Exception as _next_error:
                log(f"{email} — TOTP Next click error ({attempt_label}): {_next_error}")

            if not _next_clicked:
                # Older Google variants submit on Enter with no explicit Next
                # control. The reported standard flow has a Next button, which
                # is always clicked above before this compatibility fallback.
                tf.send_keys(Keys.ENTER)
                log(f"{email} — TOTP submitted with Enter fallback ({attempt_label})")
            else:
                log(f"{email} — TOTP submitted with Next ({attempt_label})")
            return True
        except Exception as _te:
            log(f"{email} — TOTP entry error ({attempt_label}): {_te}")
            return False

    # ── Step 4: the only post-password login flow ─────────────────────────────
    # This is intentionally a URL-only, one-way state machine:
    # /challenge/dp -> /challenge/selection -> /challenge/totp -> final page.
    # Once the TOTP URL is left, no Google challenge action may run again.
    debug_step("TOTP")
    _login_deadline = time.time() + 180
    _max_totp_attempts = 3
    _tried_another_way = False
    _clicked_authenticator = False
    _totp_attempt = 0

    def _is_totp_challenge_url(candidate_url: str) -> bool:
        return "/challenge/totp" in candidate_url.lower()

    def _has_totp_rejection_message(page_text: str) -> bool:
        """Return whether Google has visibly rejected the submitted TOTP code."""
        rejection_markers = (
            "wrong code",
            "incorrect code",
            "invalid code",
            "couldn't verify",
            "could not verify",
            "try again",
            "something went wrong",
        )
        return any(marker in page_text.lower() for marker in rejection_markers)

    def _wait_for_url_change(previous_url: str, timeout: int = 20) -> tuple[str, str]:
        _deadline = min(time.time() + timeout, _login_deadline)
        while time.time() < _deadline:
            _url, _text = page_state()
            if _url != previous_url:
                return _url, _text
            time.sleep(0.25)
        return page_state()

    def _wait_for_signin_continue_redirect(
        current_url: str, current_text: str, timeout: int = 25
    ) -> tuple[str, str]:
        """
        Google briefly uses /signin/continue after accepting a valid TOTP. That
        URL is a redirect in progress, not an authentication outcome, so never
        return a result until it resolves or its explicit timeout expires.
        """
        if "accounts.google.com/signin/continue" not in current_url.lower():
            return current_url, current_text

        log(f"{email} — TOTP accepted; waiting for Google sign-in redirect to finish")
        _deadline = min(time.time() + timeout, _login_deadline)
        while time.time() < _deadline:
            _next_url, _next_text = page_state()
            if "accounts.google.com/signin/continue" not in _next_url.lower():
                return _next_url, _next_text
            time.sleep(0.25)
        return page_state()

    # Priority-ordered dismiss labels for gds.google.com "complete your
    # profile" nag cards (recovery phone/email, home address, etc.). Matching
    # is substring-based (see _click_optional_page_action) so wording
    # variants like "Skip for now" still match the plain "skip" entry — but
    # every entry here is a distinctive multi-character phrase so it can't
    # accidentally match unrelated page text (e.g. bare "no" would match
    # "Norway"). Generic "continue"/"next" are last-resort since some skip
    # flows funnel through a "Continue without adding" style button.
    _OPTIONAL_CARD_SKIP_LABELS = [
        "skip for now", "skip", "not now", "no thanks", "not right now",
        "maybe later", "remind me later", "i'll do this later",
        "do this later", "cancel", "dismiss", "later",
        "continue without", "not interested", "continue", "next",
    ]

    _SHADOW_AWARE_COLLECT_JS = """
        // Google's account UI wraps many buttons in Web Components (Material
        // Design custom elements) whose markup lives in a shadow root.
        // document.querySelectorAll alone can't see inside those — walk
        // every element and recurse into any shadowRoot so controls are
        // found either way.
        function collectClickable(root, out) {
            var nodes = root.querySelectorAll(
                'button, a, [role="button"], [role="link"], ' +
                'input[type="submit"], input[type="button"]'
            );
            for (var i = 0; i < nodes.length; i++) out.push(nodes[i]);
            var all = root.querySelectorAll('*');
            for (var i = 0; i < all.length; i++) {
                if (all[i].shadowRoot) collectClickable(all[i].shadowRoot, out);
            }
        }
    """

    def _click_optional_page_action(labels: list[str]) -> bool:
        try:
            return bool(driver.execute_script(_SHADOW_AWARE_COLLECT_JS + """
                var labels = arguments[0];

                function labelFor(el) {
                    return (el.innerText || el.value || el.textContent
                        || el.getAttribute('aria-label') || '').trim().toLowerCase();
                }

                var elements = [];
                collectClickable(document, elements);

                for (var li = 0; li < labels.length; li++) {
                    var label = labels[li];
                    for (var i = 0; i < elements.length; i++) {
                        var el = elements[i];
                        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
                        var text = labelFor(el);
                        // Guard against matching a long paragraph that merely
                        // contains the word somewhere inside it.
                        if (!text || text.length > 40) continue;
                        if (text === label || text.indexOf(label) !== -1) {
                            el.click();
                            return true;
                        }
                    }
                }
                return false;
            """, labels))
        except Exception as _optional_click_error:
            log(f"{email} — Optional Google page action failed: {_optional_click_error}")
            return False

    def _dump_clickable_labels() -> str:
        """
        Best-effort diagnostic: list visible clickable element text on the
        current page (shadow-DOM aware) so an unmatched card can be
        diagnosed from logs directly instead of guessing at another label.
        """
        try:
            _labels = driver.execute_script(_SHADOW_AWARE_COLLECT_JS + """
                var elements = [];
                collectClickable(document, elements);
                return elements.slice(0, 15).map(function(el) {
                    return (el.innerText || el.value || el.textContent
                        || el.getAttribute('aria-label') || '').trim().slice(0, 40);
                }).filter(function(t) { return t.length > 0; });
            """)
            return ", ".join(_labels) if _labels else "(no clickable text found)"
        except Exception as _dump_error:
            return f"(diagnostic capture failed: {_dump_error})"

    def _extract_gds_continue_url(url: str) -> str | None:
        """
        Every gds.google.com/web/* nag card carries a `continue` query
        param — the URL Google itself uses to resume the real sign-in flow
        once this optional step is done, skipped, or cancelled from the UI.
        Navigating straight there is far more reliable than hunting for a
        Skip/Cancel control, since it never depends on that control's exact
        wording or on whether it lives inside a shadow root.
        """
        try:
            from urllib.parse import urlsplit, parse_qs
            _query = parse_qs(urlsplit(url).query)
            for _candidate in _query.get("continue") or []:
                if _candidate.startswith("http://") or _candidate.startswith("https://"):
                    return _candidate
        except Exception:
            pass
        return None

    def _navigate_optional_gds_continue_url(
        previous_url: str, continue_url: str, card_name: str
    ) -> bool:
        """
        Start the card's built-in continue navigation without asking Selenium
        to wait for a full page load.

        `driver.get(continue_url)` did reach the mailbox in live runs, but
        ChromeDriver could report a renderer timeout while that redirect was
        still resolving. The exception then made the caller run a pointless
        Skip/Cancel fallback against an already-left card. Scheduling
        `location.replace` returns control immediately; the short URL poll
        below observes the real browser outcome instead of trusting the
        WebDriver page-load result.
        """
        log(
            f"{email} — Optional Google '{card_name}' card; "
            "starting its continue redirect"
        )
        try:
            driver.execute_script(
                """
                var target = arguments[0];
                window.setTimeout(function() {
                    window.location.replace(target);
                }, 0);
                return true;
                """,
                continue_url,
            )
        except Exception:
            # A page unload can interrupt the script response even though the
            # browser accepted the navigation. Treat the live URL below as
            # authoritative; do not surface a spurious renderer error.
            pass

        _new_url, _ = _wait_for_url_change(previous_url, timeout=9)
        if _new_url != previous_url:
            return True

        log(
            f"{email} — '{card_name}' continue redirect did not leave the "
            "card within 9s; trying its visible action"
        )
        return False

    def _skip_optional_google_cards(seen: set[str]) -> bool:
        """
        Dismiss any optional "complete your profile" nag card Google shows
        after a successful TOTP — recovery phone/email, home address, or any
        other prompt served from gds.google.com/web/* (landing excepted,
        which is a pure intermediate redirect hub, not a card itself). These
        are never a real authentication outcome, so always skip/cancel them
        to reach the actual destination as fast as possible.

        Primary strategy: navigate straight to the card's own `continue`
        URL (see _extract_gds_continue_url) — robust regardless of DOM
        structure. Falls back to clicking a Skip/Cancel/Not-now control only
        if no continue URL is present or navigating there didn't leave the
        card.

        Tracked by *exact URL* rather than card type: a card is only
        attempted once per URL (preventing an infinite loop on a truly
        stuck page), but a multi-step sequence of distinct cards (e.g.
        cardIndex=0 -> 1 -> 2) still gets a fresh attempt on each one. The
        overall deadline below is the final safety net either way.
        """
        _handled_card = False
        _deadline = min(time.time() + 25, _login_deadline)
        while time.time() < _deadline:
            _opt_url, _ = page_state()
            _opt_low = _opt_url.lower()

            # Intermediate redirect hub — wait for it to resolve to a card
            if "gds.google.com/web/landing" in _opt_low:
                log(f"{email} — gds.google.com/web/landing (intermediate); waiting to resolve")
                time.sleep(0.2)
                continue

            if "gds.google.com/web/" in _opt_low and _opt_url not in seen:
                seen.add(_opt_url)
                _card_name = (
                    _opt_low.split("gds.google.com/web/", 1)[-1].split("?", 1)[0]
                    or "card"
                )

                _continue_url = _extract_gds_continue_url(_opt_url)
                if _continue_url:
                    if _navigate_optional_gds_continue_url(
                        _opt_url, _continue_url, _card_name
                    ):
                        _handled_card = True
                        continue

                log(f"{email} — Optional Google '{_card_name}' card; clicking Skip/Cancel/Not now")
                if _click_optional_page_action(_OPTIONAL_CARD_SKIP_LABELS):
                    _handled_card = True
                    _new_url, _ = _wait_for_url_change(_opt_url, timeout=8)
                    if _new_url == _opt_url:
                        log(f"{email} — '{_card_name}' card click had no effect after 8s")
                else:
                    log(
                        f"{email} — '{_card_name}' card had no matching Skip/Cancel control "
                        f"(visible controls: {_dump_clickable_labels()})"
                    )
                continue

            # Not an optional card (or already attempted with no effect) — done
            break
        return _handled_card

    def _complete_post_password_flow(reason: str) -> dict:
        """
        Skip any optional Google cards, settle, then capture and classify
        the current page. If Google bounces back to a brand new TOTP
        challenge after briefly showing the mailbox (a step-up
        re-verification — its own challenge token, e.g. a `spreauth`
        continue URL — not a reload of the first challenge), submit
        another fresh code and re-settle instead of recording that
        challenge page as a final outcome. Bounded by the shared
        _max_totp_attempts budget, so a genuinely stuck account still
        terminates instead of looping forever.
        """
        nonlocal _totp_attempt
        _optional_pages_seen: set[str] = set()

        while True:
            # First pass — handle cards/landing before the settle
            _handled_optional_card = _skip_optional_google_cards(_optional_pages_seen)

            # After leaving TOTP, wait for Google's final route to settle before
            # recording any outcome. The screenshot and classification must describe
            # the current browser URL after redirects finish, never the first target
            # URL observed immediately after submitting the code.
            _final_url, _final_text = page_state()
            _final_url, _final_text = _wait_for_signin_continue_redirect(
                _final_url, _final_text
            )

            # /signin/continue has already been explicitly waited above. A
            # card bypass needs just a brief render settle, not the normal
            # 3–4s post-TOTP pause; this removes unnecessary delay after
            # recoveryoptions/homeaddress redirects while retaining the
            # slower safety window for every other route.
            if _handled_optional_card:
                rand_sleep(450, 750)
            else:
                rand_sleep(3000, 4000)
            _final_url, _final_text = page_state()
            _final_url, _final_text = _wait_for_signin_continue_redirect(
                _final_url, _final_text
            )

            # Second pass — settle may have brought us to a card (e.g. landing
            # resolved after the first pass). Skip again before classifying.
            _handled_optional_card = (
                _skip_optional_google_cards(_optional_pages_seen)
                or _handled_optional_card
            )

            _final_url, _final_text = page_state()

            if (
                _is_totp_challenge_url(_final_url)
                and totp_secret
                and _totp_attempt < _max_totp_attempts
            ):
                _totp_attempt += 1
                log(
                    f"{email} — Google requested another TOTP challenge after "
                    f"{reason}; submitting a fresh code (attempt {_totp_attempt})"
                )
                if not _enter_fresh_totp(f"attempt {_totp_attempt} (post-settle)"):
                    break
                _totp_wait_deadline = min(time.time() + 15, _login_deadline)
                while time.time() < _totp_wait_deadline:
                    _final_url, _final_text = page_state()
                    if not _is_totp_challenge_url(_final_url):
                        break
                    if _has_totp_rejection_message(_final_text):
                        break
                    time.sleep(0.3)
                continue

            break

        if login_target == "app_password":
            if is_app_passwords_page(_final_url, _final_text):
                log(f"{email} — Login finished on App Passwords page")
            else:
                _ready, _final_url, _final_text, _err = wait_for_app_passwords_page(
                    driver, email,
                )
                if not _ready:
                    return {
                        "status": "unknown",
                        "reason": _err or "App Passwords page did not load after login",
                        "totpCode": totp_code,
                        "debugScreenshot": screenshot_b64(),
                    }

        _final_screenshot = screenshot_b64()
        log(f"{email} — Final post-password page ({reason}): {_final_url[:120]}")
        _final_result = classify(
            _final_url,
            _final_text,
            final_screenshot=_final_screenshot,
            allow_logout=False,
            final_only=True,
        )
        if _final_result:
            _final_result["debugScreenshot"] = (
                _final_screenshot or _final_result.get("debugScreenshot")
            )
            return _final_result
        return {
            "status": "unknown",
            "reason": f"Google final authentication outcome: {reason} ({_final_url[:120]})",
            "totpCode": totp_code,
            "debugScreenshot": _final_screenshot,
        }

    while time.time() < _login_deadline:
        url, text = page_state()
        log(f"{email} — Post-password state: {url[:120]}")

        # Device prompt: one Try another way click, then wait only for a URL change.
        if "/challenge/dp" in url:
            if _tried_another_way:
                return _complete_post_password_flow(
                    "device prompt remained after one Try another way click"
                )
            _tried_another_way = True
            debug_step("Try another way")
            if not _click_try_another_way():
                return _complete_post_password_flow("'Try another way' was unavailable")
            url, text = _wait_for_url_change(url)
            if "/challenge/dp" in url:
                return _complete_post_password_flow("device prompt URL did not change")
            continue

        # Method selection: one Google Authenticator click, then wait only for TOTP.
        if "/challenge/selection" in url:
            if _clicked_authenticator:
                return _complete_post_password_flow(
                    "challenge selection reappeared after one Authenticator click"
                )
            if not totp_secret:
                return {
                    "status": "2fa_required",
                    "reason": "2FA required — add TOTP secret as 3rd field: email:password:totp_secret",
                    "totpCode": None,
                    "debugScreenshot": screenshot_b64(),
                }
            _clicked_authenticator = True
            debug_step("Authenticator")
            if not _wait_for_authenticator_option():
                return _complete_post_password_flow(
                    "Google Authenticator option did not render on the selection page"
                )
            if not _click_authenticator_option():
                return _complete_post_password_flow(
                    "Google Authenticator option was unavailable"
                )
            _totp_deadline = min(time.time() + 20, _login_deadline)
            while time.time() < _totp_deadline:
                url, text = page_state()
                if "/challenge/totp" in url:
                    break
                time.sleep(0.25)
            if "/challenge/totp" not in url:
                return _complete_post_password_flow(
                    "Google Authenticator did not reach TOTP"
                )
            continue

        # A TOTP page is never a final result. Submit a fresh code whenever it
        # is visible, retrying up to three times only if Google leaves the page
        # on the same challenge after a rejected or stalled submission.
        if _is_totp_challenge_url(url):
            if not totp_secret:
                return {
                    "status": "2fa_required",
                    "reason": "2FA required — provide TOTP secret",
                    "totpCode": None,
                    "debugScreenshot": screenshot_b64(),
                }
            if _totp_attempt >= _max_totp_attempts:
                return {
                    "status": "unknown",
                    "reason": "Google kept the TOTP challenge after 3 submitted codes",
                    "totpCode": totp_code,
                    "debugScreenshot": screenshot_b64(),
                }
            _totp_attempt += 1
            if not _enter_fresh_totp(f"attempt {_totp_attempt}"):
                return {
                    "status": "unknown",
                    "reason": "TOTP page appeared but its verification field could not be submitted",
                    "totpCode": totp_code,
                    "debugScreenshot": screenshot_b64(),
                }
            _totp_wait_deadline = min(time.time() + 15, _login_deadline)
            while time.time() < _totp_wait_deadline:
                url, text = page_state()
                if not _is_totp_challenge_url(url):
                    return _complete_post_password_flow("left TOTP challenge")
                if _has_totp_rejection_message(text):
                    log(f"{email} — Google rejected TOTP attempt {_totp_attempt}; retrying with a fresh code")
                    break
                time.sleep(0.3)
            if _totp_attempt >= _max_totp_attempts:
                return {
                    "status": "unknown",
                    "reason": "Google kept the TOTP challenge after 3 submitted codes",
                    "totpCode": totp_code,
                    "debugScreenshot": screenshot_b64(),
                }
            log(f"{email} — TOTP attempt {_totp_attempt} did not advance; retrying with a fresh code")
            continue

        # Direct inboxes and every unsupported post-password URL finish here.
        return _complete_post_password_flow("post-password page did not require TOTP")

    return _complete_post_password_flow("post-password flow timed out")

if __name__ == "__main__":
    main()
