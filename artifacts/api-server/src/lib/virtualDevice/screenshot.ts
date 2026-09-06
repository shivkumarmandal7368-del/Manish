import { Jimp } from "jimp";
import type { VdConfig } from "./store.js";
import { adbScreenshotPng } from "./adbClient.js";

let lastFrame: { buf: Buffer; at: number } | null = null;
const FRAME_TTL_MS = 4000;

export function cacheJpegFrame(jpeg: Buffer): void {
  lastFrame = { buf: jpeg, at: Date.now() };
}

export function getCachedJpegFrame(): Buffer | null {
  if (lastFrame && Date.now() - lastFrame.at < FRAME_TTL_MS) {
    return lastFrame.buf;
  }
  return null;
}

export async function pngBufferToJpeg(png: Buffer, quality = 55): Promise<Buffer> {
  const img = await Jimp.read(png);
  if (img.width > 540) img.resize({ w: 540 });
  return img.getBuffer("image/jpeg", { quality });
}

/** JPEG frame — smaller + faster over network. */
export async function getEmulatorScreenshotJpeg(cfg: VdConfig, quality = 55, pngOverride?: Buffer): Promise<Buffer> {
  const now = Date.now();
  if (!pngOverride && lastFrame && now - lastFrame.at < FRAME_TTL_MS) {
    return lastFrame.buf;
  }

  const png = pngOverride ?? await adbScreenshotPng(cfg);
  const jpeg = await pngBufferToJpeg(png, quality);
  lastFrame = { buf: jpeg, at: now };
  return jpeg;
}

export function clearScreenshotCache(): void {
  lastFrame = null;
}
