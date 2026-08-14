import { loadConfig, loadSession } from "../telegramStore.js";
import { getTelegramLibs, type TelegramClient } from "../telegramLoader.js";
import { formatTelegramError, safeDisconnect } from "../telegramErrors.js";
import { FARMER_DONE_LABELS } from "./gmailCreateParser.js";
import {
  loadVdTasks,
  loadVdConfig,
  saveVdConfig,
  updateVdTask,
  vdLog,
  type VdConfig,
  type VdTask,
} from "./store.js";
import {
  adbConnect,
  adbDevices,
  adbScreenshotPng,
  checkPlayStore,
  resolveEmulatorSerial,
} from "./adbClient.js";
import {
  enterOtpOnSignup,
  enterPhoneOnSignup,
  enterUsernameAndPassword,
  runSignupUntilPhone,
} from "./gmailSignupFlow.js";
import { ingestLatestFarmerTaskOnly, parseLatestFarmerTask } from "./farmerBot.js";
import {
  botOnlyItems,
  clickFarmerNewAccount,
  previewBotReplies,
  toMsgItems,
  waitForFarmerTaskMessages,
} from "./farmerBotTelegram.js";
import { hasConfiguredProxy, PROXY_REQUIRED_MESSAGE } from "../proxyPolicy.js";
import { prepareAccountProxy, randomSessionId, normalizeProxyUrl } from "../proxyAssign.js";
import { applyEmulatorProxy, checkProxyAgent } from "./vpsProxyAgent.js";
import {
  checkEmulatorAgent,
  DEFAULT_EMULATOR_AGENT_PORT,
  vpsAgentHideKeyboard,
  vpsAgentKey,
  vpsAgentScreenshot,
  vpsAgentTap,
  vpsAgentTapLabel,
  vpsAgentText,
} from "./vpsEmulatorAgent.js";
import { localeForProxy, timezoneForProxy } from "./emulatorTimezone.js";
import { adbQueueStream, adbQueueUser, isStreamPaused } from "./adbQueue.js";
import { cacheJpegFrame, clearScreenshotCache, getCachedJpegFrame, getEmulatorScreenshotJpeg, pngBufferToJpeg } from "./screenshot.js";
import type { Response } from "express";

export const VIRTUAL_DEVICE_VERSION = 25;

let emulatorCfgCache: { cfg: VdConfig; at: number } | null = null;

export function clearEmulatorCfgCache(): void {
  emulatorCfgCache = null;
  fastVpsCache = null;
}

let fastVpsCache: { host: string; at: number } | null = null;

/** VPS local emulator-agent (9091) — fast like VMOS; no remote adb -H from Replit. */
async function resolveFastVpsHost(config: VdConfig): Promise<string | null> {
  const host = config.adbHost?.trim();
  if (!host) return null;
  const port = config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT;
  const now = Date.now();
  if (fastVpsCache && fastVpsCache.host === host && now - fastVpsCache.at < 45_000) {
    return fastVpsCache.host;
  }
  if (await checkEmulatorAgent(host, port)) {
    fastVpsCache = { host, at: now };
    return host;
  }
  fastVpsCache = null;
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function farmerBotEntity(client: TelegramClient, vdConfig: VdConfig) {
  const bot = vdConfig.farmerBot?.trim().replace(/^@/, "");
  if (!bot) throw new Error("Gmail Farmer bot username set karo — bot profile se @username copy karo");
  return client.getEntity(bot);
}

async function clickFarmerDone(client: TelegramClient, entity: unknown): Promise<void> {
  for (const label of FARMER_DONE_LABELS) {
    try {
      await client.sendMessage(entity as Parameters<TelegramClient["sendMessage"]>[0], { message: label });
      await vdLog("info", "farmer done", label);
      return;
    } catch { /* next */ }
  }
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
    throw new Error(
      "VPS proxy-agent OFF hai — phone se JuiceSSH kholo, VPS login karo, phir chalao: bash /root/virtual-device/scripts/vps-fix-proxy.sh",
    );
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

function formatVdError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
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

  const emulatorAgentOk = config.adbHost
    ? await checkEmulatorAgent(config.adbHost, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT)
    : false;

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
    emulatorAgentOk,
    controlMode: emulatorAgentOk ? "vps-fast" : config.adbHost ? "remote-adb-slow" : "none",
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

async function syncEmulatorTimezone(config: VdConfig): Promise<string | undefined> {
  if (!config.adbHost) return undefined;
  const proxy = resolveBaseProxy(config);
  const tz = timezoneForProxy(proxy);
  const loc = localeForProxy(proxy);
  const { setEmulatorTimezone } = await import("./adbClient.js");
  const serial = await resolveEmulatorSerial(config);
  await setEmulatorTimezone({ ...config, emulatorSerial: serial }, tz, loc);
  return tz;
}

export async function connectEmulator(): Promise<{
  message: string;
  emulator: Awaited<ReturnType<typeof checkPlayStore>>;
  timezone?: string;
}> {
  clearEmulatorCfgCache();
  let config = await loadVdConfig();
  await adbConnect(config);
  const serial = await resolveEmulatorSerial(config);
  config = await saveVdConfig({ ...config, emulatorSerial: serial });
  const emulator = await checkPlayStore(config);
  let tz: string | undefined;
  try {
    if (hasConfiguredProxy(config.proxy, config.proxies)) {
      tz = await syncEmulatorTimezone(config);
    }
  } catch (e) {
    await vdLog("warn", "tz sync", e instanceof Error ? e.message : String(e));
  }
  const tzNote = tz ? ` | TZ ${tz}` : "";
  return { message: `ADB OK — ${serial}${tzNote}`, emulator, timezone: tz };
}

export async function getEmulatorScreenshotPng(): Promise<Buffer> {
  const config = await loadVdConfig();
  if (!config.adbHost) throw new Error("VPS IP set karo");
  const fast = await resolveFastVpsHost(config);
  if (fast) {
    return vpsAgentScreenshot(fast, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
  }
  const serial = await resolveEmulatorSerial(config);
  const buf = await adbQueueStream(() => adbScreenshotPng({ ...config, emulatorSerial: serial }));
  if (!buf) throw new Error("Busy — thodi der baad try karo");
  return buf;
}

/** JPEG for phone UI polling (smaller than PNG). */
export async function getEmulatorScreenshotJpegBuffer(): Promise<Buffer> {
  const cached = getCachedJpegFrame();
  if (cached) return cached;

  const config = await loadVdConfig();
  if (!config.adbHost) throw new Error("VPS IP set karo — Save + Connect");
  const fast = await resolveFastVpsHost(config);
  let jpeg: Buffer;
  if (fast) {
    const png = await vpsAgentScreenshot(fast, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
    jpeg = await pngBufferToJpeg(png);
  } else {
    const serial = await resolveEmulatorSerial(config);
    const buf = await adbQueueStream(() => getEmulatorScreenshotJpeg({ ...config, emulatorSerial: serial }));
    if (!buf) throw new Error("Busy — thodi der baad try karo");
    jpeg = buf;
  }
  cacheJpegFrame(jpeg);
  return jpeg;
}

/** SSE live screen — ~1.2 FPS JPEG stream (real-phone feel). */
export function streamEmulatorLive(res: Response, onClose: () => void): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let alive = true;
  const stop = () => { alive = false; onClose(); };

  const send = (data: object) => {
    if (!alive) return;
    try {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
      if (typeof (res as Response & { flush?: () => void }).flush === "function") {
        (res as Response & { flush: () => void }).flush();
      }
    } catch { stop(); }
  };

  const loop = async () => {
    while (alive) {
      try {
        const config = await loadVdConfig();
        const fast = await resolveFastVpsHost(config);
        if (fast && !isStreamPaused()) {
          const png = await vpsAgentScreenshot(fast, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
          const jpeg = await pngBufferToJpeg(png);
          cacheJpegFrame(jpeg);
          send({ type: "frame", b64: jpeg.toString("base64"), t: Date.now(), mode: "vps-fast" });
        } else if (!isStreamPaused()) {
          const cfg = await emulatorCfg();
          const jpeg = await adbQueueStream(() => getEmulatorScreenshotJpeg(cfg));
          if (jpeg) {
            cacheJpegFrame(jpeg);
            send({ type: "frame", b64: jpeg.toString("base64"), t: Date.now(), mode: "remote-adb" });
          }
        }
      } catch (err: unknown) {
        send({ type: "error", message: err instanceof Error ? err.message : String(err) });
      }
      await sleep(isStreamPaused() ? 1500 : 800);
    }
    try { res.end(); } catch { /* closed */ }
  };

  void loop();
  res.on("close", stop);
}

async function emulatorCfg(): Promise<VdConfig> {
  const config = await loadVdConfig();
  if (!config.adbHost) throw new Error("VPS IP set karo — pehle Save + Connect");
  const now = Date.now();
  if (
    emulatorCfgCache
    && emulatorCfgCache.cfg.adbHost === config.adbHost
    && now - emulatorCfgCache.at < 120_000
  ) {
    return emulatorCfgCache.cfg;
  }
  const serial = config.emulatorSerial?.trim() || await resolveEmulatorSerial(config);
  const cfg = { ...config, emulatorSerial: serial };
  emulatorCfgCache = { cfg, at: now };
  return cfg;
}

export async function emulatorTap(x: number, y: number): Promise<void> {
  const config = await loadVdConfig();
  clearScreenshotCache();
  const fast = await resolveFastVpsHost(config);
  if (fast) {
    await vpsAgentTap(fast, x, y, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
    return;
  }
  const { adbTap, ensureScreenOn } = await import("./adbClient.js");
  await adbQueueUser(async () => {
    const cfg = await emulatorCfg();
    await ensureScreenOn(cfg);
    await adbTap(cfg, x, y);
    await vdLog("info", "manual tap", `${x},${y}`);
  });
}

/** Fast tap — preset coords; retries alternate position on common buttons. */
export async function emulatorTapLabel(label: string): Promise<{ ok: boolean; label: string; method?: string }> {
  const config = await loadVdConfig();
  clearScreenshotCache();
  const fast = await resolveFastVpsHost(config);
  const port = config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT;
  if (fast) {
    for (let index = 0; index < 2; index++) {
      try {
        await vpsAgentTapLabel(fast, label, port, index);
        return { ok: true, label, method: `vps-fast${index}` };
      } catch {
        /* try alternate preset */
      }
    }
  }
  try {
    return await adbQueueUser(async () => {
      const cfg = await emulatorCfg();
      const { ensureScreenOn } = await import("./adbClient.js");
      const { fastTapLabel } = await import("./fastTap.js");
      await ensureScreenOn(cfg);
      return fastTapLabel(cfg, label, 0);
    });
  } catch {
    return adbQueueUser(async () => {
      const cfg = await emulatorCfg();
      const { fastTapLabel } = await import("./fastTap.js");
      return fastTapLabel(cfg, label, 1);
    });
  }
}

export async function emulatorHideKeyboard(): Promise<void> {
  const config = await loadVdConfig();
  clearScreenshotCache();
  const fast = await resolveFastVpsHost(config);
  if (fast) {
    await vpsAgentHideKeyboard(fast, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
    return;
  }
  const { hideKeyboard } = await import("./adbClient.js");
  const cfg = await emulatorCfg();
  await adbQueueUser(() => hideKeyboard(cfg));
}

export async function syncEmulatorTimezoneFromProxy(): Promise<{ timezone: string; locale: string }> {
  const config = await loadVdConfig();
  if (!config.adbHost) throw new Error("VPS IP set karo");
  if (!hasConfiguredProxy(config.proxy, config.proxies)) {
    throw new Error("Proxy set karo — timezone proxy country se match hogi");
  }
  const proxy = resolveBaseProxy(config);
  const timezone = timezoneForProxy(proxy);
  const locale = localeForProxy(proxy);
  await syncEmulatorTimezone(config);
  return { timezone, locale };
}

const KEY_CODES: Record<string, number> = {
  back: 4,
  home: 3,
  enter: 66,
  menu: 82,
  tab: 61,
};

export async function emulatorKey(key: string): Promise<void> {
  const config = await loadVdConfig();
  const fast = await resolveFastVpsHost(config);
  clearScreenshotCache();
  if (fast) {
    await vpsAgentKey(fast, key, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
    return;
  }
  const { adbKeyevent } = await import("./adbClient.js");
  const code = KEY_CODES[key.toLowerCase()];
  if (!code) throw new Error(`Unknown key: ${key}`);
  const cfg = await emulatorCfg();
  await adbQueueUser(() => adbKeyevent(cfg, code));
}

export async function emulatorTypeText(text: string): Promise<void> {
  const config = await loadVdConfig();
  const fast = await resolveFastVpsHost(config);
  clearScreenshotCache();
  if (fast) {
    await vpsAgentText(fast, text, config.emulatorAgentPort ?? DEFAULT_EMULATOR_AGENT_PORT);
    return;
  }
  const { adbPasteText } = await import("./adbClient.js");
  const cfg = await emulatorCfg();
  await adbQueueUser(() => adbPasteText(cfg, text));
}

export async function emulatorOpenSignup(): Promise<void> {
  const { clearEmulatorProxy, openPlayStoreAddAccount } = await import("./adbClient.js");
  const cfg = await emulatorCfg();
  await clearEmulatorProxy(cfg);
  await openPlayStoreAddAccount(cfg);
}

/** User ne manually signup kar liya — ab OTP step. */
export async function markTaskAwaitingOtp(taskId: string): Promise<VdTask> {
  const task = await loadVdTasks().then(ts => ts.find(t => t.id === taskId));
  if (!task) throw new Error("Task not found");
  const updated = await updateVdTask(taskId, { status: "awaiting_otp", error: undefined });
  return updated ?? task;
}

export async function syncGmailCreateFromTelegram(): Promise<{
  scanned: number;
  added: number;
  skipped: number;
}> {
  throw new Error("SYNC band hai — sirf NEW TASK use karo (har baar naya task)");
}

/** Gmail Farmer PRO: pehle chat mein existing task load karo, warna + New Account. */
export async function requestFarmerTask(): Promise<{
  added: number;
  email?: string;
  message: string;
  taskId?: string;
}> {
  const vdConfig = await loadVdConfig();
  const client = await buildTelegramClient();
  try {
    const entity = await farmerBotEntity(client, vdConfig);

    // Pehle check — user ne Telegram mein manually task le liya ho?
    const existingBatch = await client.getMessages(entity, { limit: 25 });
    const existingItems = botOnlyItems(toMsgItems(existingBatch));
    if (parseLatestFarmerTask(existingItems)) {
      const loaded = await ingestLatestFarmerTaskOnly(existingItems);
      if (loaded.task) {
        await vdLog("info", "farmer existing task", loaded.task.email);
        return {
          added: 1,
          email: loaded.task.email,
          taskId: loaded.task.id,
          message: `Task mil gaya: ${loaded.task.email}`,
        };
      }
    }

    const recent = await client.getMessages(entity, { limit: 15 });
    const menuLabel = await clickFarmerNewAccount(client, entity, recent);
    await vdLog("info", "farmer menu click", menuLabel);

    const items = await waitForFarmerTaskMessages(
      client,
      entity,
      msgs => parseLatestFarmerTask(msgs) !== null,
      { timeoutMs: 40_000, pollMs: 2_000 },
    );

    const { task } = await ingestLatestFarmerTaskOnly(items);
    if (!task) {
      const hint = previewBotReplies(items);
      const detail = hint
        ? `Bot reply: ${hint}`
        : "Bot ne koi reply nahi diya — channel join karo (@gfprocom) phir dubara try karo";
      return { added: 0, message: `Naya task nahi mila — ${detail}` };
    }

    await vdLog("info", "farmer new task", task.email);
    return {
      added: 1,
      email: task.email,
      taskId: task.id,
      message: `Naya task: ${task.email}`,
    };
  } finally {
    await safeDisconnect(client);
  }
}

export async function startGmailCreateJob(taskId: string, phone: string): Promise<VdTask> {
  let config = await loadVdConfig();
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
    const serial = await resolveEmulatorSerial(config);
    config = { ...config, emulatorSerial: serial };
    await saveVdConfig(config);

    const agentPort = await ensureEmulatorReady(config);

    // Pehle Google signup screen (bina proxy) — proxy phone se pehle lagta hai
    await runSignupUntilPhone(config, task);

    const exitIp = await applyTaskProxy(config, prepared.proxyUrl, agentPort);

    await updateVdTask(taskId, {
      proxyUrl: prepared.proxyUrl,
      proxySession: prepared.sessionId,
      exitIp,
    });

    await enterPhoneOnSignup(config, phone);
    await updateVdTask(taskId, { status: "awaiting_otp", phone });
    const updated = await updateVdTask(taskId, {});
    return updated ?? task;
  } catch (err: unknown) {
    const message = formatVdError(err);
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
    await applyTaskProxy(config, task.proxyUrl, agentPort);

    await enterOtpOnSignup(config, clean);
    await enterUsernameAndPassword(config, task);

    // Bot pe Done click
    const vdConfig = await loadVdConfig();
    const client = await buildTelegramClient();
    try {
      const entity = await farmerBotEntity(client, vdConfig);
      await clickFarmerDone(client, entity);
    } finally {
      await safeDisconnect(client);
    }

    await vdLog("info", "signup complete", `task=${taskId} ip=${task.exitIp ?? "?"}`);
    const updated = await updateVdTask(taskId, {
      status: "completed",
      otp: clean,
      error: undefined,
    });
    return updated ?? task;
  } catch (err: unknown) {
    const message = formatVdError(err);
    await updateVdTask(taskId, { status: "failed", error: message });
    throw new Error(message);
  }
}
