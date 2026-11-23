import {
  loadConfig,
  loadSession,
  saveConfig,
  saveSession,
  loadAuthState,
  saveAuthState,
  loadProcessedIds,
  appendProcessedIds,
  flushProcessedIdsSession,
  mergeProcessedIds,
  openProcessedIdsSession,
  clearProcessedIds,
  excelExists,
  clearSession,
  ensureTelegramSetup,
  type TelegramConfig,
} from "./telegramStore.js";
import {
  appendRowToExcelSession,
  clearTelegramCredentialSheet,
  excelSessionRowCount,
  flushTelegramExcelSession,
  openTelegramExcelSession,
  readExcelPreview,
} from "./telegramExcel.js";
import { getTelegramSmtpSnapshot, runTelegramSmtpCheck } from "./telegramSmtpCheck.js";
import { parseTaskMessages, toMessageItems, analyzeTaskItems, isTaskStartMessage, messageText } from "./telegramMessageParser.js";
import { TELEGRAM_PARSER_VERSION } from "./telegramParserVersion.js";
import {
  clampSyncLimit,
  clampTasksPerRun,
  TELEGRAM_SYNC_DEFAULT_LIMIT,
  TELEGRAM_SYNC_FLUSH_EVERY_ROWS,
  TELEGRAM_SYNC_MAX_TASKS_PER_RUN,
} from "./telegramSyncConfig.js";
import { TelegramOcrSession } from "./telegramOcr.js";
import { getTelegramLibs, type TelegramClient } from "./telegramLoader.js";
import { formatTelegramError, safeDisconnect, normalizeTelegramCode } from "./telegramErrors.js";
import { telegramLog } from "./telegramLogger.js";
import { TELEGRAM_AUTH_VERSION } from "./telegramAuthVersion.js";
import { TELEGRAM_PATHS } from "./telegramPaths.js";
import {
  beginTelegramSync,
  bumpTelegramSyncGeneration,
  currentTelegramSyncGeneration,
  finishTelegramSync,
  getTelegramSyncProgress,
  patchTelegramSyncProgress,
  resetTelegramSyncProgress,
} from "./telegramSyncProgress.js";
import type { TelegramExcelRow } from "./telegramExcel.js";

let pendingAuthClient: TelegramClient | null = null;
let syncInFlight: Promise<Awaited<ReturnType<typeof syncTelegramMessagesInner>>> | null = null;
let syncAbort: AbortController | null = null;
let activeSyncClient: TelegramClient | null = null;

class TelegramSyncCancelled extends Error {
  constructor() {
    super("Sync reset");
    this.name = "TelegramSyncCancelled";
  }
}

/** Stop the in-flight sync and keep it from writing the download sheet afterwards. */
export function cancelRunningTelegramSync(): number {
  syncAbort?.abort();
  const generation = bumpTelegramSyncGeneration();
  resetTelegramSyncProgress();
  const client = activeSyncClient;
  if (client) void safeDisconnect(client);
  return generation;
}

export { getTelegramSyncProgress };
let lastSendCodeAt = 0;
const SEND_CODE_COOLDOWN_MS = 45_000;

async function disconnectPendingAuth(): Promise<void> {
  if (pendingAuthClient) {
    try { await pendingAuthClient.disconnect(); } catch { /* ignore */ }
    pendingAuthClient = null;
  }
}

async function getConfigOrThrow(): Promise<TelegramConfig> {
  return ensureTelegramSetup();
}

async function buildClient(
  config: TelegramConfig,
  opts?: { emptySession?: boolean },
): Promise<TelegramClient> {
  await telegramLog("info", "client", "Telegram connect shuru...", `apiId=${config.apiId}`);
  const { TelegramClient, StringSession } = getTelegramLibs();
  const session = opts?.emptySession ? "" : await loadSession();
  const client = new TelegramClient(
    new StringSession(session),
    config.apiId,
    config.apiHash,
    { connectionRetries: 5, timeout: 20 },
  );
  await client.connect();
  await telegramLog("info", "client", "Telegram connected");
  return client;
}

async function persistSession(client: TelegramClient): Promise<void> {
  const saved = client.session.save() as unknown as string;
  if (saved) await saveSession(saved);
}

/** Same MTProto session as send-code — memory ya disk se. */
async function getVerifyClient(config: TelegramConfig): Promise<{
  client: TelegramClient;
  disconnectWhenDone: boolean;
}> {
  if (pendingAuthClient) {
    await telegramLog("info", "auth", "Verify using live send-code connection");
    return { client: pendingAuthClient, disconnectWhenDone: true };
  }

  const session = await loadSession();
  if (!session) {
    throw new Error("Pehle SEND CODE dabao — phir 1-2 min ke andar verify karo");
  }

  await telegramLog("info", "auth", "Verify using saved session from disk");
  const client = await buildClient(config);
  return { client, disconnectWhenDone: true };
}

async function releaseAuthClient(client: TelegramClient, disconnect: boolean): Promise<void> {
  if (disconnect) {
    if (pendingAuthClient === client) pendingAuthClient = null;
    await safeDisconnect(client);
  }
}

export async function getTelegramStatus() {
  const usingDefaults = !(await loadConfig());
  const config = await ensureTelegramSetup();
  const authState = await loadAuthState();
  const session = await loadSession();
  const hasExcel = await excelExists();
  let preview = { total: 0, rows: [] as string[][] };
  if (hasExcel) {
    try {
      preview = await readExcelPreview(5);
    } catch (err: unknown) {
      await telegramLog("warn", "status", "Excel preview read failed", formatTelegramError(err));
    }
  }
  const processedCount = (await loadProcessedIds()).size;
  const smtpTotals = await getTelegramSmtpSnapshot();

  // Fast status — no live Telegram network call (prevents HTTP 500/timeouts on page load).
  const authorized = authState.step === "ready" && session.length > 0;

  return {
    configured: true,
    usingDefaults,
    authorized,
    authStep: authState.step,
    chatTarget: config?.chatTarget ?? null,
    phone: config?.phone ?? null,
    excelRowCount: preview.total,
    processedMessageCount: processedCount,
    smtpValid: smtpTotals.smtpValid,
    smtpInvalid: smtpTotals.smtpInvalid,
    totalValid: smtpTotals.totalValid,
    totalInvalid: smtpTotals.totalInvalid,
    recentRows: preview.rows,
    lastError: authState.lastError ?? null,
    hasSession: session.length > 0,
  };
}

export async function saveTelegramConfig(input: {
  apiId: number;
  apiHash: string;
  chatTarget: string;
  phone?: string;
}): Promise<void> {
  const existing = await loadConfig();
  const auth = await loadAuthState();
  const alreadyLoggedIn = auth.step === "ready" && (await loadSession()).length > 0;

  if (!alreadyLoggedIn) {
    await disconnectPendingAuth();
  }

  await saveConfig({
    apiId: input.apiId,
    apiHash: input.apiHash,
    chatTarget: input.chatTarget.replace(/^@/, ""),
    phone: input.phone ?? existing?.phone,
  });

  const nextStep = input.phone ? "needs_phone" : auth.step;
  await saveAuthState({
    ...auth,
    step: alreadyLoggedIn ? "ready" : (auth.step === "ready" ? "ready" : (input.phone ? "needs_code" : nextStep)),
    lastError: undefined,
    ...(!alreadyLoggedIn && auth.step !== "ready" ? { phoneCodeHash: undefined } : {}),
  });
  await telegramLog("info", "config", "Config saved", `chat=${input.chatTarget.replace(/^@/, "")}`);
}

export async function sendTelegramCode(phone: string): Promise<{
  ok: true;
  isCodeViaApp: boolean;
  deliveryHint: string;
}> {
  const now = Date.now();
  if (now - lastSendCodeAt < SEND_CODE_COOLDOWN_MS) {
    const waitSec = Math.ceil((SEND_CODE_COOLDOWN_MS - (now - lastSendCodeAt)) / 1000);
    throw new Error(`Thoda wait karo — ${waitSec} sec baad SEND CODE dabao`);
  }

  const config = await getConfigOrThrow();

  await telegramLog("info", "auth", `Send code request (auth v${TELEGRAM_AUTH_VERSION})`, phone);

  await disconnectPendingAuth();
  await clearSession();

  const client = await buildClient(config, { emptySession: true });

  try {
    // forceSMS=false — ResendCode se SEND_CODE_UNAVAILABLE aata tha (+91 par)
    const result = await client.sendCode(
      { apiId: config.apiId, apiHash: config.apiHash },
      phone,
    );

    lastSendCodeAt = Date.now();

    await persistSession(client);
    const sessionStr = await loadSession();

    await saveConfig({ ...config, phone });
    await saveAuthState({
      step: "needs_code",
      phone,
      phoneCodeHash: result.phoneCodeHash,
    });
    pendingAuthClient = client;

    const deliveryHint = result.isCodeViaApp
      ? "Telegram app kholo → 'Telegram' chat → Login code message"
      : "Phone par SMS aaya hoga — wahi 5 digit code daalo";

    await telegramLog(
      "info",
      "auth",
      "Code sent successfully",
      `${phone} | viaApp=${result.isCodeViaApp ? "yes" : "no"} | sessionLen=${sessionStr.length} | path=${TELEGRAM_PATHS.session}`,
    );

    return { ok: true, isCodeViaApp: result.isCodeViaApp, deliveryHint };
  } catch (err: unknown) {
    await safeDisconnect(client);
    const message = formatTelegramError(err);
    await telegramLog("error", "auth", "Send code failed", message);
    await saveAuthState({ step: "needs_phone", phone, lastError: message });
    throw new Error(message);
  }
}

export async function verifyTelegramCode(code: string): Promise<{ needsPassword: boolean }> {
  const { Api } = getTelegramLibs();
  const config = await getConfigOrThrow();
  const auth = await loadAuthState();
  if (!auth.phone || !auth.phoneCodeHash) {
    throw new Error("Pehle SEND CODE dabao — code expire ho chuka hai");
  }

  const cleanCode = normalizeTelegramCode(code);
  if (cleanCode.length < 5) {
    throw new Error("Telegram code 5 digits ka hota hai — sirf number daalo");
  }

  await telegramLog("info", "auth", `Verify code (auth v${TELEGRAM_AUTH_VERSION})`, `len=${cleanCode.length}`);

  const { client, disconnectWhenDone } = await getVerifyClient(config);

  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: auth.phone,
        phoneCodeHash: auth.phoneCodeHash,
        phoneCode: cleanCode,
      }),
    );
    await persistSession(client);
    await saveAuthState({ step: "ready", phone: auth.phone });
    await releaseAuthClient(client, disconnectWhenDone);
    return { needsPassword: false };
  } catch (err: unknown) {
    const errorMessage = formatTelegramError(err);
    const expired = errorMessage.includes("expire") || errorMessage.includes("EXPIRED");
    const invalid = errorMessage.includes("galat") || errorMessage.includes("INVALID");

    if ((err as { errorMessage?: string })?.errorMessage === "SESSION_PASSWORD_NEEDED"
      || errorMessage.includes("SESSION_PASSWORD_NEEDED")) {
      pendingAuthClient = client;
      await saveAuthState({ ...auth, step: "needs_password", lastError: undefined });
      return { needsPassword: true };
    }

    if (expired) {
      await clearSession();
      await releaseAuthClient(client, true);
      await saveAuthState({
        step: "needs_code",
        phone: auth.phone,
        phoneCodeHash: undefined,
        lastError: errorMessage,
      });
    } else if (invalid) {
      await saveAuthState({ ...auth, lastError: errorMessage });
      // Galat code — same session/hash se dubara try kar sakte ho
    } else {
      await saveAuthState({ ...auth, lastError: errorMessage });
      await releaseAuthClient(client, disconnectWhenDone);
    }
    throw new Error(errorMessage);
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

export async function syncTelegramMessages(
  limit = TELEGRAM_SYNC_DEFAULT_LIMIT,
  maxTasksPerRun = TELEGRAM_SYNC_MAX_TASKS_PER_RUN,
): Promise<Awaited<ReturnType<typeof syncTelegramMessagesInner>>> {
  if (syncInFlight) {
    return syncInFlight;
  }
  syncInFlight = syncTelegramMessagesInner(limit, maxTasksPerRun).finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

async function syncTelegramMessagesInner(
  limit = TELEGRAM_SYNC_DEFAULT_LIMIT,
  maxTasksPerRun = TELEGRAM_SYNC_MAX_TASKS_PER_RUN,
): Promise<{
  scanned: number;
  appended: number;
  skippedDuplicates: number;
  tasksParsed: number;
  withTwoFa: number;
  skippedIncomplete: number;
  taskMessagesFound: number;
  batches: number;
  tasksPerRun: number;
  pendingTasks: number;
  tasksRemaining: number;
  smtpValid: number;
  smtpInvalid: number;
  totalValid: number;
  totalInvalid: number;
}> {
  const myGeneration = bumpTelegramSyncGeneration();
  const abort = new AbortController();
  syncAbort = abort;
  const stillCurrent = () => currentTelegramSyncGeneration() === myGeneration && !abort.signal.aborted;

  beginTelegramSync();
  let appendedTotal = 0;

  const config = await getConfigOrThrow();
  const client = await buildClient(config);
  activeSyncClient = client;

  if (!(await client.isUserAuthorized())) {
    await safeDisconnect(client);
    finishTelegramSync(false, undefined, "Telegram login pending");
    throw new Error("Telegram login pending — pehle authentication complete karo");
  }

  try {
    const entity = await client.getEntity(config.chatTarget);
    const processedIds = await loadProcessedIds();

    const messages: Awaited<ReturnType<typeof client.getMessages>> = [];
    let offsetId: number | undefined;
    let batches = 0;
    const batchSize = 100;

    while (messages.length < limit) {
      if (!stillCurrent()) throw new TelegramSyncCancelled();
      const batch = await client.getMessages(entity, {
        limit: Math.min(batchSize, limit - messages.length),
        ...(offsetId ? { offsetId } : {}),
      });
      batches += 1;
      if (!batch.length) break;
      messages.push(...batch);
      const oldest = batch[batch.length - 1];
      if (!oldest?.id || batch.length < batchSize) break;
      offsetId = oldest.id;
    }

    if (!stillCurrent()) throw new TelegramSyncCancelled();

    await telegramLog(
      "info",
      "sync",
      "Messages fetched",
      `count=${messages.length} batches=${batches} target=${config.chatTarget} parserV=${TELEGRAM_PARSER_VERSION}`,
    );

    patchTelegramSyncProgress({
      phase: "analyzing",
      scanned: messages.length,
      message: `${messages.length} messages scan — tasks dhoondh rahe hain...`,
    });

    const me = await client.getMe();
    const myUserId = me.id?.toString() ?? "";

    const rawTaskStarts = messages.filter(m => {
      const t = messageText(m as { text?: string; message?: string | null; rawText?: string });
      return isTaskStartMessage(t);
    });
    await telegramLog("info", "sync", "Raw Task messages", `count=${rawTaskStarts.length}`);

    const taskLike = rawTaskStarts;
    await telegramLog("info", "sync", "Task-like messages", `count=${taskLike.length}`);

    const items = toMessageItems(messages, { myUserId });
    const userPhotos = items.filter(i => i.isOutgoing && i.hasMedia).length;
    await telegramLog("info", "sync", "User photo messages", `count=${userPhotos}`);

    const stats = analyzeTaskItems(items, processedIds);
    await telegramLog(
      "info",
      "sync",
      "Task blocks",
      `gmailMsgs=${stats.taskGmailMessages} blocks=${stats.totalBlocks} pending=${stats.pendingBlocks} withQr=${stats.pendingWithQr} skippedProcessed=${stats.skippedProcessed} processedIds=${processedIds.size}`,
    );

    if (rawTaskStarts.length > 0 && stats.taskGmailMessages === 0) {
      await telegramLog("error", "sync", "Parser text mismatch", "raw tasks found but items empty — report this");
    }

    if (stats.taskGmailMessages === 0) {
      const gmailHint = messages
        .map(m => messageText(m as { text?: string; message?: string | null; rawText?: string }))
        .find(t => /task\s*:/i.test(t) && /@gmail\.com/i.test(t));
      if (gmailHint) {
        await telegramLog("info", "sync", "Task format sample", gmailHint.slice(0, 200).replace(/\s+/g, " "));
      } else {
        await telegramLog(
          "warn",
          "sync",
          "No Task: gmail messages in scan",
          `${limit} msgs mein bot ka Task: email format nahi mila`,
        );
      }
    }

    const imageCache = new Map<number, Buffer>();
    let imagesDownloaded = 0;

    const downloadImage: import("./telegramMessageParser.js").ImageDownloader = async (messageId) => {
      if (imageCache.has(messageId)) return imageCache.get(messageId) ?? null;
      const msg = messages.find(m => m.id === messageId);
      if (!msg) return null;
      try {
        const buffer = await client.downloadMedia(msg, {});
        if (buffer && Buffer.isBuffer(buffer)) {
          imageCache.set(messageId, buffer);
          imagesDownloaded += 1;
          if (imagesDownloaded % 10 === 0) {
            await telegramLog("info", "sync", "QR download progress", `${imagesDownloaded} images`);
          }
          return buffer;
        }
      } catch (err: unknown) {
        await telegramLog("warn", "sync", "Image download failed", `msg=${messageId}`);
      }
      return null;
    };

    const taskSamples = items
      .filter(i => i.text && isTaskStartMessage(i.text))
      .slice(0, 3)
      .map(i => `[${i.id}] ${(i.text ?? "").slice(0, 120).replace(/\s+/g, " ")}`)
      .join(" | ");
    if (taskSamples) {
      await telegramLog("info", "sync", "Task samples", taskSamples);
    }

    const tasksThisRun = Math.min(stats.pendingBlocks, maxTasksPerRun);
    patchTelegramSyncProgress({
      phase: "parsing",
      tasksTotal: tasksThisRun,
      tasksDone: 0,
      message: `QR scan + Excel — 0/${tasksThisRun} tasks`,
    });

    await telegramLog("info", "sync", "Parsing tasks + QR scan...", `blocks=${stats.pendingBlocks} maxPerRun=${maxTasksPerRun}`);

    const excelSession = await openTelegramExcelSession();
    const processedSession = await openProcessedIdsSession();
    const ocrSession = new TelegramOcrSession();
    let rowsSinceFlush = 0;

    const flushSyncCheckpoint = async (): Promise<void> => {
      if (!stillCurrent()) {
        excelSession.dirty = false;
        return;
      }
      await flushTelegramExcelSession(excelSession);
      await flushProcessedIdsSession(processedSession);
      rowsSinceFlush = 0;
      patchTelegramSyncProgress({
        appendedThisRun: appendedTotal,
        excelRowCount: excelSessionRowCount(excelSession),
        message: `Excel mein ${excelSessionRowCount(excelSession)} rows (+${appendedTotal} is run)`,
      });
    };

    let parseResult: Awaited<ReturnType<typeof parseTaskMessages>>;
    try {
      parseResult = await parseTaskMessages(
        items,
        processedIds,
        downloadImage,
        async (done, total) => {
          if (!stillCurrent()) throw new TelegramSyncCancelled();
          patchTelegramSyncProgress({
            tasksDone: done,
            tasksTotal: total,
            message: `QR scan + Excel — ${done}/${total} tasks`,
          });
          if (done % 40 === 0 || done === total) {
            void telegramLog("info", "sync", "Parse progress", `${done}/${total} blocks`);
          }
        },
        excelSession.emailSet,
        maxTasksPerRun,
        async (row: TelegramExcelRow) => {
          if (!stillCurrent()) throw new TelegramSyncCancelled();
          if (appendRowToExcelSession(excelSession, row)) {
            appendedTotal += 1;
            mergeProcessedIds(processedSession, row.messageIds);
            rowsSinceFlush += 1;
            if (rowsSinceFlush >= TELEGRAM_SYNC_FLUSH_EVERY_ROWS) {
              await flushSyncCheckpoint();
            } else {
              patchTelegramSyncProgress({
                appendedThisRun: appendedTotal,
                excelRowCount: excelSessionRowCount(excelSession),
                message: `Excel mein ${excelSessionRowCount(excelSession)} rows (+${appendedTotal} is run)`,
              });
            }
          }
        },
        ocrSession,
      );
    } finally {
      await ocrSession.close();
      await flushSyncCheckpoint();
    }

    const { rows, skippedDuplicateMessageIds, incompleteBlocks, pendingTotal, processedThisRun, tasksRemaining } = parseResult;
    const withTwoFa = rows.length;

    if (skippedDuplicateMessageIds.length > 0) {
      await telegramLog(
        "info",
        "sync",
        "Repeat Gmail tasks skipped",
        `count=${skippedDuplicateMessageIds.length} msgIds`,
      );
    }

    if (incompleteBlocks > 0) {
      await telegramLog(
        "warn",
        "sync",
        "Incomplete tasks (QR missing ya scan fail)",
        `count=${incompleteBlocks}`,
      );
    }

    if (stats.pendingBlocks === 0 && stats.taskGmailMessages > 0 && stats.skippedProcessed > 0) {
      await telegramLog(
        "info",
        "sync",
        "Hint: sab tasks pehle process ho chuke — RESET SCAN dabao dubara scan ke liye",
      );
    }

    await telegramLog("info", "sync", "Images downloaded", `count=${imagesDownloaded}`);

    if (skippedDuplicateMessageIds.length > 0) {
      await appendProcessedIds(skippedDuplicateMessageIds);
    }

    const skippedDuplicates = skippedDuplicateMessageIds.length;
    const preview = await readExcelPreview(5);

    let snap = await getTelegramSmtpSnapshot();

    if (!stillCurrent()) throw new TelegramSyncCancelled();

    if (rows.length > 0) {
      await telegramLog("info", "smtp", "Auto checkgmail slow after sync", `rows=${rows.length}`);
      snap = await runTelegramSmtpCheck(rows, abort.signal);
    }

    if (!stillCurrent()) throw new TelegramSyncCancelled();

    await telegramLog(
      "info",
      "sync",
      "Sync done",
      `parsed=${rows.length} appended=${appendedTotal} images=${imagesDownloaded} thisRun=${processedThisRun} remaining=${tasksRemaining} skippedDup=${skippedDuplicates} smtp=${snap.smtpValid}/${snap.smtpInvalid} total=${snap.totalValid}/${snap.totalInvalid}`,
    );

    finishTelegramSync(
      true,
      `Sync + checkgmail slow — is telegram Valid ${snap.smtpValid} Disabled ${snap.smtpInvalid} | Total ${snap.totalValid}/${snap.totalInvalid}`,
    );
    patchTelegramSyncProgress({
      excelRowCount: preview.total,
      appendedThisRun: appendedTotal,
      smtpValid: snap.smtpValid,
      smtpInvalid: snap.smtpInvalid,
      totalValid: snap.totalValid,
      totalInvalid: snap.totalInvalid,
    });

    return {
      scanned: messages.length,
      appended: appendedTotal,
      skippedDuplicates,
      tasksParsed: rows.length,
      withTwoFa,
      skippedIncomplete: incompleteBlocks,
      taskMessagesFound: taskLike.length,
      batches,
      tasksPerRun: maxTasksPerRun,
      pendingTasks: pendingTotal,
      tasksRemaining,
      smtpValid: snap.smtpValid,
      smtpInvalid: snap.smtpInvalid,
      totalValid: snap.totalValid,
      totalInvalid: snap.totalInvalid,
    };
  } catch (err: unknown) {
    if (err instanceof TelegramSyncCancelled || !stillCurrent()) {
      resetTelegramSyncProgress();
      throw new TelegramSyncCancelled();
    }
    const message = err instanceof Error ? err.message : String(err);
    finishTelegramSync(false, undefined, message);
    throw err;
  } finally {
    if (activeSyncClient === client) activeSyncClient = null;
    if (syncAbort === abort) syncAbort = null;
    await safeDisconnect(client);
  }
}

export async function logoutTelegram(): Promise<void> {
  await disconnectPendingAuth();
  await clearSession();
  await saveAuthState({ step: "needs_phone", phone: undefined, phoneCodeHash: undefined, lastError: undefined });
}

/** Scan pointer + download sheet reset. A running sync is stopped first. */
export async function resetTelegramScanPointer(): Promise<void> {
  const generation = cancelRunningTelegramSync();
  await clearProcessedIds();
  await clearTelegramCredentialSheet();
  const pending = syncInFlight;
  if (pending) {
    void pending.finally(async () => {
      if (currentTelegramSyncGeneration() !== generation) return;
      await clearTelegramCredentialSheet();
    });
  }
  await telegramLog("info", "sync", "Reset scan — sync stopped, Telegram sheet cleared");
}

export { clearTelegramSessionSmtp, clearTelegramTotalResults } from "./telegramSmtpCheck.js";
