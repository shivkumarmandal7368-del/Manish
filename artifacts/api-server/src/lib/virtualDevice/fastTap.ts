import type { VdConfig } from "./store.js";
import { adbShell, getScreenSize } from "./adbClient.js";
import { findInDump, uiDumpFast } from "./uiAutomator.js";
import { vdLog } from "./store.js";

/** Relative screen positions — instant tap, no UI dump (works over slow VPS ADB). */
const FAST_TAP_PRESETS: Record<string, Array<{ rx: number; ry: number }>> = {
  "create account": [
    { rx: 0.28, ry: 0.11 }, // keyboard open — top-left link
    { rx: 0.28, ry: 0.86 }, // keyboard closed — bottom-left
    { rx: 0.22, ry: 0.93 },
  ],
  next: [
    { rx: 0.88, ry: 0.11 },
    { rx: 0.88, ry: 0.86 },
    { rx: 0.85, ry: 0.93 },
  ],
  skip: [
    { rx: 0.12, ry: 0.86 },
    { rx: 0.15, ry: 0.93 },
    { rx: 0.88, ry: 0.11 },
  ],
  "for my personal use": [{ rx: 0.5, ry: 0.72 }],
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
): Promise<{ ok: boolean; label: string; method: string }> {
  const key = presetKey(label);
  const presets = FAST_TAP_PRESETS[key];
  const { width, height } = await getScreenSize(cfg);

  // Dismiss keyboard first (status bar tap + back key won't navigate on sign-in)
  const hideKb = `input tap ${Math.floor(width / 2)} 60; input keyevent 111`;

  if (presets?.length) {
    const p = presets[0]!;
    await adbShell(
      cfg,
      `${hideKb}; input tap ${Math.round(p.rx * width)} ${Math.round(p.ry * height)}`,
    );
    await vdLog("info", "fast tap", `${label} @${p.rx},${p.ry}`);
    return { ok: true, label, method: "fast" };
  }

  // Unknown label — single quick UI dump (1 try only)
  const xml = await uiDumpFast(cfg);
  const pt = findInDump(xml, label);
  if (pt) {
    await adbShell(cfg, `${hideKb}; input tap ${pt.x} ${pt.y}`);
    await vdLog("info", "ui tap fast", label);
    return { ok: true, label, method: "ui" };
  }

  throw new Error(`"${label}" nahi mila — screen pe khud tap karo`);
}
