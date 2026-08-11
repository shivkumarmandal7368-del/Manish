/**
 * Replit exposes the API server on port 80 (internal 8080) while the Vite UI
 * runs on port 5173. Mobile browsers hitting :5173 cannot reach /api through
 * the Vite dev proxy when that workflow is down or the proxy path fails — so we
 * call the API on the host's default port instead (CORS is enabled server-side).
 */
export function resolveApiBase(): string {
  if (typeof window === "undefined") return "";

  const { hostname, port, protocol } = window.location;
  const isReplitHost =
    hostname.endsWith(".repl.co") ||
    hostname.endsWith(".replit.dev") ||
    hostname.endsWith(".replit.app") ||
    hostname.endsWith(".pike.replit.dev");

  if (isReplitHost && port === "5173") {
    return `${protocol}//${hostname}`;
  }

  return "";
}

/** Build an absolute or same-origin API path. */
export function apiUrl(path: string): string {
  const base = resolveApiBase();
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return base ? `${base}${normalized}` : normalized;
}

/** Quick liveness probe — used to separate API-down from proxy-down errors. */
export async function isApiReachable(): Promise<boolean> {
  const candidates = [apiUrl("/api/healthz")];
  if (resolveApiBase()) {
    candidates.push("/api/healthz");
  }

  for (const url of candidates) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return true;
    } catch {
      // try next candidate
    }
  }
  return false;
}

export async function apiFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return fetch(apiUrl(path), init);
}
