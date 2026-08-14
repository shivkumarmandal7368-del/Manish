import type { VdConfig } from "./store.js";
import type { VdTask } from "./store.js";
import { vdLog } from "./store.js";
import {
  adbInputText,
  clearEmulatorProxy,
  openPlayStoreAddAccount,
  wakeAndUnlock,
} from "./adbClient.js";
import {
  fastTapLabels,
  fastTapNext,
  fastTypeText,
  getFastVpsHost,
  runFastSignupFromSignIn,
} from "./fastAutomation.js";
import {
  clearFocusedAndType,
  sleep,
  tapAny,
  tapNext,
  tapText,
  uiDump,
  visibleTextHints,
  waitForAnyText,
} from "./uiAutomator.js";

const SIGNUP_SCREEN_LABELS = [
  "Create account",
  "Create an account",
  "Create a Google Account",
  "First name",
  "For my personal use",
  "Sign in",
  "Add account",
  "Google",
  "Set up",
  "Who will use",
  "Enter your name",
];

const MONTHS: Record<string, string> = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};

export function parseFarmerDob(dob?: string): { month: string; day: string; year: string } | null {
  if (!dob?.trim()) return null;
  const pipe = dob.match(/month:\s*([A-Za-z]+).*?day:\s*(\d{1,2}).*?year:\s*(\d{4})/i);
  if (pipe) {
    const month = MONTHS[pipe[1].toLowerCase()];
    if (month) return { month, day: pipe[2].padStart(2, "0"), year: pipe[3] };
  }
  const m = dob.trim().match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  return { month, day: m[2].padStart(2, "0"), year: m[3] };
}

function emailLocalPart(email: string): string {
  return email.split("@")[0] ?? email;
}

async function smartTapAny(
  cfg: VdConfig,
  labels: string[],
  fast: string | null,
): Promise<boolean> {
  if (fast) {
    return fastTapLabels(cfg, fast, labels);
  }
  return tapAny(cfg, labels);
}

async function smartTapNext(cfg: VdConfig, fast: string | null): Promise<void> {
  if (fast && await fastTapNext(cfg, fast)) {
    await sleep(1000);
    return;
  }
  await tapNext(cfg);
}

async function smartType(cfg: VdConfig, fast: string | null, text: string, fieldLabels: string[]): Promise<void> {
  if (fast) {
    await smartTapAny(cfg, fieldLabels, fast);
    await fastTypeText(cfg, fast, text);
    return;
  }
  for (const label of fieldLabels) {
    if (await tapText(cfg, label)) break;
  }
  await adbInputText(cfg, text);
  await sleep(500);
}

async function ensureSignupScreen(cfg: VdConfig, fast: string | null): Promise<void> {
  // FAST mode: screen already open (Sign in) — UI dump skip (remote adb = 30s+ hang)
  if (fast) {
    await vdLog("info", "signup", "FAST — skip ui dump wait");
    return;
  }

  if (await waitForAnyText(cfg, SIGNUP_SCREEN_LABELS, 8_000)) {
    return;
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    await wakeAndUnlock(cfg);
    await openPlayStoreAddAccount(cfg);
    await sleep(fast ? 4000 : 5000);
    await smartTapAny(cfg, ["Google", "Add account", "Add Account"], fast);
    await sleep(2000);
    await smartTapAny(cfg, ["SKIP", "Skip", "NEXT", "Next"], fast);

    if (await waitForAnyText(cfg, SIGNUP_SCREEN_LABELS, fast ? 30_000 : 45_000)) return;

    const hints = visibleTextHints(await uiDump(cfg));
    await vdLog("warn", "signup attempt", `${attempt}: ${hints}`);
    if (/something went wrong|try again/i.test(hints)) {
      await smartTapAny(cfg, ["Try again", "Go back", "Back", "OK"], fast);
      await sleep(2000);
      continue;
    }
    if (attempt === 3) {
      throw new Error(
        `Signup screen nahi khula (${cfg.emulatorSerial ?? "?"}). Screen: ${hints}`,
      );
    }
  }
}

/** Steps: name → DOB → gender → until phone screen (proxy OFF during Google UI). */
export async function runSignupUntilPhone(cfg: VdConfig, task: VdTask): Promise<void> {
  await clearEmulatorProxy(cfg);
  const fast = await getFastVpsHost(cfg);
  if (fast) await vdLog("info", "signup", "FAST VPS agent — instant preset taps");

  await ensureSignupScreen(cfg, fast);

  if (fast) {
    await runFastSignupFromSignIn(cfg, fast, task);
  } else {
    if (!await smartTapAny(cfg, ["Create account", "Create an account", "Create a Google Account"], fast)) {
      throw new Error("Create account tap fail — manual mode se ek baar dabao");
    }
    await sleep(1500);
    if (!await smartTapAny(cfg, ["For my personal use", "For myself"], fast)) {
      throw new Error("For my personal use tap fail");
    }
    await sleep(1500);
    if (task.firstName) {
      await smartType(cfg, fast, task.firstName, ["First name"]);
    }
    if (task.lastName) {
      await smartType(cfg, fast, task.lastName, ["Surname", "Last name", "Last Name"]);
    }
    await smartTapNext(cfg, fast);
  }

  const dob = parseFarmerDob(task.dateOfBirth as string | undefined);
  if (dob) {
    await sleep(2000);
    if (await tapText(cfg, "Month")) {
      await tapAny(cfg, [task.dateOfBirth!.split(" ")[0], dob.month]);
    } else {
      await adbInputText(cfg, dob.month);
    }
    await sleep(500);
    if (await tapText(cfg, "Day")) {
      await adbInputText(cfg, dob.day);
    } else {
      await tapText(cfg, "Day");
      await adbInputText(cfg, dob.day);
    }
    await sleep(500);
    if (await tapText(cfg, "Year")) {
      await adbInputText(cfg, dob.year);
    } else {
      await tapText(cfg, "Year");
      await adbInputText(cfg, dob.year);
    }
    await sleep(500);
    await smartTapNext(cfg, fast);
  }

  await sleep(2000);
  await smartTapAny(cfg, ["Male", "Female", "Rather not say", "Gender"], fast);
  await sleep(800);
  await smartTapNext(cfg, fast);

  // Gmail address screen — "Use mobile" link
  await sleep(2000);
  await smartTapAny(cfg, [
    "Use mobile",
    "Use your mobile number",
    "Use your phone number",
    "phone number instead",
  ], fast);
  await sleep(1500);

  await vdLog("info", "signup", "name+dob+gender done — phone screen wait");
  await waitForAnyText(cfg, ["phone number", "Phone number", "mobile", "Use your mobile", "email"], 30_000);
}

/** Tap "use mobile" path and enter phone. */
export async function enterPhoneOnSignup(cfg: VdConfig, phone: string): Promise<void> {
  const fast = await getFastVpsHost(cfg);
  await smartTapAny(cfg, [
    "Use mobile",
    "Use your mobile number",
    "Use your phone number",
    "phone number instead",
    "Mobile number",
    "Phone number",
  ], fast);
  await sleep(1500);

  const clean = phone.replace(/\s/g, "");
  await smartTapAny(cfg, ["Phone number", "Enter phone", "Mobile"], fast);
  if (fast) {
    await fastTypeText(cfg, fast, clean);
  } else {
    await adbInputText(cfg, clean);
  }
  await sleep(500);
  await smartTapNext(cfg, fast);
  await vdLog("info", "signup", `phone entered ${clean.slice(0, 4)}***`);
  await sleep(3000);
}

/** Enter OTP and tap Next. */
export async function enterOtpOnSignup(cfg: VdConfig, otp: string): Promise<void> {
  const fast = await getFastVpsHost(cfg);
  const clean = otp.replace(/\D/g, "");
  await waitForAnyText(cfg, ["Enter code", "code", "G-", "Verify", "verification"], 30_000);
  await smartTapAny(cfg, ["Enter code", "code", "G-"], fast);
  if (fast) {
    await fastTypeText(cfg, fast, clean);
  } else {
    await adbInputText(cfg, clean);
  }
  await sleep(500);
  await smartTapNext(cfg, fast);
  await vdLog("info", "signup", "otp submitted");
  await sleep(4000);
}

/** Custom username + password from bot task. */
export async function enterUsernameAndPassword(cfg: VdConfig, task: VdTask): Promise<void> {
  await sleep(3000);
  await waitForAnyText(cfg, ["username", "Create a Gmail address", "password", "Password", "@gmail"], 45_000);

  const fast = await getFastVpsHost(cfg);
  const edited = await smartTapAny(cfg, [
    "Create your own Gmail address",
    "Create your own",
    "edit",
    "Username",
  ], fast);
  if (edited) await sleep(800);

  await smartTapAny(cfg, ["Username", "Gmail address", "@gmail.com"], fast);
  if (fast) {
    await fastTypeText(cfg, fast, emailLocalPart(task.email));
  } else {
    await clearFocusedAndType(cfg, emailLocalPart(task.email));
  }
  await sleep(500);
  await smartTapNext(cfg, fast);

  await sleep(2000);
  await smartTapAny(cfg, ["Password", "Create a password"], fast);
  if (fast) {
    await fastTypeText(cfg, fast, task.password);
  } else {
    await clearFocusedAndType(cfg, task.password);
  }
  await sleep(500);
  await smartTapAny(cfg, ["Confirm", "Confirm password"], fast);
  if (fast) {
    await fastTypeText(cfg, fast, task.password);
  } else {
    await clearFocusedAndType(cfg, task.password);
  }
  await sleep(500);
  await smartTapNext(cfg, fast);

  await sleep(2000);
  for (let i = 0; i < 4; i++) {
    if (await smartTapAny(cfg, ["I agree", "Agree", "Accept", "More", "Next"], fast)) {
      await sleep(2000);
    }
  }
  await vdLog("info", "signup", `username+password set for ${task.email}`);
}
