/** Extract human-readable message from GramJS / Telegram RPC errors. */
export function formatTelegramError(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { errorMessage?: string; message?: string };
    const code = e.errorMessage ?? "";

    if (code === "API_ID_INVALID" || /API_ID_INVALID/i.test(e.message ?? "")) {
      return "API ID ya API Hash galat hai — my.telegram.org se poora 32-character hash copy karo";
    }
    if (code === "PHONE_NUMBER_INVALID" || /PHONE_NUMBER_INVALID/i.test(e.message ?? "")) {
      return "Phone number galat hai — +918797518348 format mein daalo";
    }
    if (code === "PHONE_NUMBER_FLOOD" || /FLOOD/i.test(code)) {
      return "Bahut zyada attempts — 30-60 min wait karo, phir ek baar SEND CODE dabao";
    }
    if (code === "SEND_CODE_UNAVAILABLE" || /SEND_CODE_UNAVAILABLE/i.test(e.message ?? "")) {
      return "Telegram abhi code nahi bhej sakta — 15-30 min wait karo. Telegram app mein 'Telegram' chat check karo, purana code ho to use karo";
    }
    if (code === "PHONE_CODE_EXPIRED" || /PHONE_CODE_EXPIRED/i.test(e.message ?? "")) {
      return "Code expire ho gaya — SEND CODE dubara dabao, naya code Telegram se copy karo (purana code mat daalo)";
    }
    if (code === "PHONE_CODE_INVALID" || /PHONE_CODE_INVALID/i.test(e.message ?? "")) {
      return "Code galat hai — sirf 5 digit ka naya code daalo (SEND CODE ke baad jo aaya)";
    }
    if (e.message) return e.message;
    if (e.errorMessage) return e.errorMessage;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export function normalizeTelegramCode(raw: string): string {
  return raw.replace(/\D/g, "").trim();
}

export async function safeDisconnect(client: { disconnect: () => Promise<void> }): Promise<void> {
  try {
    await client.disconnect();
  } catch {
    // ignore disconnect errors
  }
}
