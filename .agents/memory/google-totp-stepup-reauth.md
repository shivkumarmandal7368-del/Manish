---
name: Google TOTP step-up re-authentication
description: Google can briefly show the Gmail mailbox after a valid TOTP, then bounce back to a second, distinct TOTP challenge before finalizing sign-in.
---

Google sometimes grants a moment of mailbox access (e.g. redirects to `mail.google.com/mail/mu/...`) right after accepting a TOTP code, then — tens of seconds later — redirects again to a **brand new** `/challenge/totp` page as a step-up re-verification. The second challenge is a genuinely separate instance, not a reload: its URL carries a different `TL=` token plus markers like `spreauth` (in the `continue=`/`followup=` param), a new `rart` (anti-replay token), `dsh` (device session hash), and an incremented `cid`.

**Why:** Observed via Vanguard MX (Gmail bulk checker) debug logs on accounts flagged as higher-risk (fresh Chrome profile + residential proxy + new device fingerprint). A prior fix for this (Session 17) was later silently dropped when the challenge state machine was rewritten to be a strict one-way flow (leave `/challenge/totp` once = terminal), causing real logins to be misreported as `unknown`.

**How to apply:** Any TOTP/challenge state machine for Google sign-in must treat "left the TOTP page" as provisional, not final — after settling, re-check whether the current page is itself a (new) TOTP challenge and submit a genuinely fresh code (never reuse the prior code/window) if so, bounded by a shared attempt budget so unrecoverable accounts still terminate. The delay between submitting a code and Google's redirect can legitimately be 20-30+ seconds of pure server-side processing with zero intermediate URL changes — that gap alone is not a bug.
