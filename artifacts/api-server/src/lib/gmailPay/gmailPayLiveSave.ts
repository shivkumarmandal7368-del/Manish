import { listUsers } from "../auth/userStore.js";
import { getTenantContext, requireTenantUserId, runWithTenantAsync } from "../auth/tenantContext.js";
import { pollAllGmailPayAccounts } from "./gmailPayService.js";
import {
  getGmailPayInstantListenerCountForTenant,
  isAnyGmailPayInstantListenerRunning,
  refreshGmailPayInstantListeners,
  startGmailPayInstantListeners,
  stopGmailPayInstantListenersForCurrentTenant,
} from "./gmailPayInstantListener.js";
import { loadLiveSaveEnabled, setLiveSaveEnabled } from "./gmailPayStore.js";

/** Backup poll — instant listener miss ho to pakad le */
const BACKUP_POLL_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

async function listUsersWithLiveSaveEnabled(): Promise<string[]> {
  const users = await listUsers();
  const enabled: string[] = [];
  for (const user of users) {
    const isEnabled = await runWithTenantAsync(
      { userId: user.id, role: user.role },
      async () => loadLiveSaveEnabled(),
    );
    if (isEnabled) enabled.push(user.id);
  }
  return enabled;
}

async function tickAllTenants(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const userIds = await listUsersWithLiveSaveEnabled();
    if (userIds.length === 0) {
      stopGmailPayLiveSaveLoop();
      return;
    }
    for (const userId of userIds) {
      await runWithTenantAsync({ userId, role: "user" }, async () => {
        try {
          await pollAllGmailPayAccounts();
        } catch {
          // per-user poll errors should not stop other users
        }
      });
    }
  } finally {
    ticking = false;
  }
}

function ensureLoopRunning(): void {
  if (timer) return;
  timer = setInterval(() => {
    void tickAllTenants();
  }, BACKUP_POLL_MS);
}

function stopGmailPayLiveSaveLoop(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function isGmailPayLiveSaveLoopRunning(): boolean {
  return timer !== null;
}

export async function startGmailPayLiveSave(): Promise<{ liveSaveEnabled: true }> {
  const { listGmailPayAccounts, isAccountLoggedIn } = await import("./gmailPayAccountStore.js");
  const accounts = await listGmailPayAccounts();
  let anyLoggedIn = false;
  for (const account of accounts) {
    if (await isAccountLoggedIn(account.id)) {
      anyLoggedIn = true;
      break;
    }
  }
  if (!anyLoggedIn) {
    throw new Error("Pehle kam se kam ek Telegram login karo");
  }
  await setLiveSaveEnabled(true);
  await startGmailPayInstantListeners();
  ensureLoopRunning();
  void tickAllTenants();
  return { liveSaveEnabled: true };
}

export async function stopGmailPayLiveSave(): Promise<{ liveSaveEnabled: false }> {
  await setLiveSaveEnabled(false);
  await stopGmailPayInstantListenersForCurrentTenant();
  const anyEnabled = (await listUsersWithLiveSaveEnabled()).length > 0;
  if (!anyEnabled) stopGmailPayLiveSaveLoop();
  return { liveSaveEnabled: false };
}

/** Server restart ke baad — har user jiska LIVE SAVE ON tha */
export async function resumeGmailPayLiveSaveIfEnabled(): Promise<void> {
  const userIds = await listUsersWithLiveSaveEnabled();
  if (userIds.length === 0) return;

  for (const userId of userIds) {
    await runWithTenantAsync({ userId, role: "user" }, async () => {
      await startGmailPayInstantListeners();
    });
  }
  ensureLoopRunning();
  void tickAllTenants();
}

export async function maybeStopLiveSaveIfNoAccounts(): Promise<void> {
  const { listGmailPayAccounts, isAccountLoggedIn } = await import("./gmailPayAccountStore.js");
  const accounts = await listGmailPayAccounts();
  let anyLoggedIn = false;
  for (const account of accounts) {
    if (await isAccountLoggedIn(account.id)) {
      anyLoggedIn = true;
      break;
    }
  }
  if (!anyLoggedIn && (await loadLiveSaveEnabled())) {
    await stopGmailPayLiveSave();
  } else if (anyLoggedIn && (await loadLiveSaveEnabled())) {
    await refreshGmailPayInstantListeners();
  }
}

export function getGmailPayLiveSaveRuntimeStatus(): {
  instantListenerEnabled: boolean;
  instantListenerCount: number;
  backupPollRunning: boolean;
  backupPollIntervalSec: number;
} {
  const ctx = getTenantContext();
  const tenantCount = ctx?.userId
    ? getGmailPayInstantListenerCountForTenant(ctx.userId)
    : 0;
  return {
    instantListenerEnabled: tenantCount > 0,
    instantListenerCount: tenantCount,
    backupPollRunning: isGmailPayLiveSaveLoopRunning(),
    backupPollIntervalSec: BACKUP_POLL_MS / 1000,
  };
}
