/**
 * Replit: UI on :5173, API on /api (port 8080 internal).
 * Mobile browsers may need same-origin (Vite proxy) OR default-port routing.
 * Static web fallback can return index.html for /api — detect and retry.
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

function normalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** Ordered API URL candidates — first working JSON endpoint wins. */
export function getApiUrlCandidates(path: string): string[] {
  const normalized = normalizePath(path);
  if (typeof window === "undefined") return [normalized];

  const { hostname, port, protocol, origin } = window.location;
  const isReplitHost =
    hostname.endsWith(".repl.co") ||
    hostname.endsWith(".replit.dev") ||
    hostname.endsWith(".replit.app") ||
    hostname.endsWith(".pike.replit.dev");

  const candidates: string[] = [];

  // Same-origin — API + UI ek port (8080) ya Vite proxy (:5173)
  candidates.push(`${origin}${normalized}`);

  if (isReplitHost && (port === "5173" || port === "" || port === "80" || port === "443")) {
    // Default HTTPS port — deployment router
    const base = port === "5173" ? origin : `${protocol}//${hostname}`;
    candidates.push(`${base}${normalized}`);
  }

  // Relative fallback (same host as current page)
  candidates.push(normalized);

  return [...new Set(candidates)];
}

/** Build primary API URL (first candidate). */
export function apiUrl(path: string): string {
  return getApiUrlCandidates(path)[0] ?? normalizePath(path);
}

async function responseLooksLikeHtml(res: Response): Promise<boolean> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("text/html")) return true;
  try {
    const peek = await res.clone().text();
    return peek.trimStart().startsWith("<!");
  } catch {
    return false;
  }
}

/** Quick liveness probe — used to separate API-down from proxy-down errors. */
export async function isApiReachable(): Promise<boolean> {
  for (const url of getApiUrlCandidates("/api/healthz")) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok && !(await responseLooksLikeHtml(res))) return true;
    } catch {
      // try next candidate
    }
  }
  return false;
}

export async function apiFetch(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  const timeoutMs = init?.timeoutMs ?? 30_000;
  const { timeoutMs: _omit, ...fetchInit } = init ?? {};
  const signal = fetchInit.signal ?? AbortSignal.timeout(timeoutMs);

  const candidates = getApiUrlCandidates(path);
  let lastResponse: Response | null = null;

  for (const url of candidates) {
    try {
      const res = await fetch(url, { ...fetchInit, signal });
      if (await responseLooksLikeHtml(res)) {
        lastResponse = res;
        continue;
      }
      return res;
    } catch {
      // try next candidate
    }
  }

  if (lastResponse) return lastResponse;
  throw new Error("API server reach nahi ho rahi — Replit mein API Server workflow restart karo");
}

/** Parse JSON safely; show clear error when HTML/error page returned. */
export async function parseApiJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (text.trimStart().startsWith("<!")) {
    throw new Error(
      "API ne HTML return kiya (server down ya purana deploy). Replit mein Pull + API Server restart karo.",
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    // Some proxies return JSON error with wrong content-type
    if (text.includes('"error"')) {
      try {
        const parsed = JSON.parse(text) as T & { error?: string };
        if (parsed && typeof parsed === "object" && "error" in parsed && parsed.error) {
          throw new Error(String(parsed.error));
        }
      } catch (inner) {
        if (inner instanceof Error && inner.message && !inner.message.includes("JSON")) {
          throw inner;
        }
      }
    }
    if (res.status >= 500) {
      throw new Error(
        text.trim()
          ? `Server error (HTTP ${res.status}): ${text.slice(0, 160)}`
          : `Server error (HTTP ${res.status}) — API Server logs check karo / restart karo`,
      );
    }
    throw new Error(text.slice(0, 160) || `Invalid server response (HTTP ${res.status})`);
  }
}

/** Normalize Indian phone numbers to E.164 (+91...). */
export function normalizePhone(phone: string): string {
  const trimmed = phone.trim().replace(/[\s\-()]/g, "");
  if (trimmed.startsWith("+")) return trimmed;
  if (/^91\d{10}$/.test(trimmed)) return `+${trimmed}`;
  if (/^\d{10}$/.test(trimmed)) return `+91${trimmed}`;
  return trimmed;
}
