import { pollAllGmailPayAccounts } from "./gmailPayService.js";
import {
  getGmailPayInstantListenerCount,
  isGmailPayInstantListenerEnabled,
  refreshGmailPayInstantListeners,
  startGmailPayInstantListeners,
  stopGmailPayInstantListeners,
} from "./gmailPayInstantListener.js";
import { loadLiveSaveEnabled, setLiveSaveEnabled } from "./gmailPayStore.js";

/** Backup poll — instant listener miss ho to pakad le */
const BACKUP_POLL_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    if (!(await loadLiveSaveEnabled())) {
      stopGmailPayLiveSaveLoop();
      return;
    }
    await pollAllGmailPayAccounts();
  } catch {
    // poll errors are per-account; keep loop running
  } finally {
    ticking = false;
  }
}

function ensureLoopRunning(): void {
  if (timer) return;
  timer = setInterval(() => {
    void tick();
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
  void tick();
  return { liveSaveEnabled: true };
}

export async function stopGmailPayLiveSave(): Promise<{ liveSaveEnabled: false }> {
  await setLiveSaveEnabled(false);
  stopGmailPayLiveSaveLoop();
  await stopGmailPayInstantListeners();
  return { liveSaveEnabled: false };
}

/** Server restart ke baad — agar pehle ON tha to dubara chalu karo */
export async function resumeGmailPayLiveSaveIfEnabled(): Promise<void> {
  if (await loadLiveSaveEnabled()) {
    await startGmailPayInstantListeners();
    ensureLoopRunning();
    void tick();
  }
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
  return {
    instantListenerEnabled: isGmailPayInstantListenerEnabled(),
    instantListenerCount: getGmailPayInstantListenerCount(),
    backupPollRunning: isGmailPayLiveSaveLoopRunning(),
    backupPollIntervalSec: BACKUP_POLL_MS / 1000,
  };
}
