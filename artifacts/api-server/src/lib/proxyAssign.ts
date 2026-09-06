/** Shared proxy assignment — Browser Check + Virtual Device Gmail Create. */

export type PreparedProxy = {
  proxyUrl: string;
  sessionId: string;
  stickyMode: "provider-session" | "provider-managed";
  requiresStableExitIp: boolean;
};

const PROXYSCRAPE_STICKY_MINUTES = 30;

export function randomSessionId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** host:port:user:pass or http://user:pass@host:port */
export function normalizeProxyUrl(raw: string): string {
  const line = raw.trim();
  if (!line) throw new Error("Proxy empty");
  if (line.includes("://") || line.includes("@")) {
    const withScheme = line.includes("://") ? line : `http://${line}`;
    const u = new URL(withScheme);
    if (!u.hostname) throw new Error("Proxy host missing");
    u.protocol = "http:";
    return u.toString();
  }
  const parts = line.split(":");
  if (parts.length >= 4) {
    const host = parts[0];
    const port = parts[1];
    const password = parts[parts.length - 1];
    const username = parts.slice(2, -1).join(":");
    return `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
  }
  return `http://${line}`;
}

/**
 * Sticky session per account.
 * ProxyScrape: `-country-xx-session-{id}-lifetime-{min}` (session AFTER country).
 */
export function prepareAccountProxy(proxyUrl: string, sessionId: string): PreparedProxy {
  try {
    const u = new URL(normalizeProxyUrl(proxyUrl));
    if (!u.username) {
      return { proxyUrl: u.toString(), sessionId, stickyMode: "provider-managed", requiresStableExitIp: true };
    }

    if (u.hostname.toLowerCase() === "rp.scrapegw.com") {
      let username = decodeURIComponent(u.username);
      username = username.replace(/-session-[a-z0-9]+-lifetime-\d+$/i, "");
      u.username = `${username}-session-${sessionId}-lifetime-${PROXYSCRAPE_STICKY_MINUTES}`;
      return {
        proxyUrl: u.toString(),
        sessionId,
        stickyMode: "provider-session",
        requiresStableExitIp: true,
      };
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
