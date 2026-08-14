import type { VdConfig } from "./store.js";
import { vdLog } from "./store.js";
import {
  checkEmulatorAgent,
  DEFAULT_EMULATOR_AGENT_PORT,
  vpsAgentTapLabel,
  vpsAgentText,
  vpsAgentWake,
} from "./vpsEmulatorAgent.js";
import { FAST_TAP_PRESETS } from "./fastTap.js";
import { sleep } from "./uiAutomator.js";

let fastHostCache: { host: string; at: number } | null = null;

const PRESET_TRIES = 4;

export async function getFastVpsHost(cfg: VdConfig): Promise<string | null> {
  const host = cfg.adbHost?.trim();
  if (!host) return null;
  const now = Date.now();
  if (fastHostCache && fastHostCache.host === host && now - fastHostCache.at < 45_000) {
    return fastHostCache.host;
  }
  const port = cfg.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT;
  if (await checkEmulatorAgent(host, port)) {
    fastHostCache = { host, at: now };
    return host;
  }
  fastHostCache = null;
  return null;
}

function agentPort(cfg: VdConfig): number {
  return cfg.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT;
}

/** VPS FAST tap — preset coords on emulator-agent (9091). No slow UI dump fallback. */
export async function fastTapLabels(
  cfg: VdConfig,
  host: string,
  labels: string[],
): Promise<boolean> {
  const port = agentPort(cfg);
  for (const label of labels) {
    const key = label.toLowerCase().trim();
    const maxIdx = Math.max(PRESET_TRIES, FAST_TAP_PRESETS[key]?.length ?? 0);
    for (let index = 0; index < maxIdx; index++) {
      try {
        await vpsAgentTapLabel(host, label, port, index);
        await vdLog("info", "fast signup tap", `${label}#${index}`);
        await sleep(400);
        return true;
      } catch {
        await sleep(200);
      }
    }
  }
  return false;
}

export async function fastWake(cfg: VdConfig, host: string): Promise<void> {
  try {
    await vpsAgentWake(host, agentPort(cfg));
    await sleep(300);
  } catch {
    /* ignore */
  }
}

export async function fastTypeText(cfg: VdConfig, host: string, text: string): Promise<void> {
  await vpsAgentText(host, text, agentPort(cfg));
  await vdLog("info", "fast signup type", `${text.slice(0, 3)}***`);
  await sleep(400);
}

export async function fastTapNext(cfg: VdConfig, host: string): Promise<boolean> {
  return fastTapLabels(cfg, host, ["Next", "NEXT", "Continue", "CONTINUE"]);
}

/** Sign-in screen se turant preset taps — koi uiautomator dump nahi. */
export async function runFastSignupFromSignIn(
  cfg: VdConfig,
  host: string,
  task: { firstName?: string; lastName?: string },
): Promise<void> {
  await fastWake(cfg, host);

  if (!await fastTapLabels(cfg, host, ["Create account", "Create an account"])) {
    throw new Error(
      "Create account FAST tap fail — Replit pe: bash scripts/vps-fix-screen.sh 151.247.197.242",
    );
  }
  await sleep(1200);

  if (!await fastTapLabels(cfg, host, ["For my personal use", "For myself"])) {
    throw new Error("For my personal use tap fail — menu khula? dubara START SIGNUP");
  }
  await sleep(1200);

  if (task.firstName) {
    await fastTapLabels(cfg, host, ["First name"]);
    await fastTypeText(cfg, host, task.firstName);
  }
  if (task.lastName) {
    await fastTapLabels(cfg, host, ["Surname", "Last name"]);
    await fastTypeText(cfg, host, task.lastName);
  }
  await fastTapNext(cfg, host);
  await vdLog("info", "signup", "FAST name step done");
}
