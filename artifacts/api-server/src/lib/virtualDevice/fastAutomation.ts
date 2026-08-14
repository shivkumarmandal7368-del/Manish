import type { VdConfig } from "./store.js";
import { vdLog } from "./store.js";
import {
  checkEmulatorAgent,
  DEFAULT_EMULATOR_AGENT_PORT,
  vpsAgentTapLabel,
  vpsAgentText,
} from "./vpsEmulatorAgent.js";
import { sleep } from "./uiAutomator.js";

let fastHostCache: { host: string; at: number } | null = null;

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

/** VPS FAST tap — preset coords on emulator-agent (9091). */
export async function fastTapLabels(
  cfg: VdConfig,
  host: string,
  labels: string[],
): Promise<boolean> {
  const port = agentPort(cfg);
  for (const label of labels) {
    for (let index = 0; index < 2; index++) {
      try {
        await vpsAgentTapLabel(host, label, port, index);
        await vdLog("info", "fast signup tap", `${label}#${index}`);
        await sleep(450);
        return true;
      } catch {
        await sleep(250);
      }
    }
  }
  return false;
}

export async function fastTypeText(cfg: VdConfig, host: string, text: string): Promise<void> {
  await vpsAgentText(host, text, agentPort(cfg));
  await vdLog("info", "fast signup type", `${text.slice(0, 3)}***`);
  await sleep(400);
}

export async function fastTapNext(cfg: VdConfig, host: string): Promise<boolean> {
  return fastTapLabels(cfg, host, ["Next", "NEXT", "Continue", "CONTINUE"]);
}
