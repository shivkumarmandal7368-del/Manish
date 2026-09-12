import { getTelegramLibs, type TelegramClient } from "../telegramLoader.js";
import { formatTelegramError, safeDisconnect, normalizeTelegramCode } from "../telegramErrors.js";
import {
  GMAIL_PAY_DEFAULT_API_HASH,
  GMAIL_PAY_DEFAULT_API_ID,
  GMAIL_PAY_PHONE_PREFIX,
} from "./gmailPayConstants.js";
import {
  clearAccountSession,
  getPendingLoginAccountId,
  isAccountLoggedIn,
  loadAccountAuthState,
  loadAccountSession,
  markAccountLoginComplete,
  saveAccountAuthState,
  saveAccountSession,
  setPendingLoginAccountId,
  upsertGmailPayAccount,
} from "./gmailPayAccountStore.js";
import { loadLiveSaveEnabled } from "./gmailPayStore.js";

let pendingAuthClient: TelegramClient | null = null;
let pendingAuthAccountId: string | null = null;
let lastSendCodeAt = 0;
const SEND_CODE_COOLDOWN_MS = 45_000;

function normalizePhoneDigits(phoneDigits: string): string {
  const digits = String(phoneDigits).replace(/\D/g, "");
  if (!/^\d{10}$/.test(digits)) {
    throw new Error("10 digit mobile number daalo (sirf number, +91 alag se hai)");
  }
  return `${GMAIL_PAY_PHONE_PREFIX}${digits}`;
}

async function disconnectPendingAuth(): Promise<void> {
  if (pendingAuthClient) {
    try { await pendingAuthClient.disconnect(); } catch { /* ignore */ }
    pendingAuthClient = null;
    pendingAuthAccountId = null;
  }
}

async function buildClient(accountId: string, opts?: { emptySession?: boolean }): Promise<TelegramClient> {
  const { TelegramClient, StringSession } = getTelegramLibs();
  const session = opts?.emptySession ? "" : await loadAccountSession(accountId);
  const client = new TelegramClient(
    new StringSession(session),
    GMAIL_PAY_DEFAULT_API_ID,
    GMAIL_PAY_DEFAULT_API_HASH,
    { connectionRetries: 5, timeout: 20 },
  );
  await client.connect();
  return client;
}

async function persistSession(accountId: string, client: TelegramClient): Promise<void> {
  const saved = client.session.save() as unknown as string;
  if (saved) await saveAccountSession(accountId, saved);
}

async function getVerifyClient(accountId: string): Promise<{ client: TelegramClient; disconnectWhenDone: boolean }> {
  if (pendingAuthClient && pendingAuthAccountId === accountId) {
    return { client: pendingAuthClient, disconnectWhenDone: true };
  }
  const session = await loadAccountSession(accountId);
  if (!session) throw new Error("Pehle SEND CODE dabao — phir 1-2 min ke andar verify karo");
  const client = await buildClient(accountId);
  return { client, disconnectWhenDone: true };
}

async function releaseAuthClient(client: TelegramClient, disconnect: boolean): Promise<void> {
  if (disconnect) {
    if (pendingAuthClient === client) {
      pendingAuthClient = null;
      pendingAuthAccountId = null;
    }
    await safeDisconnect(client);
  }
}

export async function sendGmailPayCode(phoneDigits: string): Promise<{
  ok: true;
  accountId: string;
  phone: string;
  isCodeViaApp: boolean;
  deliveryHint: string;
}> {
  const now = Date.now();
  if (now - lastSendCodeAt < SEND_CODE_COOLDOWN_MS) {
    const waitSec = Math.ceil((SEND_CODE_COOLDOWN_MS - (now - lastSendCodeAt)) / 1000);
    throw new Error(`Thoda wait karo — ${waitSec} sec baad SEND CODE dabao`);
  }

  const phone = normalizePhoneDigits(phoneDigits);
  const account = await upsertGmailPayAccount(phone);
  await disconnectPendingAuth();
  await clearAccountSession(account.id);

  const client = await buildClient(account.id, { emptySession: true });
  try {
    const result = await client.sendCode(
      { apiId: GMAIL_PAY_DEFAULT_API_ID, apiHash: GMAIL_PAY_DEFAULT_API_HASH },
      phone,
    );
    lastSendCodeAt = Date.now();
    await persistSession(account.id, client);
    await saveAccountAuthState(account.id, {
      step: "needs_code",
      phone,
      phoneCodeHash: result.phoneCodeHash,
    });
    pendingAuthClient = client;
    pendingAuthAccountId = account.id;
    await setPendingLoginAccountId(account.id);

    const deliveryHint = result.isCodeViaApp
      ? "Telegram app kholo → 'Telegram' chat → Login code message"
      : "Phone par SMS aaya hoga — wahi 5 digit code daalo";

    return {
      ok: true,
      accountId: account.id,
      phone,
      isCodeViaApp: result.isCodeViaApp,
      deliveryHint,
    };
  } catch (err: unknown) {
    await safeDisconnect(client);
    const message = formatTelegramError(err);
    await saveAccountAuthState(account.id, { step: "needs_phone", phone, lastError: message });
    throw new Error(message);
  }
}

export async function verifyGmailPayCode(code: string, accountId?: string): Promise<{ needsPassword: boolean; accountId: string }> {
  const { Api } = getTelegramLibs();
  const targetAccountId = accountId ?? await getPendingLoginAccountId();
  if (!targetAccountId) throw new Error("Pehle SEND CODE dabao");

  const auth = await loadAccountAuthState(targetAccountId);
  if (!auth.phone || !auth.phoneCodeHash) {
    throw new Error("Pehle SEND CODE dabao — code expire ho chuka hai");
  }

  const cleanCode = normalizeTelegramCode(code);
  if (cleanCode.length < 5) throw new Error("Telegram code 5 digits ka hota hai");

  const { client, disconnectWhenDone } = await getVerifyClient(targetAccountId);
  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: auth.phone,
        phoneCodeHash: auth.phoneCodeHash,
        phoneCode: cleanCode,
      }),
    );
    await persistSession(targetAccountId, client);
    await saveAccountAuthState(targetAccountId, { step: "ready", phone: auth.phone });
    await markAccountLoginComplete(targetAccountId);
    await releaseAuthClient(client, disconnectWhenDone);
    if (await loadLiveSaveEnabled()) {
      const { refreshGmailPayInstantListeners } = await import("./gmailPayInstantListener.js");
      await refreshGmailPayInstantListeners();
    }
    return { needsPassword: false, accountId: targetAccountId };
  } catch (err: unknown) {
    const errorMessage = formatTelegramError(err);
    if ((err as { errorMessage?: string })?.errorMessage === "SESSION_PASSWORD_NEEDED"
      || errorMessage.includes("SESSION_PASSWORD_NEEDED")) {
      pendingAuthClient = client;
      pendingAuthAccountId = targetAccountId;
      await saveAccountAuthState(targetAccountId, { ...auth, step: "needs_password" });
      return { needsPassword: true, accountId: targetAccountId };
    }
    if (errorMessage.includes("expire") || errorMessage.includes("EXPIRED")) {
      await clearAccountSession(targetAccountId);
      await releaseAuthClient(client, true);
      await saveAccountAuthState(targetAccountId, {
        step: "needs_code",
        phone: auth.phone,
        phoneCodeHash: undefined,
        lastError: errorMessage,
      });
    } else {
      await saveAccountAuthState(targetAccountId, { ...auth, lastError: errorMessage });
      if (!errorMessage.includes("galat") && !errorMessage.includes("INVALID")) {
        await releaseAuthClient(client, disconnectWhenDone);
      }
    }
    throw new Error(errorMessage);
  }
}

export async function verifyGmailPayPassword(password: string, accountId?: string): Promise<{ accountId: string }> {
  const targetAccountId = accountId ?? await getPendingLoginAccountId();
  if (!targetAccountId) throw new Error("Pehle code verify karo");

  const auth = await loadAccountAuthState(targetAccountId);
  if (!auth.phone) throw new Error("Phone number missing");

  const client = pendingAuthClient && pendingAuthAccountId === targetAccountId
    ? pendingAuthClient
    : await buildClient(targetAccountId);

  try {
    await client.signInWithPassword(
      { apiId: GMAIL_PAY_DEFAULT_API_ID, apiHash: GMAIL_PAY_DEFAULT_API_HASH },
      {
        password: async () => password,
        onError: (err) => { throw err; },
      },
    );
    await persistSession(targetAccountId, client);
    await saveAccountAuthState(targetAccountId, { step: "ready", phone: auth.phone });
    await markAccountLoginComplete(targetAccountId);
    if (await loadLiveSaveEnabled()) {
      const { refreshGmailPayInstantListeners } = await import("./gmailPayInstantListener.js");
      await refreshGmailPayInstantListeners();
    }
    return { accountId: targetAccountId };
  } catch (err: unknown) {
    const message = formatTelegramError(err);
    await saveAccountAuthState(targetAccountId, { ...auth, step: "needs_password", lastError: message });
    throw new Error(message);
  } finally {
    pendingAuthClient = null;
    pendingAuthAccountId = null;
    await safeDisconnect(client);
  }
}

export async function logoutGmailPayAccount(accountId: string): Promise<void> {
  await disconnectPendingAuth();
  await clearAccountSession(accountId);
  const auth = await loadAccountAuthState(accountId);
  await saveAccountAuthState(accountId, { step: "needs_phone", phone: auth.phone });
  if (await getPendingLoginAccountId() === accountId) {
    await setPendingLoginAccountId(null);
  }
  if (await loadLiveSaveEnabled()) {
    const { refreshGmailPayInstantListeners } = await import("./gmailPayInstantListener.js");
    await refreshGmailPayInstantListeners();
  }
}

export async function buildGmailPayClient(accountId: string): Promise<TelegramClient> {
  const loggedIn = await isAccountLoggedIn(accountId);
  if (!loggedIn) throw new Error("Is Telegram account ka login pending hai — dubara login karo");
  return buildClient(accountId);
}
