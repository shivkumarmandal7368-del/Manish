import { loadConfig, loadSession } from "../telegramStore.js";
import { getTelegramLibs, type TelegramClient } from "../telegramLoader.js";
import { formatTelegramError, safeDisconnect } from "../telegramErrors.js";
import { parseGmailCreateMessages, FARMER_NEW_ACCOUNT_LABELS, type TelegramMsgItem } from "./gmailCreateParser.js";
import {
  appendVdProcessedIds,
  loadVdProcessedIds,
  loadVdTasks,
  loadVdConfig,
  saveVdConfig,
  updateVdTask,
  upsertVdTasks,
  vdLog,
  type VdConfig,
  type VdTask,
} from "./store.js";
import {
  adbConnect,
  adbDevices,
  adbInputText,
  adbKeyevent,
  checkPlayStore,
  openGmailSignup,
} from "./adbClient.js";
import { hasConfiguredProxy, PROXY_REQUIRED_MESSAGE } from "../proxyPolicy.js";
import { prepareAccountProxy, randomSessionId, normalizeProxyUrl } from "../proxyAssign.js";
import { applyEmulatorProxy, checkProxyAgent } from "./vpsProxyAgent.js";

export const VIRTUAL_DEVICE_VERSION = 4;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function farmerBotEntity(client: TelegramClient, vdConfig: VdConfig) {
  const bot = vdConfig.farmerBot?.trim().replace(/^@/, "");
  if (!bot) throw new Error("Gmail Farmer bot username set karo — bot profile se @username copy karo");
  return client.getEntity(bot);
}

async function ingestFarmerMessages(
  client: TelegramClient,
  entity: unknown,
  limit: number,
): Promise<{ scanned: number; added: number; skipped: number; latestEmail?: string }> {
  const processedIds = await loadVdProcessedIds();
  const messages = await client.getMessages(entity as Parameters<TelegramClient["getMessages"]>[0], { limit });
  const items: TelegramMsgItem[] = messages.map(m => ({
    id: m.id ?? 0,
    text: messageText(m as { text?: string; message?: string | null; rawText?: string }),
    date: m.date,
  })).filter(i => i.id > 0);

  const { tasks, scanned, skipped } = parseGmailCreateMessages(items, processedIds);
  const added = await upsertVdTasks(tasks.map(t => ({
    id: t.id,
    messageId: t.messageId,
    email: t.email,
    password: t.password,
    firstName: t.firstName,
    lastName: t.lastName,
    recoveryEmail: t.recoveryEmail,
    dateOfBirth: t.dateOfBirth,
    registrationId: t.registrationId,
  })));

  if (tasks.length > 0) {
    await appendVdProcessedIds(tasks.map(t => t.messageId));
  }

  return { scanned, added, skipped, latestEmail: tasks[0]?.email };
}

function resolveBaseProxy(config: VdConfig): string {
  const single = config.proxy?.trim();
  if (single) return single;
  const first = config.proxies?.find(p => p?.trim());
  if (first) return first.trim();
  throw new Error(PROXY_REQUIRED_MESSAGE);
}

async function ensureEmulatorReady(config: VdConfig): Promise<number> {
  await adbConnect(config);
  const emu = await checkPlayStore(config);
  if (!emu.booted || !emu.playStore) {
    throw new Error("Emulator offline ya Play Store missing — VPS pe android-start.sh chalao");
  }
  const agentPort = config.proxyAgentPort ?? 9090;
  const agentOk = await checkProxyAgent(config.adbHost!, agentPort);
  if (!agentOk) {
    throw new Error(`VPS proxy-agent offline — SSH: bash /root/virtual-device/scripts/proxy-agent-start.sh (port ${agentPort})`);
  }
  return agentPort;
}

/** Apply sticky proxy — same URL = same IP for full account flow. */
async function applyTaskProxy(
  config: VdConfig,
  proxyUrl: string,
  agentPort: number,
): Promise<string | undefined> {
  const { exitIp } = await applyEmulatorProxy(config.adbHost!, proxyUrl, agentPort);
  return exitIp;
}

function messageText(m: { text?: string; message?: string | null; rawText?: string }): string {
  return (m.text ?? m.message ?? m.rawText ?? "").toString();
}

async function buildTelegramClient(): Promise<TelegramClient> {
  const config = await loadConfig();
  if (!config) throw new Error("Telegram config missing — pehle TELEGRAM → EXCEL tab se login karo");
  const session = await loadSession();
  if (!session) throw new Error("Telegram session missing — pehle TELEGRAM tab se auth karo");

  const { TelegramClient, StringSession } = getTelegramLibs();
  const client = new TelegramClient(
    new StringSession(session),
    config.apiId,
    config.apiHash,
    { connectionRetries: 5, timeout: 20 },
  );
  await client.connect();
  if (!(await client.isUserAuthorized())) {
    await safeDisconnect(client);
    throw new Error("Telegram login pending");
  }
  return client;
}

export async function getVirtualDeviceStatus() {
  const config = await loadVdConfig();
  const tasks = await loadVdTasks();
  let devices = "";
  let emulator: { booted: boolean; playStore: boolean; gms: boolean } | null = null;
  try {
    devices = await adbDevices(config);
    if (config.adbHost) {
      emulator = await checkPlayStore(config);
    }
  } catch {
    // adb not installed on API host — expected on Replit
  }

  return {
    version: VIRTUAL_DEVICE_VERSION,
    config,
    taskCount: tasks.length,
    pendingCount: tasks.filter(t => t.status === "pending").length,
    tasks: tasks.slice(0, 50),
    adbDevices: devices,
    emulator,
    proxyAgentOk: config.adbHost
      ? await checkProxyAgent(config.adbHost, config.proxyAgentPort ?? 9090)
      : false,
  };
}

export async function saveVirtualDeviceConfig(patch: VdConfig): Promise<VdConfig> {
  const current = await loadVdConfig();
  const next = { ...current, ...patch };
  if (next.proxy) {
    try { next.proxy = normalizeProxyUrl(next.proxy); } catch { /* keep raw */ }
  }
  if (next.proxies?.length) {
    next.proxies = next.proxies.map(p => {
      try { return normalizeProxyUrl(p); } catch { return p; }
    });
  }
  await saveVdConfig(next);
  await vdLog("info", "config saved", JSON.stringify({ ...next, proxy: next.proxy ? "[set]" : undefined }));
  return next;
}

export async function connectEmulator(): Promise<{ message: string; emulator: Awaited<ReturnType<typeof checkPlayStore>> }> {
  const config = await loadVdConfig();
  const msg = await adbConnect(config);
  const emulator = await checkPlayStore(config);
  return { message: msg, emulator };
}

export async function syncGmailCreateFromTelegram(limit = 5000): Promise<{
  scanned: number;
  added: number;
  skipped: number;
}> {
  const tgConfig = await loadConfig();
  if (!tgConfig) throw new Error("Telegram config missing");

  const vdConfig = await loadVdConfig();
  const client = await buildTelegramClient();
  try {
    const entity = vdConfig.farmerBot?.trim()
      ? await farmerBotEntity(client, vdConfig)
      : await client.getEntity(tgConfig.chatTarget);

    const result = await ingestFarmerMessages(client, entity, limit);
    await vdLog("info", "telegram sync", `scanned=${result.scanned} added=${result.added}`);
    return { scanned: result.scanned, added: result.added, skipped: result.skipped };
  } finally {
    await safeDisconnect(client);
  }
}

/** Gmail Farmer PRO: /start → New Account → parse latest task. */
export async function requestFarmerTask(): Promise<{
  added: number;
  email?: string;
  message: string;
}> {
  const vdConfig = await loadVdConfig();
  const client = await buildTelegramClient();
  try {
    const entity = await farmerBotEntity(client, vdConfig);

    await client.sendMessage(entity, { message: "/start" });
    await sleep(2000);

    for (const label of FARMER_NEW_ACCOUNT_LABELS) {
      try {
        await client.sendMessage(entity, { message: label });
        break;
      } catch {
        /* try next label */
      }
    }
    await sleep(5000);

    const result = await ingestFarmerMessages(client, entity, 15);
    if (result.added === 0) {
      return {
        added: 0,
        message: "Task nahi mila — bot ne reply diya? SYNC try karo ya bot username check karo",
      };
    }

    await vdLog("info", "farmer new task", result.latestEmail ?? "");
    return {
      added: result.added,
      email: result.latestEmail,
      message: `Task mila: ${result.latestEmail ?? "ok"}`,
    };
  } finally {
    await safeDisconnect(client);
  }
}

export async function startGmailCreateJob(taskId: string, phone: string): Promise<VdTask> {
  const config = await loadVdConfig();
  if (!config.adbHost) throw new Error("VPS IP set karo (Settings mein)");
  if (!hasConfiguredProxy(config.proxy, config.proxies)) {
    throw new Error(PROXY_REQUIRED_MESSAGE);
  }

  const tasks = await loadVdTasks();
  const task = tasks.find(t => t.id === taskId);
  if (!task) throw new Error("Task not found");

  const inFlight = tasks.some(t =>
    t.id !== taskId && (t.status === "running" || t.status === "awaiting_otp"),
  );
  if (inFlight) {
    throw new Error("Pehle current account complete karo (OTP submit) — tab nayi IP milegi");
  }

  const baseProxy = resolveBaseProxy(config);
  // Ek proxy + sticky session: naya session = nayi IP, sirf naye account ke liye
  const reuseProxy = task.proxyUrl && task.status === "awaiting_otp";
  const prepared = reuseProxy
    ? { proxyUrl: task.proxyUrl!, sessionId: task.proxySession ?? "reuse" }
    : prepareAccountProxy(baseProxy, randomSessionId());

  await updateVdTask(taskId, { status: "running", phone });

  try {
    const agentPort = await ensureEmulatorReady(config);
    const exitIp = await applyTaskProxy(config, prepared.proxyUrl, agentPort);

    await updateVdTask(taskId, {
      proxyUrl: prepared.proxyUrl,
      proxySession: prepared.sessionId,
      exitIp,
    });

    await openGmailSignup(config);
    await updateVdTask(taskId, { status: "awaiting_otp", phone });
    const updated = await updateVdTask(taskId, {});
    return updated ?? task;
  } catch (err: unknown) {
    const message = formatTelegramError(err);
    await updateVdTask(taskId, { status: "failed", error: message });
    throw new Error(message);
  }
}

export async function submitGmailCreateOtp(taskId: string, otp: string): Promise<VdTask> {
  const config = await loadVdConfig();
  const task = await loadVdTasks().then(ts => ts.find(t => t.id === taskId));
  if (!task) throw new Error("Task not found");
  if (!task.proxyUrl) throw new Error("Pehle START SIGNUP dabao — proxy session set nahi hai");

  const clean = otp.replace(/\D/g, "");
  if (clean.length < 4) throw new Error("OTP kam se kam 4 digits");

  try {
    const agentPort = await ensureEmulatorReady(config);
    // OTP step — wahi sticky IP, naya session nahi
    await applyTaskProxy(config, task.proxyUrl, agentPort);

    await adbInputText(config, clean);
    await adbKeyevent(config, 66); // ENTER
    await vdLog("info", "otp submitted", `task=${taskId} ip=${task.exitIp ?? "?"}`);
    const updated = await updateVdTask(taskId, {
      status: "completed",
      otp: clean,
      error: undefined,
    });
    return updated ?? task;
  } catch (err: unknown) {
    const message = formatTelegramError(err);
    await updateVdTask(taskId, { status: "failed", error: message });
    throw new Error(message);
  }
}
