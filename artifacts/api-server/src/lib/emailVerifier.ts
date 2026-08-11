import dns from "dns/promises";
import net from "net";
import tls from "tls";

export type EmailStatus = "valid" | "invalid" | "disabled" | "catch_all" | "unknown";

export interface EmailResult {
  email: string;
  status: EmailStatus;
  reason: string;
  isGmail: boolean;
  smtpCode: number | null;
}

const EMAIL_REGEX = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;
const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
const SMTP_TIMEOUT_MS = 8000;
const FROM_ADDRESS = "check@verify.local";
const GMAIL_SMTP_HOST = "smtp.gmail.com";
const GMAIL_SMTP_PORT = 587;

export interface SmtpCredential {
  email: string;
  password: string;
}

function parseEmail(email: string): { local: string; domain: string } | null {
  const trimmed = email.trim().toLowerCase();
  if (!EMAIL_REGEX.test(trimmed)) return null;
  const at = trimmed.lastIndexOf("@");
  return { local: trimmed.slice(0, at), domain: trimmed.slice(at + 1) };
}

async function getMxRecord(domain: string): Promise<string | null> {
  try {
    const records = await dns.resolveMx(domain);
    if (!records || records.length === 0) return null;
    records.sort((a, b) => a.priority - b.priority);
    return records[0].exchange;
  } catch {
    return null;
  }
}

type SmtpStage = "greeting" | "ehlo" | "mail_from" | "rcpt_to";

function smtpConversation(
  host: string,
  email: string,
  timeoutMs = SMTP_TIMEOUT_MS,
): Promise<{ code: number; message: string }> {
  return new Promise((resolve, reject) => {
    const sock = new net.Socket();
    let buffer = "";
    let stage: SmtpStage = "greeting";
    let finished = false;

    const cleanup = () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
    };

    const finish = (code: number, message: string) => {
      if (finished) return;
      finished = true;
      try { sock.write("QUIT\r\n"); } catch {}
      setTimeout(cleanup, 50);
      resolve({ code, message });
    };

    const fail = (err: string) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error(err));
    };

    const timer = setTimeout(() => fail("SMTP timeout"), timeoutMs);

    sock.setTimeout(timeoutMs);
    sock.on("timeout", () => fail("SMTP timeout"));
    sock.on("error", (e) => fail(e.message));

    sock.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line) continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (Number.isNaN(code)) continue;
        if (line.length > 3 && line[3] === "-") continue;

        const message = line.slice(4).trim();

        if (stage === "greeting") {
          if (code === 220) {
            stage = "ehlo";
            sock.write("EHLO verify.local\r\n");
          } else {
            finish(code, message);
          }
          continue;
        }

        if (stage === "ehlo") {
          if (code === 250) {
            stage = "mail_from";
            sock.write(`MAIL FROM:<${FROM_ADDRESS}>\r\n`);
          } else {
            finish(code, message);
          }
          continue;
        }

        if (stage === "mail_from") {
          if (code === 250) {
            stage = "rcpt_to";
            sock.write(`RCPT TO:<${email}>\r\n`);
          } else {
            finish(code, message);
          }
          continue;
        }

        if (stage === "rcpt_to") {
          finish(code, message);
          return;
        }
      }
    });

    sock.connect(25, host);
  });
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

function readSmtpReply(
  sock: net.Socket | tls.TLSSocket,
  timeoutMs: number,
): Promise<{ code: number; message: string }> {
  return new Promise((resolve, reject) => {
    let buffer = "";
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
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        if (line.length > 3 && line[3] === "-") continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (Number.isNaN(code)) continue;
        clearTimeout(timer);
        sock.off("data", onData);
        sock.off("error", onError);
        resolve({ code, message: line.slice(4).trim() });
        return;
      }
    };

    sock.on("data", onData);
    sock.once("error", onError);
  });
}

async function verifyGmailSmtpAuth(email: string, password: string): Promise<EmailResult> {
  const sock = net.connect(GMAIL_SMTP_PORT, GMAIL_SMTP_HOST);
  try {
    let reply = await readSmtpReply(sock, SMTP_TIMEOUT_MS);
    if (reply.code !== 220) throw new Error(reply.message);

    sock.write("EHLO verify.local\r\n");
    reply = await readSmtpReply(sock, SMTP_TIMEOUT_MS);
    if (reply.code !== 250) throw new Error(reply.message);

    sock.write("STARTTLS\r\n");
    reply = await readSmtpReply(sock, SMTP_TIMEOUT_MS);
    if (reply.code !== 220) throw new Error(reply.message);

    const secure = await upgradeTls(sock, GMAIL_SMTP_HOST);
    secure.write("EHLO verify.local\r\n");
    reply = await readSmtpReply(secure, SMTP_TIMEOUT_MS);
    if (reply.code !== 250) throw new Error(reply.message);

    secure.write("AUTH LOGIN\r\n");
    reply = await readSmtpReply(secure, SMTP_TIMEOUT_MS);
    if (reply.code !== 334) throw new Error(reply.message);

    secure.write(`${Buffer.from(email, "utf8").toString("base64")}\r\n`);
    reply = await readSmtpReply(secure, SMTP_TIMEOUT_MS);
    if (reply.code !== 334) throw new Error(reply.message);

    secure.write(`${Buffer.from(password, "utf8").toString("base64")}\r\n`);
    reply = await readSmtpReply(secure, SMTP_TIMEOUT_MS);

    try { secure.write("QUIT\r\n"); } catch {}
    secure.destroy();

    if (reply.code === 235) {
      return {
        email,
        status: "valid",
        reason: "Gmail SMTP authentication succeeded",
        isGmail: true,
        smtpCode: reply.code,
      };
    }

    const lower = reply.message.toLowerCase();
    if (lower.includes("disabled") || lower.includes("locked") || lower.includes("suspended")) {
      return {
        email,
        status: "disabled",
        reason: reply.message || "Gmail account disabled or locked",
        isGmail: true,
        smtpCode: reply.code,
      };
    }

    if (reply.code === 535 || reply.code === 534 || lower.includes("username and password")) {
      return {
        email,
        status: "invalid",
        reason: reply.message || "Gmail rejected SMTP credentials",
        isGmail: true,
        smtpCode: reply.code,
      };
    }

    return {
      email,
      status: "unknown",
      reason: reply.message || `Gmail SMTP auth failed (${reply.code})`,
      isGmail: true,
      smtpCode: reply.code,
    };
  } catch (err: unknown) {
    try { sock.destroy(); } catch {}
    const msg = err instanceof Error ? err.message : String(err);
    return {
      email,
      status: "unknown",
      reason: `Gmail SMTP auth failed: ${msg}`,
      isGmail: true,
      smtpCode: null,
    };
  }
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
      status: "valid",
      reason: "Mailbox exists",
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
      || lower.includes("p=disableduser");
    return {
      email,
      status: isDisabled ? "disabled" : "invalid",
      reason: isDisabled
        ? "Account exists but is disabled / inactive (requires verification)"
        : message || "Mailbox does not exist",
      isGmail,
      smtpCode: code,
    };
  }

  if (code === 421 || code === 450 || code === 451 || code === 452) {
    return {
      email,
      status: "unknown",
      reason: "Server temporarily unavailable or rate-limited",
      isGmail,
      smtpCode: code,
    };
  }

  return {
    email,
    status: "unknown",
    reason: `Unexpected SMTP response: ${code} ${message}`,
    isGmail,
    smtpCode: code,
  };
}

async function verifySingleEmail(email: string, password?: string): Promise<EmailResult> {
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

  if (isGmail && password?.trim()) {
    return verifyGmailSmtpAuth(email, password.trim());
  }

  const mx = await getMxRecord(domain);
  if (!mx) {
    return {
      email,
      status: "invalid",
      reason: "No MX records found for domain",
      isGmail,
      smtpCode: null,
    };
  }

  try {
    const { code, message } = await smtpConversation(mx, email);
    const verdict = classifySmtpResponse(email, isGmail, code, message);

    // Gmail never behaves as a catch-all domain; the second SMTP probe only
    // slows checks down and can hang on rate-limited cloud IPs.
    if (verdict.status === "valid" && !isGmail) {
      const randomEmail = `no-reply-verify-xqz9k2@${domain}`;
      try {
        const { code: catchCode } = await smtpConversation(mx, randomEmail, 5000);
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
        // Ignore catch-all probe errors — keep the primary verdict.
      }
    }

    return verdict;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      email,
      status: "unknown",
      reason: `SMTP check failed: ${msg}`,
      isGmail,
      smtpCode: null,
    };
  }
}

export async function verifyEmails(
  emails: string[],
  credentials: SmtpCredential[] = [],
): Promise<EmailResult[]> {
  const passwordByEmail = new Map(
    credentials
      .filter(c => c.email?.trim() && c.password?.trim())
      .map(c => [c.email.trim().toLowerCase(), c.password.trim()] as const),
  );

  const BATCH_SIZE = 3;
  const results: EmailResult[] = [];

  for (let i = 0; i < emails.length; i += BATCH_SIZE) {
    const batch = emails.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map((raw) => {
        const email = raw.trim();
        const password = passwordByEmail.get(email.toLowerCase());
        return verifySingleEmail(email, password).catch(() => ({
          email,
          status: "unknown" as EmailStatus,
          reason: "Verification error",
          isGmail: false,
          smtpCode: null,
        }));
      }),
    );
    results.push(...batchResults);
  }

  return results;
}
