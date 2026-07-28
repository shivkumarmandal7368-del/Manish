---
name: HTTP CONNECT sticky-session limits
description: Why a local forward proxy cannot guarantee one exit IP across Chrome's multi-origin traffic when an upstream provider rotates on each CONNECT.
---

Rule: Treat one-exit-IP browser sessions as a provider-side sticky-session capability, not something a local HTTP proxy can manufacture. Use one account session identifier, avoid non-browser proxy consumers during the account, verify Chrome's initial and final exits, and fail closed on mismatch.

**Why:** Chrome opens separate HTTP CONNECT tunnels for distinct origins and may open parallel tunnels for one origin. A local proxy still has to make those upstream CONNECT requests. If the provider selects a new exit per CONNECT, a local bridge cannot force one exit IP.

**How to apply:** Do not label Xvfb or a browser auth extension as a LocalProxy. Keep health checks outside the account's continuity window. Use direct lookup of an already observed exit IP for geo data, never a second proxied request. If a gateway rotates despite a stable provider credential, report a provider continuity failure and require a provider that supports true sticky sessions.