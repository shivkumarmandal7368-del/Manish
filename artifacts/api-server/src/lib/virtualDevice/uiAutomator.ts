import type { VdConfig } from "./store.js";
import { adbInputText, adbKeyevent, adbShell } from "./adbClient.js";
import { vdLog } from "./store.js";

export function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

function center(bounds: string): { x: number; y: number } | null {
  const m = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  return {
    x: Math.floor((+m[1] + +m[3]) / 2),
    y: Math.floor((+m[2] + +m[4]) / 2),
  };
}

/** Find node by text/content-desc (case-insensitive partial). */
export function findInDump(xml: string, label: string): { x: number; y: number } | null {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:text|content-desc)="${esc}[^"]*"|(?:text|content-desc)="[^"]*${esc}[^"]*"`,
    "gi",
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const idx = match.index;
    const slice = xml.slice(Math.max(0, idx - 120), idx + 500);
    const bounds = [...slice.matchAll(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)];
    // Prefer bounds on same node (after match) over parent bounds (before match)
    for (const b of bounds.reverse()) {
      const x = Math.floor((+b[1]! + +b[3]!) / 2);
      const y = Math.floor((+b[2]! + +b[4]!) / 2);
      if (x > 0 && y > 0) return { x, y };
    }
  }
  return null;
}

export async function uiDump(cfg: VdConfig): Promise<string> {
  return uiDumpFast(cfg);
}

/** Single try, minimal wait — for manual taps only. */
export async function uiDumpFast(cfg: VdConfig): Promise<string> {
  await adbShell(cfg, "uiautomator dump /sdcard/wd.xml 2>/dev/null");
  await sleep(150);
  return adbShell(cfg, "cat /sdcard/wd.xml");
}

export async function tapText(cfg: VdConfig, label: string, tries = 4): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const xml = await uiDump(cfg);
    const pt = findInDump(xml, label);
    if (pt) {
      await adbShell(cfg, `input tap ${pt.x} ${pt.y}`);
      await vdLog("info", "ui tap", label);
      await sleep(400);
      return true;
    }
    await sleep(600);
  }
  return false;
}

/** Manual mode — 1 try, no retry sleep. */
export async function tapTextOnce(cfg: VdConfig, label: string): Promise<boolean> {
  const xml = await uiDumpFast(cfg);
  const pt = findInDump(xml, label);
  if (!pt) return false;
  await adbShell(cfg, `input tap ${pt.x} ${pt.y}`);
  return true;
}

export async function tapAny(cfg: VdConfig, labels: string[]): Promise<boolean> {
  for (const l of labels) {
    if (await tapText(cfg, l, 2)) return true;
  }
  return false;
}

export async function tapNext(cfg: VdConfig): Promise<void> {
  if (!await tapAny(cfg, ["Next", "NEXT", "Continue", "CONTINUE"])) {
    await adbKeyevent(cfg, 66);
  }
  await sleep(1000);
}

export async function clearFocusedAndType(cfg: VdConfig, text: string): Promise<void> {
  // Select all + delete then type
  await adbShell(cfg, "input keycombination 113 29"); // CTRL+A approx - use repeated del
  for (let i = 0; i < 40; i++) await adbKeyevent(cfg, 67); // DEL
  await adbInputText(cfg, text);
  await sleep(400);
}

export async function waitForAnyText(cfg: VdConfig, labels: string[], timeoutMs = 30_000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const xml = await uiDump(cfg);
    if (labels.some(l => findInDump(xml, l))) return true;
    await sleep(1500);
  }
  return false;
}

/** Debug — screen pe kya text dikh raha hai. */
export function visibleTextHints(xml: string, max = 8): string {
  const texts = [...xml.matchAll(/text="([^"]{2,60})"/g)].map(m => m[1]!);
  const unique = [...new Set(texts)].filter(t => !/^[\d\s]+$/.test(t));
  return unique.slice(0, max).join(" | ") || "(koi text nahi)";
}
