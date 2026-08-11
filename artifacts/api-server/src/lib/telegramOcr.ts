import { createWorker } from "tesseract.js";

const BASE32_GROUP = /(?:[A-Z2-7]{4}\s+){3,}[A-Z2-7]{2,8}/gi;
const BASE32_CONTINUOUS = /[A-Z2-7]{16,}/gi;
const OTPAUTH_SECRET = /secret=([A-Z2-7]+)/i;

function normalizeSecret(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

function pickBestSecret(candidates: string[]): string | null {
  const normalized = candidates
    .map(normalizeSecret)
    .filter(s => s.length >= 16 && /^[A-Z2-7]+$/.test(s));
  if (normalized.length === 0) return null;
  normalized.sort((a, b) => b.length - a.length);
  return normalized[0] ?? null;
}

export function extractTwoFaFromText(text: string): string | null {
  const otpMatch = text.match(OTPAUTH_SECRET);
  if (otpMatch?.[1]) return normalizeSecret(otpMatch[1]);

  const grouped = [...text.matchAll(BASE32_GROUP)].map(m => m[0]);
  const continuous = [...text.matchAll(BASE32_CONTINUOUS)].map(m => m[0]);
  return pickBestSecret([...grouped, ...continuous]);
}

export async function extractTwoFaFromImage(buffer: Buffer): Promise<string | null> {
  const worker = await createWorker("eng");
  try {
    const { data } = await worker.recognize(buffer);
    return extractTwoFaFromText(data.text ?? "");
  } finally {
    await worker.terminate();
  }
}
