import { extractTwoFaFromText } from "./telegramSecret.js";

/** Decode QR from image buffer → otpauth secret (2fa.co jaisa). */
export async function extractTwoFaFromQrImage(buffer: Buffer): Promise<string | null> {
  try {
    const { Jimp } = await import("jimp");
    const jsQR = (await import("jsqr")).default;

    const image = await Jimp.read(buffer);
    const { width, height, data } = image.bitmap;
    const rgba = new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);

    const code = jsQR(rgba, width, height);
    if (!code?.data) return null;

    const secret = extractTwoFaFromText(code.data);
    if (secret) return secret;

    // Raw QR payload sometimes is just the base32 secret
    const trimmed = code.data.trim().toUpperCase().replace(/\s+/g, "");
    if (/^[A-Z2-7]{16,}$/.test(trimmed)) return trimmed;

    return null;
  } catch {
    return null;
  }
}
