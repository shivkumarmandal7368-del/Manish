import dns from "dns/promises";
import net from "net";
import tls from "tls";
import { isGmailIdentifierProbeEnabled, probeGmailIdentifier } from "./gmailIdentifierProbe.js";

export type EmailStatus = "live" | "verify" | "invalid" | "disabled" | "catch_all" | "unknown";

export interface EmailResult {
  email: string;
  status: EmailStatus;
  reason: string;
  isGmail: boolean;
  smtpCode: number | null;
}

const EMAIL_REGEX = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;
const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
const SMTP_TIMEOUT_MS = 7000;
const GMAIL_SMTP_TIMEOUT_MS = 14_000;
const GMAIL_SMTP_CONNECT_MS = 8_000;
const GMAIL_SMTP_MAX_PARALLEL = 3;
const GMAIL_SMTP_MAX_ATTEMPTS = 3;
const VERIFY_CONCURRENCY = 6;
const FROM_ADDRESS = "check@verify.local";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Google rate-limits parallel RCPT probes from one IP — queue Gmail SMTP checks. */
let gmailSmtpInFlight = 0;
const gmailSmtpWaiters: Array<() => void> = [];

async function withGmailSmtpSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (gmailSmtpInFlight >= GMAIL_SMTP_MAX_PARALLEL) {
    await new Promise<void>(resolve => gmailSmtpWaiters.push(resolve));
  }
  gmailSmtpInFlight += 1;
  try {
    return await fn();
  } finally {
    gmailSmtpInFlight -= 1;
    const next = gmailSmtpWaiters.shift();
    if (next) next();
  }
}

function connectSmtp(host: string, connectTimeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ port: 25, host, family: 4 });
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error("SMTP connect timeout"));
    }, connectTimeoutMs);

    const done = (err?: Error) => {
      clearTimeout(timer);
      if (err) reject(err);
    };

    sock.once("connect", () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("error", (err) => done(err));
  });
}

function parseEmail(email: string): { local: string; domain: string } | null {
  const trimmed = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(trimmed)) return null;
  const at = trimmed.lastIndexOf("@");
  return { local: trimmed.slice(0, at), domain: trimmed.slice(at + 1) };
}

async function getMxHosts(domain: string): Promise<string[]> {
  try {
    const records = await dns.resolveMx(domain);
    if (!records || records.length === 0) return [];
    return [...records]
      .sort((a, b) => a.priority - b.priority)
      .map(r => r.exchange.replace(/\.$/, ""));
  } catch {
    return [];
  }
}

function upgradeTls(sock: net.Socket, host: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({
      socket: sock,
      servername: host,
      rejectUnauthorized: true,
    });
    secure.once("secureConnect", () => resolve(secure));
    secure.once("error", reject);
  });
}

function readSmtpMultiline(
  sock: net.Socket | tls.TLSSocket,
  timeoutMs: number,
): Promise<{ code: number; message: string; lines: string[] }> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const collected: string[] = [];

    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error("SMTP timeout"));
    }, timeoutMs);

    const onError = (err: Error) => {
      clearTimeout(timer);
      sock.off("data", onData);
      reject(err);
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      const parts = buffer.split("\r\n");
      buffer = parts.pop() ?? "";

      for (const line of parts) {
        if (!line) continue;
        collected.push(line);
        if (line.length > 3 && line[3] === "-") continue;

        const code = parseInt(line.slice(0, 3), 10);
        if (Number.isNaN(code)) continue;

        clearTimeout(timer);
        sock.off("data", onData);
        sock.off("error", onError);
        resolve({ code, message: line.slice(4).trim(), lines: collected });
        return;
      }
    };

    sock.on("data", onData);
    sock.once("error", onError);
  });
}

async function smtpRcptVerify(
  host: string,
  email: string,
  timeoutMs = SMTP_TIMEOUT_MS,
  connectTimeoutMs = 6_000,
): Promise<{ code: number; message: string }> {
  const sock = await connectSmtp(host, connectTimeoutMs);

  try {
    let reply = await readSmtpMultiline(sock, timeoutMs);
    if (reply.code !== 220) {
      sock.destroy();
      return { code: reply.code, message: reply.message };
    }

    sock.write("EHLO verify.local\r\n");
    reply = await readSmtpMultiline(sock, timeoutMs);
    const supportsStartTls = reply.lines.some(line => /STARTTLS/i.test(line));

    let active: net.Socket | tls.TLSSocket = sock;

    if (reply.code === 250 && supportsStartTls) {
      sock.write("STARTTLS\r\n");
      const tlsReady = await readSmtpMultiline(sock, timeoutMs);
      if (tlsReady.code === 220) {
        active = await upgradeTls(sock, host);
        active.write("EHLO verify.local\r\n");
        reply = await readSmtpMultiline(active, timeoutMs);
      }
    }

    if (reply.code !== 250) {
      active.destroy();
      return { code: reply.code, message: reply.message };
    }

    active.write(`MAIL FROM:<${FROM_ADDRESS}>\r\n`);
    reply = await readSmtpMultiline(active, timeoutMs);
    if (reply.code !== 250) {
      active.destroy();
      return { code: reply.code, message: reply.message };
    }

    active.write(`RCPT TO:<${email}>\r\n`);
    reply = await readSmtpMultiline(active, timeoutMs);

    try { active.write("QUIT\r\n"); } catch {}
    active.destroy();
    return { code: reply.code, message: reply.message };
  } catch (err) {
    try { sock.destroy(); } catch {}
    throw err;
  }
}

function isGmailPhoneVerifySignal(message: string): boolean {
  const lower = message.toLowerCase();
  return [
    "verify your info",
    "verify phone",
    "phone number",
    "phone verification",
    "device verification",
    "verify it's you",
    "verify that it's you",
    "verification required",
    "confirm your identity",
    "unusual activity",
    "security challenge",
    "add a phone",
    "recovery phone",
    "choose a way to verify",
    "do a device check",
  ].some(h => lower.includes(h));
}

function classifySmtpResponse(
  email: string,
  isGmail: boolean,
  code: number,
  message: string,
): EmailResult {
  if (code === 250 || code === 251) {
    return {
      email,
      status: "live",
      reason: isGmail ? "Gmail mailbox live" : "Mailbox exists",
      isGmail,
      smtpCode: code,
    };
  }

  if (isGmail && isGmailPhoneVerifySignal(message)) {
    return {
      email,
      status: "verify",
      reason: "Gmail phone/number verification required",
      isGmail,
      smtpCode: code,
    };
  }

  if (code === 550 || code === 551 || code === 552 || code === 553 || code === 554) {
    const lower = message.toLowerCase();
    const isDisabled =
      lower.includes("disableduser")
      || lower.includes("disabled")
      || lower.includes("inactive")
      || lower.includes("suspended")
      || lower.includes("p=disableduser");
    return {
      email,
      status: isDisabled ? "disabled" : "invalid",
      reason: isDisabled
        ? (isGmail ? "Gmail account disabled / locked" : "Account disabled / inactive")
        : (isGmail ? "Gmail mailbox does not exist" : message || "Mailbox does not exist"),
      isGmail,
      smtpCode: code,
    };
  }

  if (code === 421 || code === 450 || code === 451 || code === 452) {
    if (isGmail && isGmailPhoneVerifySignal(message)) {
      return {
        email,
        status: "verify",
        reason: "Gmail phone/number verification required",
        isGmail,
        smtpCode: code,
      };
    }
    return {
      email,
      status: "unknown",
      reason: isGmail
        ? "Gmail rate-limited this check — try again"
        : "Server temporarily unavailable or rate-limited",
      isGmail,
      smtpCode: code,
    };
  }

  return {
    email,
    status: "unknown",
    reason: isGmail
      ? `Gmail SMTP response: ${code} ${message}`
      : `Unexpected SMTP response: ${code} ${message}`,
    isGmail,
    smtpCode: code,
  };
}

function isRetryableSmtpError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("timeout") || lower.includes("econnreset") || lower.includes("econnrefused");
}

async function gmailSmtpRcptVerify(email: string): Promise<{ code: number; message: string }> {
  const host = "gmail-smtp-in.l.google.com";
  let lastError = "SMTP timeout";

  for (let attempt = 0; attempt < GMAIL_SMTP_MAX_ATTEMPTS; attempt++) {
    const perAttemptTimeout = GMAIL_SMTP_TIMEOUT_MS + attempt * 3_000;
    try {
      return await withGmailSmtpSlot(() =>
        smtpRcptVerify(host, email, perAttemptTimeout, GMAIL_SMTP_CONNECT_MS),
      );
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < GMAIL_SMTP_MAX_ATTEMPTS - 1 && isRetryableSmtpError(lastError)) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw err instanceof Error ? err : new Error(lastError);
    }
  }

  throw new Error(lastError);
}

async function verifySingleEmail(
  email: string,
  mxCache?: Map<string, string[]>,
): Promise<EmailResult> {
  const parsed = parseEmail(email);
  if (!parsed) {
    return {
      email,
      status: "invalid",
      reason: "Invalid email format",
      isGmail: false,
      smtpCode: null,
    };
  }

  const { domain } = parsed;
  const isGmail = GMAIL_DOMAINS.has(domain);
  let mxHosts: string[];
  if (mxCache?.has(domain)) {
    mxHosts = mxCache.get(domain)!;
  } else {
    mxHosts = isGmail
      ? ["gmail-smtp-in.l.google.com"]
      : await getMxHosts(domain);
    mxCache?.set(domain, mxHosts);
  }

  if (mxHosts.length === 0) {
    return {
      email,
      status: "invalid",
      reason: isGmail ? "Gmail MX records missing" : "No MX records found for domain",
      isGmail,
      smtpCode: null,
    };
  }

  let lastError = "SMTP check failed";
  let lastCode: number | null = null;

  for (const host of mxHosts) {
    try {
      const { code, message } = isGmail
        ? await gmailSmtpRcptVerify(email)
        : await smtpRcptVerify(host, email);
      lastCode = code;
      const verdict = classifySmtpResponse(email, isGmail, code, message);

      if (verdict.status === "live" && !isGmail) {
        const randomEmail = `no-reply-verify-xqz9k2@${domain}`;
        try {
          const { code: catchCode } = await smtpRcptVerify(host, randomEmail, 5000);
          if (catchCode === 250 || catchCode === 251) {
            return {
              email,
              status: "catch_all",
              reason: "Domain accepts all addresses (catch-all)",
              isGmail,
              smtpCode: code,
            };
          }
        } catch {
          // Keep primary verdict.
        }
      }

      if (
        verdict.status === "live"
        || verdict.status === "verify"
        || verdict.status === "invalid"
        || verdict.status === "disabled"
      ) {
        if (
          isGmail
          && verdict.status === "live"
          && isGmailIdentifierProbeEnabled()
        ) {
          const probe = await probeGmailIdentifier(email);
          if (
            probe
            && probe.status !== "live"
            && probe.status !== "unknown"
          ) {
            return {
              email,
              status: probe.status,
              reason: probe.reason,
              isGmail,
              smtpCode: code,
            };
          }
        }
        return verdict;
      }

      lastError = verdict.reason;
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    email,
    status: "unknown",
    reason: isGmail
      ? `Gmail SMTP probe inconclusive (${lastError}) — sirf email se check; password use nahi hota`
      : `SMTP check failed: ${lastError}`,
    isGmail,
    smtpCode: lastCode,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= items.length) break;
      results[i] = await mapper(items[i]!, i);
    }
  };

  const workers = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

export async function verifyEmails(emails: string[]): Promise<EmailResult[]> {
  const mxCache = new Map<string, string[]>();
  const trimmed = emails.map(e => e.trim()).filter(Boolean);

  return mapWithConcurrency(trimmed, VERIFY_CONCURRENCY, async (raw) => {
    try {
      return await verifySingleEmail(raw, mxCache);
    } catch {
      return {
        email: raw,
        status: "unknown" as EmailStatus,
        reason: "Verification error",
        isGmail: false,
        smtpCode: null,
      };
    }
  });
}
