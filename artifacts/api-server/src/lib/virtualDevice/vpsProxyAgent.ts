import { vdLog } from "./store.js";

const DEFAULT_AGENT_PORT = 9090;
const AGENT_TIMEOUT_MS = 45_000;

export async function applyEmulatorProxy(
  vpsHost: string,
  proxyUrl: string,
  agentPort = DEFAULT_AGENT_PORT,
): Promise<{ exitIp?: string; localPort?: number }> {
  const host = vpsHost.replace(/^https?:\/\//, "").split(":")[0];
  const url = `http://${host}:${agentPort}/set-proxy`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AGENT_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: proxyUrl }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({})) as { error?: string; exitIp?: string; localPort?: number };
    if (!res.ok) {
      const hint = res.status === 404
        ? "VPS proxy-agent purana hai — SSH: proxy-agent.py update + restart (gost 404 fix)"
        : undefined;
      throw new Error(body.error ?? hint ?? `VPS proxy agent failed (HTTP ${res.status})`);
    }
    await vdLog("info", "emulator proxy set", `${host}:${agentPort} exit=${body.exitIp ?? "?"}`);
    return { exitIp: body.exitIp, localPort: body.localPort };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkProxyAgent(vpsHost: string, agentPort = DEFAULT_AGENT_PORT): Promise<boolean> {
  const host = vpsHost.replace(/^https?:\/\//, "").split(":")[0];
  try {
    const res = await fetch(`http://${host}:${agentPort}/health`, { signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch {
    return false;
  }
}
