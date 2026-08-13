import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VdConfig } from "./store.js";
import { vdLog } from "./store.js";

const exec = promisify(execFile);

function serial(cfg: VdConfig): string {
  if (cfg.emulatorSerial) return cfg.emulatorSerial;
  const port = cfg.adbPort ?? "5555";
  return `emulator-${port.replace(/^.*:/, "")}`;
}

export async function adbConnect(cfg: VdConfig): Promise<string> {
  const host = cfg.adbHost?.trim();
  if (!host) throw new Error("ADB host set karo — VPS IP:5555 (Settings mein)");
  const target = host.includes(":") ? host : `${host}:5555`;
  const { stdout } = await exec("adb", ["connect", target], { timeout: 15_000 });
  await vdLog("info", "adb connect", stdout.trim());
  return stdout.trim();
}

async function adb(cfg: VdConfig, args: string[]): Promise<string> {
  const s = serial(cfg);
  const { stdout } = await exec("adb", ["-s", s, ...args], { timeout: 30_000 });
  return stdout.trim();
}

export async function adbDevices(): Promise<string> {
  const { stdout } = await exec("adb", ["devices", "-l"], { timeout: 10_000 });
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
  await adb(cfg, [
    "shell", "am", "start", "-a", "android.intent.action.VIEW",
    "-d", "https://accounts.google.com/signup/v2/webcreateaccount?flowName=GlifWebSignIn&flowEntry=SignUp",
  ]);
  await vdLog("info", "Opened Gmail signup in browser/emulator");
}

/** Type text on emulator (spaces → %s). */
export async function adbInputText(cfg: VdConfig, text: string): Promise<void> {
  const escaped = text.replace(/ /g, "%s").replace(/(['"\\])/g, "\\$1");
  await adb(cfg, ["shell", "input", "text", escaped]);
}

export async function adbKeyevent(cfg: VdConfig, code: number): Promise<void> {
  await adb(cfg, ["shell", "input", "keyevent", String(code)]);
}
