import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VdConfig } from "./store.js";
import { vdLog } from "./store.js";

const exec = promisify(execFile);

const DEFAULT_EMULATOR_SERIAL = "emulator-5555";
const DEFAULT_ADB_SERVER_PORT = "5037";
const ADB_TIMEOUT_MS = 25_000;
const ADB_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

async function withAdbRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= ADB_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (attempt < ADB_RETRIES) {
        await vdLog("warn", "adb retry", `${label} #${attempt}`);
        await sleep(400 * attempt);
      }
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

function parseAdbServer(cfg: VdConfig): { host: string; port: string } | null {
  const raw = cfg.adbHost?.trim();
  if (!raw) return null;
  if (raw.includes(":")) {
    const [host, port] = raw.split(":");
    return { host, port: port || cfg.adbPort || DEFAULT_ADB_SERVER_PORT };
  }
  return { host: raw, port: cfg.adbPort || DEFAULT_ADB_SERVER_PORT };
}

function serial(cfg: VdConfig): string {
  return cfg.emulatorSerial?.trim() || DEFAULT_EMULATOR_SERIAL;
}

/** Pick booted emulator from adb devices (5554 vs 5555 fix). */
export async function resolveEmulatorSerial(cfg: VdConfig): Promise<string> {
  if (cfg.emulatorSerial?.trim()) return cfg.emulatorSerial.trim();

  const out = await adbDevices(cfg);
  const serials = out
    .split("\n")
    .filter(l => /\bemulator-\d+\b/.test(l) && /\bdevice\b/.test(l))
    .map(l => l.split(/\s+/)[0]!)
    .filter(Boolean);

  if (serials.length === 0) {
    throw new Error("VPS pe koi emulator device nahi — android-start.sh chalao");
  }

  for (const s of serials) {
    try {
      const boot = await execFile("adb", [
        ...adbGlobalArgs(cfg), "-s", s, "shell", "getprop", "sys.boot_completed",
      ], { timeout: 10_000 }).then(r => r.stdout.trim());
      if (boot === "1") {
        await vdLog("info", "adb serial", s);
        return s;
      }
    } catch { /* try next */ }
  }

  const picked = serials[serials.length - 1]!;
  await vdLog("info", "adb serial fallback", picked);
  return picked;
}

export async function ensureScreenOn(cfg: VdConfig): Promise<void> {
  try {
    await adbShell(cfg, "input keyevent 224");
  } catch { /* ignore */ }
}

export async function wakeAndUnlock(cfg: VdConfig): Promise<void> {
  await adbShell(cfg, "input keyevent 224");
  await adbShell(cfg, "input keyevent 82");
  try { await adbShell(cfg, "wm dismiss-keyguard"); } catch { /* ignore */ }
  await adbShell(cfg, "input swipe 500 1600 500 600 300");
}

function adbGlobalArgs(cfg: VdConfig): string[] {
  const server = parseAdbServer(cfg);
  if (!server) return [];
  return ["-H", server.host, "-P", server.port];
}

export async function adbConnect(cfg: VdConfig): Promise<string> {
  const server = parseAdbServer(cfg);
  if (!server) throw new Error("ADB host set karo — VPS IP (Settings mein, port 5037)");
  const { stdout } = await exec("adb", [...adbGlobalArgs(cfg), "devices"], { timeout: 15_000 });
  const line = stdout.trim();
  await vdLog("info", "adb server check", `${server.host}:${server.port} | ${line}`);
  if (!line.includes("emulator-") && !line.includes("device")) {
    throw new Error(`VPS pe emulator nahi mila — android-start.sh chalao (${server.host}:${server.port})`);
  }
  return `ADB server OK @ ${server.host}:${server.port}`;
}

export async function adbShell(cfg: VdConfig, cmd: string): Promise<string> {
  return withAdbRetry(async () => {
    const { stdout } = await exec("adb", [...adbGlobalArgs(cfg), "-s", serial(cfg), "shell", cmd], {
      timeout: ADB_TIMEOUT_MS,
    });
    return stdout.trim();
  }, `shell:${cmd.slice(0, 24)}`);
}

/** Multiple shell cmds in ONE adb round-trip (critical for slow remote ADB). */
export async function adbShellBatch(cfg: VdConfig, cmds: string[]): Promise<void> {
  if (cmds.length === 0) return;
  await adbShell(cfg, cmds.join("; "));
}

async function adb(cfg: VdConfig, args: string[]): Promise<string> {
  return withAdbRetry(async () => {
    const s = serial(cfg);
    const { stdout } = await exec("adb", [...adbGlobalArgs(cfg), "-s", s, ...args], {
      timeout: ADB_TIMEOUT_MS,
    });
    return stdout.trim();
  }, `adb:${args.slice(0, 3).join(" ")}`);
}

export async function adbDevices(cfg?: VdConfig): Promise<string> {
  const { stdout } = await exec("adb", [...adbGlobalArgs(cfg ?? {}), "devices", "-l"], { timeout: 10_000 });
  return stdout;
}

export async function checkPlayStore(cfg: VdConfig): Promise<{ booted: boolean; playStore: boolean; gms: boolean }> {
  try {
    const boot = await adb(cfg, ["shell", "getprop", "sys.boot_completed"]);
    const vending = await adb(cfg, ["shell", "pm", "path", "com.android.vending"]);
    const gms = await adb(cfg, ["shell", "pm", "path", "com.google.android.gms"]);
    return {
      booted: boot === "1",
      playStore: vending.includes("package"),
      gms: gms.includes("package"),
    };
  } catch {
    return { booted: false, playStore: false, gms: false };
  }
}

export async function openGmailSignup(cfg: VdConfig): Promise<void> {
  await openPlayStoreAddAccount(cfg);
  await vdLog("info", "Opened Google account signup via Play Store");
}

/** Play Store / Settings → Google account signup. */
export async function openPlayStoreAddAccount(cfg: VdConfig): Promise<void> {
  await wakeAndUnlock(cfg);

  const tries: string[][] = [
    ["shell", "am", "start", "-a", "android.settings.ADD_ACCOUNT_SETTINGS", "-e", "account_types", "com.google"],
    ["shell", "am", "start", "-a", "android.settings.ADD_ACCOUNT_SETTINGS"],
    ["shell", "am", "start", "-n", "com.google.android.gms/com.google.android.gms.auth.uiflows.addaccount.PreAddAccountActivity"],
    ["shell", "am", "start", "-n", "com.android.settings/.accounts.AddAccountSettings"],
  ];

  for (const args of tries) {
    try {
      await adb(cfg, args);
      await vdLog("info", "signup intent", args.slice(-2).join(" "));
      return;
    } catch {
      /* next intent */
    }
  }
}

/** Reliable touch — double swipe-in-place for flaky remote ADB. */
export async function adbTap(cfg: VdConfig, x: number, y: number): Promise<void> {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const cmd = `input swipe ${rx} ${ry} ${rx} ${ry} 50`;
  await adbShell(cfg, cmd);
  await sleep(120);
  await adbShell(cfg, cmd);
}

/** Type text on emulator (spaces → %s). Slow for long strings — use adbPasteText. */
export async function adbInputText(cfg: VdConfig, text: string): Promise<void> {
  const escaped = text.replace(/ /g, "%s").replace(/(['"\\])/g, "\\$1");
  await adb(cfg, ["shell", "input", "text", escaped]);
}

/** Instant paste via clipboard (Android 10+ emulator). */
export async function adbPasteText(cfg: VdConfig, text: string): Promise<void> {
  const safe = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$");
  try {
    await adbShell(cfg, `cmd clipboard set-text "${safe}"`);
    await adbKeyevent(cfg, 279); // KEYCODE_PASTE
    return;
  } catch {
    /* fallback */
  }
  if (text.length <= 24 && /^[\w@.+_-]+$/.test(text)) {
    await adbInputText(cfg, text);
    return;
  }
  const chunks = text.match(/.{1,20}/g) ?? [text];
  for (const chunk of chunks) {
    await adbInputText(cfg, chunk);
  }
}

export async function adbKeyevent(cfg: VdConfig, code: number): Promise<void> {
  await adb(cfg, ["shell", "input", "keyevent", String(code)]);
}

/** Emulator proxy hatao — Google signup se pehle (proxy baad mein lagta hai). */
export async function clearEmulatorProxy(cfg: VdConfig): Promise<void> {
  try {
    await adbShell(cfg, "settings put global http_proxy :0");
    await adbShell(cfg, "settings delete global global_http_proxy_host");
    await adbShell(cfg, "settings delete global global_http_proxy_port");
  } catch {
    /* ignore */
  }
}

export async function getScreenSize(cfg: VdConfig): Promise<{ width: number; height: number }> {
  try {
    const out = await adbShell(cfg, "wm size");
    const m = out.match(/(\d+)x(\d+)/);
    if (m) return { width: +m[1]!, height: +m[2]! };
  } catch { /* fallback */ }
  return { width: 1080, height: 1920 };
}

/** Dismiss soft keyboard — single adb call. */
export async function hideKeyboard(cfg: VdConfig): Promise<void> {
  const { width } = await getScreenSize(cfg);
  await adbShell(cfg, `input tap ${Math.floor(width / 2)} 60; input keyevent 111`);
}

/** Match proxy country — auto time off, fixed TZ. */
export async function setEmulatorTimezone(cfg: VdConfig, timezone: string, locale = "en-US"): Promise<void> {
  const tz = timezone.replace(/"/g, "");
  const loc = locale.replace(/"/g, "");
  try {
    await adbShell(cfg, "settings put global auto_time 0");
    await adbShell(cfg, "settings put global auto_time_zone 0");
  } catch { /* ignore */ }
  await adbShell(cfg, `setprop persist.sys.timezone "${tz}"`);
  try {
    await adbShell(cfg, `setprop persist.sys.locale ${loc}`);
  } catch { /* ignore */ }
  try {
    await adbShell(
      cfg,
      "am broadcast -a android.intent.action.TIMEZONE_CHANGED --ez time-zone-change true",
    );
  } catch { /* ignore */ }
  await vdLog("info", "emulator tz", `${tz} (${loc})`);
}

export async function adbScreenshotPng(cfg: VdConfig): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "adb",
      [...adbGlobalArgs(cfg), "-s", serial(cfg), "exec-out", "screencap", "-p"],
      { encoding: "buffer", maxBuffer: 15 * 1024 * 1024, timeout: 45_000 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout as Buffer);
      },
    );
  });
}
