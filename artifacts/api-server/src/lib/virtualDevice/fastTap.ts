import type { VdConfig } from "./store.js";
import { adbShell, adbTap, getScreenSize } from "./adbClient.js";
import { findInDump, uiDumpFast } from "./uiAutomator.js";
import { vdLog } from "./store.js";

/** Relative screen positions — instant tap, no UI dump (works over slow VPS ADB). */
export const FAST_TAP_PRESETS: Record<string, Array<{ rx: number; ry: number }>> = {
  "create account": [
    { rx: 0.28, ry: 0.86 },
    { rx: 0.28, ry: 0.11 },
    { rx: 0.22, ry: 0.93 },
  ],
  next: [
    { rx: 0.88, ry: 0.86 },
    { rx: 0.88, ry: 0.11 },
    { rx: 0.85, ry: 0.93 },
  ],
  skip: [
    { rx: 0.12, ry: 0.86 },
    { rx: 0.15, ry: 0.93 },
    { rx: 0.88, ry: 0.11 },
  ],
  "for my personal use": [
    { rx: 0.5, ry: 0.72 },
    { rx: 0.45, ry: 0.68 },
  ],
  "for myself": [{ rx: 0.5, ry: 0.72 }],
  "use mobile": [
    { rx: 0.22, ry: 0.68 },
    { rx: 0.28, ry: 0.72 },
  ],
  "use your mobile": [{ rx: 0.22, ry: 0.68 }],
  "use your mobile number": [{ rx: 0.22, ry: 0.68 }],
  "first name": [
    { rx: 0.5, ry: 0.42 },
    { rx: 0.5, ry: 0.38 },
  ],
  surname: [
    { rx: 0.5, ry: 0.52 },
    { rx: 0.5, ry: 0.48 },
  ],
  "last name": [{ rx: 0.5, ry: 0.52 }],
  "i agree": [{ rx: 0.85, ry: 0.92 }],
  agree: [{ rx: 0.85, ry: 0.92 }],
};

function presetKey(label: string): string {
  return label.toLowerCase().trim();
}

/** One ADB round-trip: hide keyboard + tap preset coords. */
export async function fastTapLabel(
  cfg: VdConfig,
  label: string,
  presetIndex = 0,
): Promise<{ ok: boolean; label: string; method: string }> {
  const key = presetKey(label);
  const presets = FAST_TAP_PRESETS[key];
  const { width, height } = await getScreenSize(cfg);
  const hideKb = `input tap ${Math.floor(width / 2)} 60; input keyevent 111`;

  if (presets?.length) {
    const idx = Math.min(presetIndex, presets.length - 1);
    const p = presets[idx]!;
    await adbShell(cfg, hideKb);
    await adbTap(cfg, p.rx * width, p.ry * height);
    await vdLog("info", "fast tap", `${label} @${p.rx},${p.ry} #${idx}`);
    return { ok: true, label, method: `fast${idx}` };
  }

  const xml = await uiDumpFast(cfg);
  const pt = findInDump(xml, label);
  if (pt) {
    await adbShell(cfg, hideKb);
    await adbTap(cfg, pt.x, pt.y);
    await vdLog("info", "ui tap fast", label);
    return { ok: true, label, method: "ui" };
  }

  throw new Error(`"${label}" nahi mila — screen pe khud tap karo`);
}
