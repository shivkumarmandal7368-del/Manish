#!/usr/bin/env python3
"""
Passwordless Gmail identifier probe — enters email on Google sign-in and classifies
the next page (live vs phone-verify vs disabled vs invalid). Used after SMTP RCPT
returns 250 for @gmail.com addresses where SMTP cannot distinguish verify accounts.

stdin:  {"email": "user@gmail.com", "proxy": null}
stdout: {"status": "live"|"verify"|"invalid"|"disabled"|"unknown", "reason": "..."}
"""
from __future__ import annotations

import json
import os
import sys
import time
import tempfile


def _emit(payload: dict) -> None:
    print(json.dumps(payload), flush=True)


def _classify_post_identifier(url: str, text: str) -> dict:
    low_url = (url or "").lower()
    low = (text or "").lower()

    if any(
        x in low
        for x in (
            "couldn't find your google account",
            "could not find your google account",
            "no account found",
            "account doesn't exist",
        )
    ):
        return {"status": "invalid", "reason": "Google account not found"}

    if any(
        x in low
        for x in (
            "account has been disabled",
            "account is disabled",
            "this account has been disabled",
            "disabled by your administrator",
        )
    ):
        return {"status": "disabled", "reason": "Gmail account disabled / suspended"}

    verify_markers = (
        "verify your info",
        "verify your info to continue",
        "choose a way to verify",
        "do a device check",
        "verifying your phone number",
        "confirm your identity",
        "verify it's you",
        "verify that it's you",
        "check your phone",
        "google sent a notification",
        "get a verification code",
        "phone number",
        "unusual activity",
    )
    if "uplevelingstep" in low_url or any(x in low for x in verify_markers):
        return {
            "status": "verify",
            "reason": "Gmail phone / SMS / device verification required",
        }

    if "signin/rejected" in low_url or "browser or app may not be secure" in low:
        return {
            "status": "unknown",
            "reason": "Google rejected automated identifier probe (try Deep Check / proxy)",
        }

    if "challenge/pwd" in low_url or 'input[name="passwd"]' in low or "enter your password" in low:
        return {"status": "live", "reason": "Gmail mailbox live (password step reached)"}

    if "challenge/" in low_url:
        return {
            "status": "verify",
            "reason": "Gmail security challenge before password (verify / 2FA)",
        }

    return {
        "status": "unknown",
        "reason": f"Identifier probe inconclusive: {url[:100]}",
    }


def probe(email: str, proxy: str | None) -> dict:
    email = (email or "").strip().lower()
    if not email or "@" not in email:
        return {"status": "invalid", "reason": "Invalid email format"}

    try:
        import undetected_chromedriver as uc
        from selenium.webdriver.common.by import By
        from selenium.webdriver.common.keys import Keys
    except ImportError:
        return {
            "status": "unknown",
            "reason": "Identifier probe dependencies missing (pip install -r requirements.txt)",
        }

    # Reuse Xvfb helper from main checker when available.
    display = None
    try:
        from gmail_uc_checker import ensure_xvfb, get_chromium_path, rand_sleep  # type: ignore

        display = ensure_xvfb()
        chromium_path = get_chromium_path()
    except Exception:
        rand_sleep = lambda a, b: time.sleep((a + b) / 2000.0)
        chromium_path = None
        for candidate in (
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
        ):
            if os.path.isfile(candidate):
                chromium_path = candidate
                break

    headless = display is None
    profile_dir = tempfile.mkdtemp(prefix="gmail_id_probe_")
    options = uc.ChromeOptions()
    if chromium_path:
        options.binary_location = chromium_path
    options.add_argument(f"--user-data-dir={profile_dir}")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--window-size=412,915")
    if headless:
        options.add_argument("--headless=new")

    if proxy and str(proxy).strip():
        options.add_argument(f"--proxy-server={proxy.strip()}")

    driver = None
    try:
        driver = uc.Chrome(options=options, headless=headless, use_subprocess=True)
        driver.set_page_load_timeout(35)

        try:
            driver.get("https://www.google.com/")
            rand_sleep(800, 1200)
        except Exception:
            pass

        entry = (
            "https://accounts.google.com/v3/signin/identifier"
            "?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F"
            "&service=mail&flowName=GlifWebSignIn&flowEntry=ServiceLogin"
        )
        driver.get(entry)
        rand_sleep(700, 1100)

        selectors = (
            "#identifierId",
            'input[type="email"]',
            'input[name="identifier"]',
        )
        field = None
        deadline = time.time() + 12
        while time.time() < deadline and field is None:
            for sel in selectors:
                try:
                    el = driver.find_element(By.CSS_SELECTOR, sel)
                    if el.is_displayed():
                        field = el
                        break
                except Exception:
                    pass
            time.sleep(0.2)

        if not field:
            url = driver.current_url
            text = driver.execute_script(
                "return ((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();"
            )
            return _classify_post_identifier(url, text if isinstance(text, str) else "")

        field.clear()
        field.send_keys(email)
        rand_sleep(300, 500)
        pre_url = driver.current_url
        try:
            nxt = driver.find_element(By.CSS_SELECTOR, "#identifierNext button, #identifierNext")
            nxt.click()
        except Exception:
            field.send_keys(Keys.ENTER)

        nav_deadline = time.time() + 12
        while time.time() < nav_deadline:
            cur = driver.current_url
            text_now = driver.execute_script(
                "return ((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();"
            )
            text_now = text_now if isinstance(text_now, str) else ""
            if any(
                x in text_now
                for x in (
                    "couldn't find your google account",
                    "could not find your google account",
                    "no account found",
                )
            ):
                return {"status": "invalid", "reason": "Google account not found"}
            if cur != pre_url and "signin/identifier" not in cur:
                break
            time.sleep(0.25)
        rand_sleep(400, 700)

        url = driver.current_url
        text = driver.execute_script(
            "return ((document.body && (document.body.innerText || document.body.textContent)) || '').toLowerCase();"
        )
        return _classify_post_identifier(url, text if isinstance(text, str) else "")
    except Exception as exc:
        return {"status": "unknown", "reason": f"Identifier probe error: {str(exc)[:180]}"}
    finally:
        if driver is not None:
            try:
                driver.quit()
            except Exception:
                pass
        try:
            import shutil

            shutil.rmtree(profile_dir, ignore_errors=True)
        except Exception:
            pass


def main() -> None:
    try:
        data = json.loads(sys.stdin.read() or "{}")
    except Exception as exc:
        _emit({"status": "unknown", "reason": f"Bad input JSON: {exc}"})
        return
    email = data.get("email", "")
    proxy = data.get("proxy")
    _emit(probe(email, proxy))


if __name__ == "__main__":
    main()
