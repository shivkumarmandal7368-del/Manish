import { execSync, spawn, type ChildProcess } from "child_process";
import { join } from "path";
import { generateTOTP } from "./totp.js";
import { hasConfiguredProxy, PROXY_REQUIRED_MESSAGE, MAX_DATACENTER_EXIT_RETRIES } from "./proxyPolicy.js";

// Python script lives at artifacts/api-server/gmail_uc_checker.py.
// __dirname is set by esbuild banner to the directory of the built file
// (artifacts/api-server/dist/), so one level up reaches the package root.
const PYTHON_SCRIPT = join(__dirname, "..", "gmail_uc_checker.py");

// Timeout per account. Python main() does 1 initial attempt + up to 3 retries,
// each up to ~120 s → worst-case ~480 s. Use 600 s so all retries can complete.
const TIMEOUT_MS = 600_000;
const MAX_AUTOMATION_RETRIES = 3;

function isDatacenterExit(result: BrowserLoginResult): boolean {
  const reason = (result.reason ?? "").toLowerCase();
  if (result.ipInfo?.hosting === true) return true;
  return (
    reason.includes("datacenter")
    || reason.includes("hosting exit ip")
    || reason.includes("hosting ip detected")
  );
}

function isAutomationBlock(result: BrowserLoginResult): boolean {
  const reason = (result.reason ?? "").toLowerCase();
  if (result.status !== "verification_required") return false;
  return (
    reason.includes("automation detected")
    || reason.includes("rejected sign-in")
    || reason.includes("signin/rejected")
    || reason.includes("browser or app may not")
    || reason.includes("couldn't sign you in")
    || reason.includes("identifier stall")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export type BrowserLoginStatus =
  | "opened"
  | "verification_required"
  | "wrong_password"
  | "2fa_required"
  | "unknown";

export type BrowserResultCategory = "open" | "not_open" | "delete" | "unknown";

export interface IpInfo {
  ip?: string;
  city?: string;
  district?: string;
  zip?: string;
  region?: string;
  country?: string;
  continent?: string;
  continentCode?: string;
  countryCode?: string;
  isp?: string;
  org?: string;
  as?: string;
  asname?: string;
  reverse?: string;
  currency?: string;
  offset?: number;
  mobile?: boolean;
  proxy?: boolean;
  hosting?: boolean;
}

export interface FingerprintData {
  model?: string;
  androidVersion?: string;
  chromeVersion?: string;
  platform?: string;
  screenW?: number;
  screenH?: number;
  dpr?: number;
  webglVendor?: string;
  webglRenderer?: string;
  hwConcurrency?: number;
  deviceMemory?: number;
  maxTouchPoints?: number;
  language?: string;
  timezone?: string;
  countryCode?: string;
  geoLocked?: boolean;
  batteryLevel?: number;
  batteryCharging?: boolean;
  dischargingTime?: number;
  doNotTrack?: string | null;
  connectionRtt?: number;
  connectionDownlink?: number;
  historyLength?: number;
  canvasSeed?: number;
  audioNoise?: number;
  webglNoise?: number;
}

export interface BrowserLoginResult {
  email: string;
  status: BrowserLoginStatus;
  category: BrowserResultCategory;
  reason: string;
  totpCode: string | null;
  debugScreenshot?: string;
  exitIp?: string;
  initialExitIp?: string;
  finalExitIp?: string;
  ipChanged?: boolean;
  ipChangeReason?: string;
  ipInfo?: IpInfo;
  fingerprint?: string;
  fingerprintData?: FingerprintData;
  proxySession?: string;   // account-scoped sticky session/trace ID
  durationMs?: number;     // how long this account took end-to-end (ms)
  /** Generated Google App Password. Returned only in the live job response. */
  appPassword?: string;
}

export interface BrowserDebugEvent {
  timestamp: number;
  account: string;
  level: "info" | "warn" | "error";
  category: "account" | "step" | "network" | "proxy" | "url" | "result" | "message";
  message: string;
  event?: string;
  step?: string;
  previousStep?: string;
  durationMs?: number;
  totalDurationMs?: number;
  url?: string;
  ip?: string;
  previousIp?: string;
  retry?: number;
  retries?: number;
  sessionId?: string;
  proxyUsername?: string;
  proxyEndpoint?: string;
}

interface BrowserAccountStart {
  email: string;
  sessionId?: string;
  proxyUsername?: string;
  proxyEndpoint?: string;
}

function getPython3(): string {
  for (const candidate of ["python3", "python"]) {
    try {
      const p = execSync(`which ${candidate}`, { encoding: "utf8" }).trim();
      if (p) return p;
    } catch {}
  }
  throw new Error("python3 not found — add pkgs.python3 to replit.nix");
}

/**
 * Prepare a proxy URL for one browser account.
 *
 * Most residential proxy providers (ProxyScrape, Bright Data, Oxylabs, etc.)
 * support sticky sessions by appending  -session-<ID>  to the username.
 * Same ID = same exit IP for the entire Chrome session.
 * Different ID per account = different IPs, but each account stays on ONE IP.
 *
 * Example:
 *   http://user:pass@rp.scrapegw.com:6060
 *   → http://user-session-a3f9k2:pass@rp.scrapegw.com:6060
 */
function prepareAccountProxy(proxyUrl: string, sessionId: string): {
  proxyUrl: string;
  sessionId: string;
  stickyMode: "provider-session" | "provider-managed";
  requiresStableExitIp: boolean;
} {
  try {
    const u = new URL(proxyUrl);
    if (!u.username) {
      return {
        proxyUrl,
        sessionId,
        stickyMode: "provider-managed",
        // The URL has no username to decorate, but matching IPs remain a hard
        // account-level requirement and the Python runner will fail closed.
        requiresStableExitIp: true,
      };
    }

    // This gateway accepts the provider-issued credential string exactly as
    // supplied. Its option-bearing usernames (for example country/odds
    // selection) are rejected when this app adds an undocumented session
    // suffix. Preserve the working URL byte-for-byte instead of assuming this
    // provider supports the generic sticky-session convention.
    if (u.hostname.toLowerCase() === "rp.scrapegw.com") {
      return {
        proxyUrl,
        sessionId,
        stickyMode: "provider-managed",
        // This provider's credential is opaque. It must itself keep one exit
        // stable; any observed change is a failed account, never an allowed
        // rotation.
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
  } catch {}
  // Fallback: plain  host:port:user:pass  or unrecognised format — return as-is
  return {
    proxyUrl,
    sessionId,
    stickyMode: "provider-managed",
    requiresStableExitIp: true,
  };
}

function randomSessionId(): string {
  return Math.random().toString(36).slice(2, 10); // e.g. "a3f9k2xb"
}

function describeProxy(proxyUrl?: string): Pick<BrowserAccountStart, "proxyUsername" | "proxyEndpoint"> {
  if (!proxyUrl) return {};
  try {
    const proxy = new URL(proxyUrl);
    const host = proxy.hostname ? `${proxy.hostname}${proxy.port ? `:${proxy.port}` : ""}` : undefined;
    return {
      ...(proxy.username ? { proxyUsername: decodeURIComponent(proxy.username) } : {}),
      ...(host ? { proxyEndpoint: host } : {}),
    };
  } catch {
    return {};
  }
}

async function checkOneAccount(
  email: string,
  password: string,
  totpSecret?: string,
  proxy?: string,           // exact account-scoped proxy URL used by Chrome
  freshProfile = false,
  requiresStableExitIp = false,
  proxySessionId?: string,
  proxyStickyMode?: "provider-session" | "provider-managed",
  action: "check" | "create_app_password" = "check",
  appPasswordLabel?: string,
  killSet?: Set<ChildProcess>, // shared set — caller kills all procs on abort
  onDebug?: (event: BrowserDebugEvent) => void,
): Promise<BrowserLoginResult> {
  let totpCode: string | null = null;
  if (totpSecret) {
    try { totpCode = generateTOTP(totpSecret); } catch {}
  }

  const python = getPython3();
  const input = JSON.stringify({
    email,
    password,
    totp: totpSecret ?? null,
    proxy: proxy ?? null,
    // Retained for the Python input contract. IP verification is performed in
    // Chrome only so no separate process can open an upstream proxy connection
    // before or during the account session.
    proxyForIpCheck: proxy ?? null,
    requireStableProxyIp: requiresStableExitIp,
    proxySessionId: proxySessionId ?? null,
    proxyStickyMode: proxyStickyMode ?? null,
    freshProfile,
    action,
    ...(action === "create_app_password" && appPasswordLabel
      ? { appPasswordLabel }
      : {}),
  });

  console.log("[BROWSER] Starting Python browser checker");

  return new Promise((resolve) => {
    const emitDebug = (event: Omit<BrowserDebugEvent, "timestamp" | "account">) => {
      onDebug?.({ timestamp: Date.now(), account: email, ...event });
    };
    const proc = spawn(python, [PYTHON_SCRIPT], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    // Register in shared kill-set so the abort handler can stop this proc
    // immediately when pause/cancel is requested. The Python child handles
    // SIGTERM by closing Chrome/Xvfb before it exits.
    killSet?.add(proc);

    let stdout = "";
    let stderr = "";
    let stderrBuffer = "";

    let forceKillTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      try { proc.kill("SIGTERM"); } catch {}
      // SIGTERM is the normal cleanup path. Keep a hard-stop fallback for a
      // child that is genuinely hung and does not respond within the grace
      // period, so a timed-out job cannot hold the worker forever.
      forceKillTimer = setTimeout(() => {
        try { proc.kill("SIGKILL"); } catch {}
      }, 5_000);
      resolve({
        email,
        status: "unknown",
        category: "unknown",
        reason: `Browser check timed out after ${TIMEOUT_MS / 1000}s`,
        totpCode,
      });
    }, TIMEOUT_MS);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const line = chunk.toString();
      stderr += line;
      // Forward Python logs to our server stdout
      process.stdout.write(line);
      stderrBuffer += line;
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const marker = "[VBC_DEBUG] ";
        if (rawLine.startsWith(marker)) {
          try {
            const parsed = JSON.parse(rawLine.slice(marker.length)) as Omit<BrowserDebugEvent, "account">;
            emitDebug({
              level: parsed.level ?? "info",
              category: parsed.category ?? "message",
              message: parsed.message ?? rawLine,
              ...(parsed.event ? { event: parsed.event } : {}),
              ...(parsed.step ? { step: parsed.step } : {}),
              ...(parsed.previousStep ? { previousStep: parsed.previousStep } : {}),
              ...(typeof parsed.durationMs === "number" ? { durationMs: parsed.durationMs } : {}),
              ...(typeof parsed.totalDurationMs === "number" ? { totalDurationMs: parsed.totalDurationMs } : {}),
              ...(parsed.url ? { url: parsed.url } : {}),
              ...(parsed.ip ? { ip: parsed.ip } : {}),
              ...(parsed.previousIp ? { previousIp: parsed.previousIp } : {}),
              ...(typeof parsed.retry === "number" ? { retry: parsed.retry } : {}),
              ...(typeof parsed.retries === "number" ? { retries: parsed.retries } : {}),
              ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
              ...(parsed.proxyUsername ? { proxyUsername: parsed.proxyUsername } : {}),
              ...(parsed.proxyEndpoint ? { proxyEndpoint: parsed.proxyEndpoint } : {}),
            });
            continue;
          } catch {
            // A malformed diagnostic must never affect the browser process.
          }
        }
        if (rawLine.trim()) {
          emitDebug({
            level: /(?:error|exception|failed|traceback)/i.test(rawLine) ? "error" : "info",
            category: "message",
            message: rawLine,
          });
        }
      }
    });

    proc.stdin.write(input, "utf8");
    proc.stdin.end();

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      killSet?.delete(proc);
      if (stderrBuffer.trim()) {
        emitDebug({
          level: /(?:error|exception|failed|traceback)/i.test(stderrBuffer) ? "error" : "info",
          category: "message",
          message: stderrBuffer,
        });
      }

      // The Python script prints exactly one JSON line to stdout
      const lastLine = stdout.trim().split("\n").filter(Boolean).pop() ?? "";
      try {
        const parsed = JSON.parse(lastLine);
        resolve({
          email,
          status: (parsed.status as BrowserLoginStatus) ?? "unknown",
          category: (parsed.category as BrowserResultCategory) ?? "unknown",
          reason: parsed.reason ?? "No reason returned",
          totpCode: parsed.totpCode ?? totpCode,
          debugScreenshot: parsed.debugScreenshot ?? undefined,
          exitIp: parsed.exitIp ?? undefined,
          initialExitIp: parsed.initialExitIp ?? undefined,
          finalExitIp: parsed.finalExitIp ?? undefined,
          ipChanged: typeof parsed.ipChanged === "boolean" ? parsed.ipChanged : undefined,
          ipChangeReason: parsed.ipChangeReason ?? undefined,
          ipInfo: parsed.ipInfo ?? undefined,
          fingerprint: parsed.fingerprint ?? undefined,
          fingerprintData: parsed.fingerprintData ?? undefined,
          durationMs: typeof parsed.durationMs === "number" ? parsed.durationMs : undefined,
          appPassword: parsed.appPassword ?? undefined,
        });
      } catch {
        const snippet = (stderr || stdout).slice(-400);
        resolve({
          email,
          status: "unknown",
          category: "unknown",
          reason: `Python script exited ${code} without valid JSON.\n${snippet}`,
          totpCode,
        });
      }
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      killSet?.delete(proc);
      resolve({
        email,
        status: "unknown",
        category: "unknown",
        reason: `Failed to spawn Python: ${err.message}`,
        totpCode,
      });
    });
  });
}

// Run tasks with limited parallelism — like an antidetect browser opening
// N tabs at once, each with its own fingerprint/session.
async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  async function worker() {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, worker),
  );
  return results;
}

export async function browserLoginCheck(
  credentials: Array<{ email: string; password: string; totp?: string }>,
  proxy?: string,
  concurrency = 3,
  onAccountComplete?: (result: BrowserLoginResult) => void,
  proxies?: string[],          // rotation list — one proxy per account (round-robin)
  freshProfile = false,        // wipe Chrome profile + fingerprint before each check
  onAccountStart?: (account: BrowserAccountStart) => void,  // fires just before Python spawns (for SSE "checking" badge)
  signal?: AbortSignal,        // abort signal — checked before each new account starts
  onDebug?: (event: BrowserDebugEvent) => void,
  action: "check" | "create_app_password" = "check",
  appPasswordLabel?: string,
): Promise<BrowserLoginResult[]> {
  if (!hasConfiguredProxy(proxy, proxies)) {
    return credentials.map((cred) => ({
      email: cred.email,
      status: "unknown" as const,
      category: "unknown" as const,
      reason: PROXY_REQUIRED_MESSAGE,
      totpCode: null,
    }));
  }

  // Proxy selection: rotation list takes priority over single proxy
  const getProxy = (idx: number): string | undefined => {
    if (proxies && proxies.length > 0) return proxies[idx % proxies.length];
    return proxy;
  };

  // Shared set of live Python child processes.
  // When abort fires (pause/cancel), every in-flight proc is immediately SIGKILLed
  // so the UI transitions out of "PAUSING…" in seconds rather than waiting up to 3 min.
  const killSet = new Set<ChildProcess>();
  const onAbort = () => {
    for (const p of killSet) {
      // SIGTERM (not SIGKILL) — lets Python's _sigterm_cleanup handler run,
      // which calls driver.quit() + xvfb.terminate() before exiting.
      // Without this, Chrome and Xvfb linger as zombies and share the same
      // profile dir on the next run, making Google detection trivial.
      try { p.kill("SIGTERM"); } catch {}
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const tasks = credentials.map(
    (cred, idx) => async () => {
      // Check abort signal before starting a new account.
      if (signal?.aborted) {
        const result: BrowserLoginResult = {
          email: cred.email,
          status: "unknown",
          category: "unknown",
          reason: "Job cancelled by user",
          totpCode: null,
        };
        onAccountComplete?.(result);
        return result;
      }

      const baseProxy = getProxy(idx);
      let result: BrowserLoginResult | null = null;
      let lastPreparedProxy: ReturnType<typeof prepareAccountProxy> | undefined;

      for (let attempt = 0; attempt < MAX_DATACENTER_EXIT_RETRIES; attempt++) {
        if (signal?.aborted) break;

        // Inject a unique sticky-session ID so the entire Chrome login for this
        // account uses ONE fixed exit IP. On automation retries, rotate session +
        // wipe the device profile for a fresh fingerprint.
        const sessionId = randomSessionId();
        const preparedProxy = baseProxy
          ? prepareAccountProxy(baseProxy, sessionId)
          : undefined;
        lastPreparedProxy = preparedProxy;
        const assignedProxy = preparedProxy?.proxyUrl;
        const useFreshProfile = freshProfile || attempt > 0;

        console.log(
          `[BROWSER] Account → proxy slot ${
            proxies && proxies.length > 0 ? (idx % proxies.length) + 1 : "single"
          } | sticky=${preparedProxy?.stickyMode ?? "none"} | session=${preparedProxy?.sessionId ?? "none"} | fresh=${useFreshProfile} | attempt=${attempt + 1}/${MAX_DATACENTER_EXIT_RETRIES}`,
        );

        if (attempt === 0) {
          const proxyDescription = describeProxy(assignedProxy);
          onAccountStart?.({
            email: cred.email,
            sessionId: preparedProxy?.sessionId,
            ...proxyDescription,
          });
          onDebug?.({
            timestamp: Date.now(),
            account: cred.email,
            level: "info",
            category: "account",
            event: "account_start",
            message: action === "create_app_password"
              ? "App Password browser session started"
              : "Account browser check started",
            ...(preparedProxy?.sessionId ? { sessionId: preparedProxy.sessionId } : {}),
            ...proxyDescription,
          });
        }

        result = await checkOneAccount(
          cred.email, cred.password, cred.totp,
          assignedProxy, useFreshProfile,
          preparedProxy?.requiresStableExitIp,
          preparedProxy?.sessionId,
          preparedProxy?.stickyMode,
          action,
          appPasswordLabel,
          killSet,
          onDebug,
        ).catch(
          (err: unknown) => ({
            email: cred.email,
            status: "unknown" as BrowserLoginStatus,
            category: "unknown" as BrowserResultCategory,
            reason: `Browser check failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200)}`,
            totpCode: null,
          }),
        );

        const datacenterExit = isDatacenterExit(result);
        const automationBlock = isAutomationBlock(result);

        if (datacenterExit && attempt < MAX_DATACENTER_EXIT_RETRIES - 1) {
          onDebug?.({
            timestamp: Date.now(),
            account: cred.email,
            level: "warn",
            category: "proxy",
            event: "datacenter_retry",
            message: `Datacenter proxy IP aaya — retry ${attempt + 1}/${MAX_DATACENTER_EXIT_RETRIES} with naya residential exit`,
            retry: attempt + 1,
            retries: MAX_DATACENTER_EXIT_RETRIES,
            ip: result.exitIp,
            ...(preparedProxy?.sessionId ? { sessionId: preparedProxy.sessionId } : {}),
            ...describeProxy(assignedProxy),
          });
          await sleep(1000 + attempt * 500);
          continue;
        }

        if (automationBlock && attempt < MAX_AUTOMATION_RETRIES - 1) {
          onDebug?.({
            timestamp: Date.now(),
            account: cred.email,
            level: "warn",
            category: "account",
            event: "automation_retry",
            message: `Google automation block — retry ${attempt + 1}/${MAX_AUTOMATION_RETRIES} with fresh proxy session + device`,
            retry: attempt + 1,
            retries: MAX_AUTOMATION_RETRIES,
            ...(preparedProxy?.sessionId ? { sessionId: preparedProxy.sessionId } : {}),
            ...describeProxy(assignedProxy),
          });
          await sleep(2000 + attempt * 1500);
          continue;
        }

        break;
      }

      const finalResult = result ?? {
        email: cred.email,
        status: "unknown" as BrowserLoginStatus,
        category: "unknown" as BrowserResultCategory,
        reason: "Browser check did not return a result",
        totpCode: null,
      };

      // Attach session ID so UI can show proof of per-account IP
      const enriched = {
        ...finalResult,
        proxySession: lastPreparedProxy?.sessionId ?? finalResult.proxySession,
      };
      onAccountComplete?.(enriched);
      return enriched;
    },
  );

  try {
    return await runWithConcurrency(tasks, concurrency);
  } finally {
    // Always clean up the abort listener to avoid memory leaks
    signal?.removeEventListener("abort", onAbort);
  }
}
