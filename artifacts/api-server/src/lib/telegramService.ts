import {
  loadConfig,
  loadSession,
  saveConfig,
  saveSession,
  loadAuthState,
  saveAuthState,
  loadProcessedIds,
  appendProcessedIds,
  excelExists,
  type TelegramConfig,
} from "./telegramStore.js";
import { appendRowsToExcel, readExcelPreview } from "./telegramExcel.js";
import { parseTaskMessages, toMessageItems } from "./telegramMessageParser.js";
import { getTelegramLibs, type TelegramClient } from "./telegramLoader.js";
import { formatTelegramError, safeDisconnect } from "./telegramErrors.js";

let pendingAuthClient: TelegramClient | null = null;

async function disconnectPendingAuth(): Promise<void> {
  if (pendingAuthClient) {
    try { await pendingAuthClient.disconnect(); } catch { /* ignore */ }
    pendingAuthClient = null;
  }
}

async function getConfigOrThrow(): Promise<TelegramConfig> {
  const config = await loadConfig();
  if (!config) throw new Error("Telegram config missing — API ID, API Hash, aur chat target set karo");
  return config;
}

async function buildClient(config: TelegramConfig): Promise<TelegramClient> {
  const { TelegramClient, StringSession } = getTelegramLibs();
  const session = await loadSession();
  const client = new TelegramClient(
    new StringSession(session),
    config.apiId,
    config.apiHash,
    { connectionRetries: 5 },
  );
  await client.connect();
  return client;
}

async function persistSession(client: TelegramClient): Promise<void> {
  const saved = client.session.save() as unknown as string;
  if (saved) await saveSession(saved);
}

export async function getTelegramStatus() {
  const config = await loadConfig();
  const authState = await loadAuthState();
  const hasExcel = await excelExists();
  const preview = hasExcel ? await readExcelPreview(5) : { total: 0, rows: [] as string[][] };
  const processedCount = (await loadProcessedIds()).size;

  let authorized = false;
  if (config) {
    try {
      const client = await buildClient(config);
      authorized = await client.isUserAuthorized();
      await safeDisconnect(client);
    } catch {
      authorized = false;
    }
  }

  return {
    configured: Boolean(config),
    authorized,
    authStep: authState.step,
    chatTarget: config?.chatTarget ?? null,
    phone: config?.phone ?? null,
    excelRowCount: preview.total,
    processedMessageCount: processedCount,
    recentRows: preview.rows,
    lastError: authState.lastError ?? null,
  };
}

export async function saveTelegramConfig(input: {
  apiId: number;
  apiHash: string;
  chatTarget: string;
  phone?: string;
}): Promise<void> {
  const existing = await loadConfig();
  await saveConfig({
    apiId: input.apiId,
    apiHash: input.apiHash,
    chatTarget: input.chatTarget.replace(/^@/, ""),
    phone: input.phone ?? existing?.phone,
  });

  const auth = await loadAuthState();
  const nextStep = input.phone ? "needs_phone" : auth.step;
  await saveAuthState({
    ...auth,
    step: auth.step === "ready" ? "ready" : (input.phone ? "needs_code" : nextStep),
    lastError: undefined,
  });
}

export async function sendTelegramCode(phone: string): Promise<{ ok: true }> {
  const config = await getConfigOrThrow();
  const client = await buildClient(config);

  try {
    const result = await client.sendCode(
      { apiId: config.apiId, apiHash: config.apiHash },
      phone,
    );

    await saveConfig({ ...config, phone });
    await saveAuthState({
      step: "needs_code",
      phone,
      phoneCodeHash: result.phoneCodeHash,
    });

    return { ok: true };
  } catch (err: unknown) {
    const message = formatTelegramError(err);
    await saveAuthState({ step: "needs_phone", phone, lastError: message });
    throw new Error(message);
  } finally {
    await safeDisconnect(client);
  }
}

export async function verifyTelegramCode(code: string): Promise<{ needsPassword: boolean }> {
  const { Api } = getTelegramLibs();
  const config = await getConfigOrThrow();
  const auth = await loadAuthState();
  if (!auth.phone || !auth.phoneCodeHash) {
    throw new Error("Pehle phone number se code bhejo");
  }

  const client = await buildClient(config);

  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: auth.phone,
        phoneCodeHash: auth.phoneCodeHash,
        phoneCode: code,
      }),
    );
    await persistSession(client);
    await saveAuthState({ step: "ready", phone: auth.phone });
    return { needsPassword: false };
  } catch (err: unknown) {
    const errorMessage = formatTelegramError(err);

    if ((err as { errorMessage?: string })?.errorMessage === "SESSION_PASSWORD_NEEDED"
      || errorMessage.includes("SESSION_PASSWORD_NEEDED")) {
      pendingAuthClient = client;
      await saveAuthState({ ...auth, step: "needs_password", lastError: undefined });
      return { needsPassword: true };
    }

    await saveAuthState({ ...auth, lastError: errorMessage });
    throw new Error(errorMessage);
  } finally {
    if (pendingAuthClient !== client) {
      await safeDisconnect(client);
    }
  }
}

export async function verifyTelegramPassword(password: string): Promise<void> {
  const config = await getConfigOrThrow();
  const auth = await loadAuthState();
  if (!auth.phone) throw new Error("Phone number missing");

  const client = pendingAuthClient ?? await buildClient(config);

  try {
    await client.signInWithPassword(
      { apiId: config.apiId, apiHash: config.apiHash },
      {
        password: async () => password,
        onError: (err) => { throw err; },
      },
    );
    await persistSession(client);
    await saveAuthState({ step: "ready", phone: auth.phone });
  } catch (err: unknown) {
    const message = formatTelegramError(err);
    await saveAuthState({ ...auth, step: "needs_password", lastError: message });
    throw new Error(message);
  } finally {
    pendingAuthClient = null;
    await safeDisconnect(client);
  }
}

export async function syncTelegramMessages(limit = 200): Promise<{
  scanned: number;
  appended: number;
  skippedDuplicates: number;
}> {
  const config = await getConfigOrThrow();
  const client = await buildClient(config);

  if (!(await client.isUserAuthorized())) {
    await safeDisconnect(client);
    throw new Error("Telegram login pending — pehle authentication complete karo");
  }

  try {
    const entity = await client.getEntity(config.chatTarget);
    const messages = await client.getMessages(entity, { limit });
    const processedIds = await loadProcessedIds();

    const imageBuffers = new Map<number, Buffer>();
    for (const msg of messages) {
      if (!msg.id || processedIds.has(msg.id)) continue;
      if (msg.photo) {
        const buffer = await client.downloadMedia(msg, {});
        if (buffer && Buffer.isBuffer(buffer)) {
          imageBuffers.set(msg.id, buffer);
        }
      }
    }

    const items = toMessageItems(messages, imageBuffers);
    const rows = await parseTaskMessages(items, processedIds);

    const appended = await appendRowsToExcel(rows);
    const allIds = rows.flatMap(r => r.messageIds);
    await appendProcessedIds(allIds);

    const skippedDuplicates = messages.filter(m => m.id && processedIds.has(m.id)).length;

    return {
      scanned: messages.length,
      appended,
      skippedDuplicates,
    };
  } finally {
    await safeDisconnect(client);
  }
}

export async function logoutTelegram(): Promise<void> {
  await disconnectPendingAuth();
  const { clearSession } = await import("./telegramStore.js");
  await clearSession();
  await saveAuthState({ step: "needs_phone" });
}
