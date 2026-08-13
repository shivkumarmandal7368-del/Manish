/** Shared proxy assignment — Browser Check + Virtual Device Gmail Create. */

export type PreparedProxy = {
  proxyUrl: string;
  sessionId: string;
  stickyMode: "provider-session" | "provider-managed";
  requiresStableExitIp: boolean;
};

export function randomSessionId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Sticky session per account — append `-session-<id>` to proxy username.
 * `rp.scrapegw.com` usernames are left unchanged (opaque provider tokens).
 */
export function prepareAccountProxy(proxyUrl: string, sessionId: string): PreparedProxy {
  try {
    const u = new URL(proxyUrl);
    if (!u.username) {
      return { proxyUrl, sessionId, stickyMode: "provider-managed", requiresStableExitIp: true };
    }
    if (u.hostname.toLowerCase() === "rp.scrapegw.com") {
      return { proxyUrl, sessionId, stickyMode: "provider-managed", requiresStableExitIp: true };
    }
    const username = decodeURIComponent(u.username);
    u.username = `${username}-session-${sessionId}`;
    return {
      proxyUrl: u.toString(),
      sessionId,
      stickyMode: "provider-session",
      requiresStableExitIp: true,
    };
  } catch {
    return { proxyUrl, sessionId, stickyMode: "provider-managed", requiresStableExitIp: true };
  }
}

export function getProxyForIndex(
  idx: number,
  proxy?: string,
  proxies?: string[],
): string | undefined {
  if (proxies && proxies.length > 0) return proxies[idx % proxies.length];
  return proxy?.trim() || undefined;
}

export function describeProxyEndpoint(proxyUrl?: string): { proxyUsername?: string; proxyEndpoint?: string } {
  if (!proxyUrl) return {};
  try {
    const p = new URL(proxyUrl);
    const host = p.hostname ? `${p.hostname}${p.port ? `:${p.port}` : ""}` : undefined;
    return {
      ...(p.username ? { proxyUsername: decodeURIComponent(p.username) } : {}),
      ...(host ? { proxyEndpoint: host } : {}),
    };
  } catch {
    return {};
  }
}

export function parseProxyLines(text: string): string[] {
  return text.split(/\n+/).map(l => l.trim()).filter(Boolean);
}
