import { extractTwoFaFromText } from "./telegramSecret.js";
import { extractTwoFaFromQrImage } from "./telegramQr.js";

export { extractTwoFaFromText } from "./telegramSecret.js";

/** QR scan first (otpauth secret), OCR fallback. */
export async function extractTwoFaFromImage(buffer: Buffer): Promise<string | null> {
  const fromQr = await extractTwoFaFromQrImage(buffer);
  if (fromQr) return fromQr;

  try {
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker("eng");
    try {
      const { data } = await worker.recognize(buffer);
      return extractTwoFaFromText(data.text ?? "");
    } finally {
      await worker.terminate();
    }
  } catch {
    return null;
  }
}
