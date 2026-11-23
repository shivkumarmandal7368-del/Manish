import { spawn } from "child_process";
import { join } from "path";
import type { EmailStatus } from "./emailVerifier.js";

const PYTHON_SCRIPT = join(__dirname, "..", "gmail_identifier_probe.py");
const PROBE_TIMEOUT_MS = 14_000;

/** Limit parallel Chrome identifier probes (heavy). */
let probeInFlight = 0;
const probeWaiters: Array<() => void> = [];
const MAX_PROBE_PARALLEL = Math.max(
  1,
  Math.min(3, Number.parseInt(process.env.GMAIL_IDENTIFIER_PROBE_PARALLEL ?? "1", 10) || 1),
);

export function isGmailIdentifierProbeEnabled(): boolean {
  const raw = process.env.GMAIL_IDENTIFIER_PROBE?.trim().toLowerCase();
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false;
  return true;
}

async function withProbeSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (probeInFlight >= MAX_PROBE_PARALLEL) {
    await new Promise<void>(resolve => probeWaiters.push(resolve));
  }
  probeInFlight += 1;
  try {
    return await fn();
  } finally {
    probeInFlight -= 1;
    const next = probeWaiters.shift();
    if (next) next();
  }
}

type ProbePayload = {
  status: EmailStatus | "live";
  reason: string;
};

function mapProbeStatus(status: string): EmailStatus | null {
  switch (status) {
    case "live":
      return "live";
    case "verify":
      return "verify";
    case "invalid":
      return "invalid";
    case "disabled":
      return "disabled";
    case "unknown":
      return "unknown";
    default:
      return null;
  }
}

export async function probeGmailIdentifier(email: string): Promise<ProbePayload | null> {
  if (!isGmailIdentifierProbeEnabled()) return null;

  const proxy = process.env.GMAIL_IDENTIFIER_PROBE_PROXY?.trim() || null;

  return withProbeSlot(async () => {
    return new Promise<ProbePayload | null>((resolve) => {
      const child = spawn("python3", [PYTHON_SCRIPT], {
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env,
        detached: true,
      });

      const killTree = () => {
        if (!child.pid) return;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          try { child.kill("SIGKILL"); } catch { /* already gone */ }
        }
      };

      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (value: ProbePayload | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        killTree();
        finish({
          status: "unknown",
          reason: "Gmail identifier probe timed out",
        });
      }, PROBE_TIMEOUT_MS);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      child.on("error", (err) => {
        finish({
          status: "unknown",
          reason: `Gmail identifier probe failed to start: ${err.message}`,
        });
      });

      child.on("close", (code) => {
        const line = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
        try {
          const parsed = JSON.parse(line) as { status?: string; reason?: string };
          const mapped = parsed.status ? mapProbeStatus(parsed.status) : null;
          if (!mapped) {
            finish({
              status: "unknown",
              reason: parsed.reason ?? "Gmail identifier probe returned no status",
            });
            return;
          }
          finish({
            status: mapped,
            reason: parsed.reason ?? "Gmail identifier probe",
          });
        } catch {
          finish({
            status: "unknown",
            reason:
              code === 0
                ? "Gmail identifier probe returned invalid JSON"
                : `Gmail identifier probe exited ${code}: ${(stderr || stdout).slice(0, 160)}`,
          });
        }
      });

      child.stdin.write(JSON.stringify({ email, proxy }));
      child.stdin.end();
    });
  });
}

/** Passwordless follow-up for Gmail addresses SMTP already marked live. */
export async function refineGmailLiveEmails(
  emails: string[],
): Promise<Array<{ email: string; status: EmailStatus; reason: string }>> {
  if (!isGmailIdentifierProbeEnabled()) return [];
  const unique = [...new Set(emails.map(e => e.trim().toLowerCase()).filter(e => e.endsWith("@gmail.com") || e.endsWith("@googlemail.com")))];
  const out: Array<{ email: string; status: EmailStatus; reason: string }> = [];
  for (const email of unique) {
    const probe = await probeGmailIdentifier(email);
    if (!probe || probe.status === "unknown" || probe.status === "live") continue;
    out.push({ email, status: probe.status, reason: probe.reason });
  }
  return out;
}
