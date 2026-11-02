import { Jimp } from "jimp";
import jsQR from "jsqr";
import { extractTwoFaFromText } from "./telegramSecret.js";

/** Let HTTP handlers run between CPU-heavy QR frames (otherwise the whole API freezes). */
function yieldEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/** Decode QR from image buffer → 32-char base32 secret (otpauth:// or raw). */
export async function decodeQrSecretFromBuffer(buffer: Buffer): Promise<string | null> {
  const attempts = await buildDecodeAttempts(buffer);
  for (const attempt of attempts) {
    const secret = extractTwoFaFromText(attempt.text);
    if (secret) return secret;
  }
  return null;
}

/** @deprecated alias — same as decodeQrSecretFromBuffer */
export const extractTwoFaFromQrImage = decodeQrSecretFromBuffer;

async function buildDecodeAttempts(
  buffer: Buffer,
): Promise<Array<{ text: string; label: string }>> {
  const out: Array<{ text: string; label: string }> = [];
  const seen = new Set<string>();

  const push = (text: string, label: string) => {
    const t = text.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push({ text: t, label });
  };

  try {
    const base = await Jimp.read(buffer);
    const w = base.bitmap.width;
    const h = base.bitmap.height;

    const scales = [1, 1.5, 2, 0.75];
    for (const scale of scales) {
      await yieldEventLoop();
      const img =
        scale === 1
          ? base
          : base.clone().resize({
              w: Math.max(200, Math.round(w * scale)),
              h: Math.max(200, Math.round(h * scale)),
            });

      const rgba = new Uint8ClampedArray(img.bitmap.data);
      const code = jsQR(rgba, img.bitmap.width, img.bitmap.height, {
        inversionAttempts: "attemptBoth",
      });
      if (code?.data) {
        push(code.data, `scale-${scale}`);
        if (extractTwoFaFromText(code.data)) return out;
      }
    }

    await yieldEventLoop();
    // Crop center (QR often in middle of "Set up authenticator app" screenshot)
    const cropW = Math.floor(w * 0.55);
    const cropH = Math.floor(h * 0.45);
    const cropX = Math.floor((w - cropW) / 2);
    const cropY = Math.floor(h * 0.28);
    const cropped = base
      .clone()
      .crop({ x: cropX, y: cropY, w: cropW, h: cropH })
      .resize({ w: Math.max(400, cropW * 2), h: Math.max(400, cropH * 2) });
    const cropRgba = new Uint8ClampedArray(cropped.bitmap.data);
    const cropCode = jsQR(cropRgba, cropped.bitmap.width, cropped.bitmap.height, {
      inversionAttempts: "attemptBoth",
    });
    if (cropCode?.data) push(cropCode.data, "center-crop");
  } catch {
    // ignore
  }

  return out;
}
