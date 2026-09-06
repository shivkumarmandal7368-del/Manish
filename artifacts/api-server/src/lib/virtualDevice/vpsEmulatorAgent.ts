import { vdLog } from "./store.js";

export const DEFAULT_EMULATOR_AGENT_PORT = 9091;
const AGENT_TIMEOUT_MS = 30_000;
const SCREENSHOT_TIMEOUT_MS = 45_000;

function vpsHost(raw: string): string {
  return raw.replace(/^https?:\/\//, "").split(":")[0]!;
}

async function agentFetch(
  host: string,
  path: string,
  init?: RequestInit,
  port = DEFAULT_EMULATOR_AGENT_PORT,
  timeoutMs = AGENT_TIMEOUT_MS,
): Promise<Response> {
  const url = `http://${vpsHost(host)}:${port}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkEmulatorAgent(host: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<boolean> {
  try {
    const res = await agentFetch(host, "/health", undefined, port);
    if (!res.ok) return false;
    const body = await res.json().catch(() => ({})) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}

export async function vpsAgentScreenshot(host: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<Buffer> {
  const res = await agentFetch(host, "/screenshot", undefined, port, SCREENSHOT_TIMEOUT_MS);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(err || `VPS emulator-agent screenshot failed (${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function vpsAgentTap(host: string, x: number, y: number, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<void> {
  const res = await agentFetch(host, "/tap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ x, y }),
  }, port);
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `VPS tap failed (${res.status})`);
  }
  await vdLog("info", "vps-agent tap", `${x},${y}`);
}

export async function vpsAgentTapLabel(
  host: string,
  label: string,
  port = DEFAULT_EMULATOR_AGENT_PORT,
  index = 0,
): Promise<void> {
  const res = await agentFetch(host, "/tap-label", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label, index }),
  }, port);
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `VPS tap-label failed (${res.status})`);
  }
}

export async function vpsAgentKey(host: string, key: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<void> {
  const res = await agentFetch(host, "/key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  }, port);
  if (!res.ok) throw new Error(`VPS key failed (${res.status})`);
}

export async function vpsAgentText(host: string, text: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<void> {
  const res = await agentFetch(host, "/text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  }, port);
  if (!res.ok) throw new Error(`VPS text failed (${res.status})`);
}

export async function vpsAgentHideKeyboard(host: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<void> {
  const res = await agentFetch(host, "/hide-keyboard", { method: "POST" }, port);
  if (!res.ok) throw new Error(`VPS hide-keyboard failed (${res.status})`);
}

export async function vpsAgentWake(host: string, port = DEFAULT_EMULATOR_AGENT_PORT): Promise<void> {
  const res = await agentFetch(host, "/wake", { method: "POST" }, port);
  if (!res.ok) {
    await vpsAgentKey(host, "home", port).catch(() => undefined);
  }
}
