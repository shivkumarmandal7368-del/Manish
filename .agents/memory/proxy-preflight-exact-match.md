---
name: Proxy preflight must match the exact live connection
description: A preflight/health-check for a proxy (or any session-scoped upstream) is only meaningful if it tests the literal connection string the real session will use, not a decoupled base URL.
---

Rule: When a system has a separate "test this connection" step from "use this connection" step, and the real connection includes session-scoped state (e.g. a sticky-session suffix appended to a rotating residential proxy URL/username), the preflight check MUST test that exact same string — never a stripped/base version of it.

**Why:** Rotating residential proxies commonly assign a different exit IP per sticky-session ID embedded in the proxy URL. A preflight that only checks the base proxy URL can report "OK" while the actual sticky-session variant the real client uses resolves to a dead or different node — the check and the real session are silently decoupled, so failures only surface deep inside the real operation (e.g. after a full browser launch) instead of cheaply up front.

**How to apply:** When adding or auditing a preflight/health-check for any session-scoped upstream (proxies, sticky load balancers, pinned replicas), grep for where the real session's connection string is actually constructed and confirm the preflight receives that literal value. Prefer verifying with the same echo/verification endpoint used post-connection (e.g. an IP-echo service) so the two results are directly comparable, and gate expensive resource allocation (browser launch, connection pool warmup) behind the preflight passing first.

An IP-equality gate is an additional assertion, not part of the exact-match rule: apply it only where the code has an explicit guarantee that the URL creates a sticky connection. Rotation-only gateways can return a different exit IP for two successive connections made with the same unmodified URL; fail closed only if Chrome cannot use the proxy at all, and record its sticky capability separately from URL construction.
