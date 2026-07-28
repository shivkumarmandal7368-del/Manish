---
name: Provider-issued proxy usernames can be opaque, unmutable tokens
description: Some residential proxy gateways issue a fully-formed username (embedding plan options like country/odds targeting) that must be passed through unchanged — appending a generic sticky-session suffix breaks the connection entirely, not just the ordering.
---

Do not assume every proxy provider supports the generic "append `-session-<id>` to the username" sticky-session convention. Some gateways issue a complete, provider-specific username string (e.g. embedding country/plan options) that the gateway treats as an opaque token: appending anything to it — in any position, with any ordering — makes the gateway close the connection immediately. This surfaces as `RemoteDisconnected` / "Remote end closed connection without response", which looks identical to a dead proxy or bad credentials.

**Why:** A previous fix assumed only the *ordering* of appended options was wrong (session tag must follow country/options, per the provider's public docs) and adjusted string concatenation accordingly. Live testing showed the gateway rejected the "corrected" ordering too — the real constraint was narrower than the docs suggested: this credential's username must be passed through byte-for-byte, with no mutation at all.

**How to apply:** When sticky-session injection breaks a specific provider/host, prefer a host-specific exact-passthrough exception over a smarter mutation. Add the exception at *every* place the code path can mutate the username — initial session assignment AND any retry-with-new-session-id helper. A retry helper that isn't updated in lockstep silently reintroduces the same bug on the very next auto-retry.
