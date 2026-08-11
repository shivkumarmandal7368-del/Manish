import { extractTwoFaFromText } from "./telegramSecret.js";

export { extractTwoFaFromText } from "./telegramSecret.js";

export async function extractTwoFaFromImage(buffer: Buffer): Promise<string | null> {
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
