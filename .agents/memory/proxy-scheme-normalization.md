---
name: Proxy scheme normalization
description: Residential proxy providers often label their gateway URL https:// even though it speaks the HTTP CONNECT protocol; normalize the scheme before handing the URL to any HTTP client or browser proxy config.
---

Treat a pasted proxy URL's scheme as untrustworthy input, not a protocol declaration. Normalize any http(s):// (or scheme-less) proxy URL to http:// before parsing host/port/credentials, for every consumer: the pre-flight check script, the Selenium/Chrome proxy extension config, and any geo/IP lookup helper.

**Why:** Providers like scrapegw commonly display their gateway as `https://user:pass@host:port` in their dashboard even though the actual endpoint expects a plain HTTP CONNECT proxy. Passing that literal scheme to `requests`' `proxies={"https": ...}` makes it attempt a TLS handshake with the proxy itself, which fails as an opaque "Proxy connection failed" / "Unable to connect to proxy" error that looks identical to a dead or misconfigured proxy — easy to misdiagnose as a credentials or plan issue.

**How to apply:** Normalize scheme-agnostically at the single point where the raw proxy string first enters parsing (before urlparse/urlsplit), not per-caller — multiple code paths (browser automation script, a lightweight pre-flight checker, geo lookups) can each construct their own proxy dict from the same raw string, and all of them need the same normalization or the bug reappears in whichever path is missed.
