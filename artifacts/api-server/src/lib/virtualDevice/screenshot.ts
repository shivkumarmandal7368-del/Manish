import { Jimp } from "jimp";
import type { VdConfig } from "./store.js";
import { adbScreenshotPng } from "./adbClient.js";

let lastFrame: { buf: Buffer; at: number } | null = null;
const FRAME_TTL_MS = 350;

/** JPEG frame — smaller + faster over Replit → VPS ADB. */
export async function getEmulatorScreenshotJpeg(cfg: VdConfig, quality = 55): Promise<Buffer> {
  const now = Date.now();
  if (lastFrame && now - lastFrame.at < FRAME_TTL_MS) {
    return lastFrame.buf;
  }

  const png = await adbScreenshotPng(cfg);
  const img = await Jimp.read(png);
  const w = img.width;
  if (w > 540) {
    img.resize({ w: 540 });
  }
  const jpeg = await img.getBuffer("image/jpeg", { quality });
  lastFrame = { buf: jpeg, at: now };
  return jpeg;
}

export function clearScreenshotCache(): void {
  lastFrame = null;
}
