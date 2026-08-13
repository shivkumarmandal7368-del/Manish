import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VdConfig } from "./store.js";
import { vdLog } from "./store.js";

const exec = promisify(execFile);

const DEFAULT_EMULATOR_SERIAL = "emulator-5555";
const DEFAULT_ADB_SERVER_PORT = "5037";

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
  const { stdout } = await exec("adb", [...adbGlobalArgs(cfg), "-s", serial(cfg), "shell", cmd], { timeout: 60_000 });
  return stdout.trim();
}

async function adb(cfg: VdConfig, args: string[]): Promise<string> {
  const s = serial(cfg);
  const { stdout } = await exec("adb", [...adbGlobalArgs(cfg), "-s", s, ...args], { timeout: 60_000 });
  return stdout.trim();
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

/** Play Store → Add Google account flow. */
export async function openPlayStoreAddAccount(cfg: VdConfig): Promise<void> {
  await adb(cfg, [
    "shell", "am", "start", "-a", "android.settings.ADD_ACCOUNT_SETTINGS",
    "-e", "account_types", "com.google",
  ]);
}

/** Type text on emulator (spaces → %s). */
export async function adbInputText(cfg: VdConfig, text: string): Promise<void> {
  const escaped = text.replace(/ /g, "%s").replace(/(['"\\])/g, "\\$1");
  await adb(cfg, ["shell", "input", "text", escaped]);
}

export async function adbKeyevent(cfg: VdConfig, code: number): Promise<void> {
  await adb(cfg, ["shell", "input", "keyevent", String(code)]);
}
