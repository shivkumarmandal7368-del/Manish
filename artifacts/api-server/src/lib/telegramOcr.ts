import type { Worker } from "tesseract.js";
import { extractTwoFaFromText } from "./telegramSecret.js";
import { extractTwoFaFromQrImage } from "./telegramQr.js";

export { extractTwoFaFromText } from "./telegramSecret.js";

/** One OCR worker per SYNC — avoids spawning tesseract per image. */
export class TelegramOcrSession {
  private worker: Worker | null = null;
  private initPromise: Promise<Worker | null> | null = null;

  private async getWorker(): Promise<Worker | null> {
    if (this.worker) return this.worker;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        try {
          const { createWorker } = await import("tesseract.js");
          const worker = await createWorker("eng");
          this.worker = worker;
          return worker;
        } catch {
          return null;
        }
      })();
    }
    return this.initPromise;
  }

  async recognize(buffer: Buffer): Promise<string | null> {
    const worker = await this.getWorker();
    if (!worker) return null;
    try {
      const { data } = await worker.recognize(buffer);
      return extractTwoFaFromText(data.text ?? "");
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    this.initPromise = null;
    if (w) {
      try {
        await w.terminate();
      } catch {
        // ignore
      }
    }
  }
}

/** QR scan first (otpauth secret), OCR fallback. */
export async function extractTwoFaFromImage(
  buffer: Buffer,
  ocr?: TelegramOcrSession,
): Promise<string | null> {
  const fromQr = await extractTwoFaFromQrImage(buffer);
  if (fromQr) return fromQr;

  if (ocr) {
    return ocr.recognize(buffer);
  }

  const session = new TelegramOcrSession();
  try {
    return await session.recognize(buffer);
  } finally {
    await session.close();
  }
}
