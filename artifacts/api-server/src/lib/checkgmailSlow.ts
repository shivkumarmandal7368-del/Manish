import type { EmailResult, EmailStatus } from "./emailVerifier.js";

const SITE_ORIGIN = "https://checkgmail.online";
const SITE_HEADER = "G_CHECK_TRUSTED_SECRET_v2";
const BATCH_SIZE = 200;

type CheckgmailItem = {
  email?: string;
  status?: string;
  originalStatus?: string;
};

type Session = { username: string; token: string; cookie: string };

let session: Session | null = null;

function gmailish(email: string): boolean {
  const domain = email.toLowerCase().split("@")[1] ?? "";
  return domain === "gmail.com" || domain === "googlemail.com";
}

/** Same buckets as checkgmail.online Slow (Realtime). */
export function mapCheckgmailStatus(status: string, originalStatus?: string): EmailStatus {
  const original = (originalStatus ?? "").toLowerCase();
  const value = (status ?? "").toLowerCase();
  if (original === "not_exist" || value.includes("not exist") || value.includes("not_exist") || value.includes("unregistered")) {
    return "invalid";
  }
  if (value.includes("disabled") || value.includes("die") || original.includes("disabled")) {
    return "disabled";
  }
  if (value.includes("live") || value.includes("good")) {
    return "live";
  }
  if (
    value.includes("verify")
    || value.includes("challenge")
    || value.includes("2fa")
    || value.includes("unknown")
    || original === "verify"
  ) {
    return "verify";
  }
  return "verify";
}

function reasonFor(status: EmailStatus, originalStatus?: string): string {
  switch (status) {
    case "live":
      return "Live (checkgmail slow realtime)";
    case "verify":
      return "Verified — phone / SMS challenge (checkgmail slow realtime)";
    case "disabled":
      return "Disabled (checkgmail slow realtime)";
    case "invalid":
      return "Not exist (checkgmail slow realtime)";
    default:
      return originalStatus
        ? `${originalStatus} (checkgmail slow realtime)`
        : "checkgmail slow realtime";
  }
}

function sessionCookie(response: Response): string {
  const headerBag = response.headers as Headers & { getSetCookie?: () => string[] };
  const listed = headerBag.getSetCookie?.() ?? [];
  const combined = [...listed, response.headers.get("set-cookie") ?? ""];
  for (const raw of combined) {
    const match = raw.match(/gcheck_session=[^;]+/);
    if (match) return match[0];
  }
  return "";
}

function isAuthFailure(message: string): boolean {
  return /auth|private api|api key|login/i.test(message);
}

async function postJson(path: string, body: unknown, sessionHeaders?: Session): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "X-Auth-Site": SITE_HEADER,
    "Origin": SITE_ORIGIN,
    "Referer": `${SITE_ORIGIN}/`,
    "User-Agent": "Mozilla/5.0",
  };
  if (sessionHeaders) {
    headers["X-User-Token"] = sessionHeaders.token;
    headers["X-User-Name"] = sessionHeaders.username;
    if (sessionHeaders.cookie) headers["Cookie"] = sessionHeaders.cookie;
  }
  const response = await fetch(`${SITE_ORIGIN}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`checkgmail ${path} returned non-JSON (${response.status})`);
  }
  if (!response.ok && data.message) {
    throw new Error(String(data.message));
  }
  return data;
}

async function login(): Promise<Session> {
  const username = process.env.CHECKGMAIL_USER_NAME?.trim();
  const password = process.env.CHECKGMAIL_USER_PASSWORD?.trim();
  if (!username || !password) {
    throw new Error("checkgmail login missing — set CHECKGMAIL_USER_NAME and CHECKGMAIL_USER_PASSWORD");
  }
  const response = await fetch(`${SITE_ORIGIN}/api/system`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "X-Auth-Site": SITE_HEADER,
      "Origin": SITE_ORIGIN,
      "Referer": `${SITE_ORIGIN}/`,
      "User-Agent": "Mozilla/5.0",
    },
    body: JSON.stringify({ action: "login", username, password }),
  });
  const data = await response.json() as Record<string, unknown>;
  const cookie = sessionCookie(response);
  if (!response.ok || !data.success || !cookie) {
    throw new Error(String(data.message || "checkgmail login failed"));
  }
  session = {
    username: String(data.username || username),
    token: typeof data.token === "string" ? data.token : "authenticated",
    cookie,
  };
  return session;
}

async function authed(): Promise<Session> {
  if (session) return session;
  session = await login();
  return session;
}

function toResult(item: CheckgmailItem): EmailResult | null {
  const email = (item.email ?? "").trim().toLowerCase();
  if (!email || !item.status || item.status.toLowerCase() === "pending") return null;
  const status = mapCheckgmailStatus(item.status, item.originalStatus);
  return {
    email,
    status,
    reason: reasonFor(status, item.originalStatus),
    isGmail: gmailish(email),
    smtpCode: null,
  };
}

async function checkBatch(
  emails: string[],
  onResult: (result: EmailResult) => void,
  signal?: AbortSignal,
): Promise<void> {
  const auth = await authed();
  let submit: Record<string, unknown>;
  try {
    submit = await postJson("/api/check", {
      action: "submit",
      emails,
    }, auth);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!isAuthFailure(message)) throw err;
    session = null;
    const fresh = await login();
    submit = await postJson("/api/check", { action: "submit", emails }, fresh);
  }

  if (submit.status === false && isAuthFailure(String(submit.message ?? ""))) {
    session = null;
    const fresh = await login();
    session = fresh;
    submit = await postJson("/api/check", { action: "submit", emails }, fresh);
  }

  if (!submit.status || typeof submit.jobId !== "string") {
    throw new Error(String(submit.message || "Slow check submit failed"));
  }

  const jobId = submit.jobId;
  const token = submit.token;
  const seen = new Set<string>();
  const started = Date.now();
  let lastProgress = Date.now();

  while (!signal?.aborted) {
    await new Promise(resolve => setTimeout(resolve, seen.size === 0 ? 400 : 700));
    const poll = await postJson("/api/check", { action: "poll", jobId, token }, await authed());
    if (!poll.status) {
      throw new Error(String(poll.message || "Slow check poll failed"));
    }
    const rows = Array.isArray(poll.data) ? poll.data as CheckgmailItem[] : [];
    let added = 0;
    for (const row of rows) {
      const mapped = toResult(row);
      if (!mapped || seen.has(mapped.email)) continue;
      seen.add(mapped.email);
      added += 1;
      onResult(mapped);
    }
    if (added > 0) lastProgress = Date.now();
    if (seen.size >= emails.length) return;

    const jobStatus = String(poll.jobStatus ?? "").toLowerCase();
    if (jobStatus === "completed" || jobStatus === "done" || jobStatus === "finished") break;
    const idle = Date.now() - lastProgress;
    if ((seen.size > 0 && idle > 45_000) || idle > 90_000 || Date.now() - started > 120_000) break;
  }

  if (signal?.aborted) return;

  for (const email of emails) {
    const key = email.trim().toLowerCase();
    if (seen.has(key)) continue;
    onResult({
      email: key,
      status: "verify",
      reason: "Verified (checkgmail slow realtime, no final status)",
      isGmail: gmailish(key),
      smtpCode: null,
    });
  }
}

export async function checkEmailsViaCheckgmail(
  emails: string[],
  onResult: (result: EmailResult) => void,
  signal?: AbortSignal,
): Promise<void> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    unique.push(email);
  }
  for (let offset = 0; offset < unique.length; offset += BATCH_SIZE) {
    if (signal?.aborted) break;
    await checkBatch(unique.slice(offset, offset + BATCH_SIZE), onResult, signal);
  }
}
