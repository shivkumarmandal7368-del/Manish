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
      return "Bahut zyada attempts — thodi der baad dubara try karo";
    }
    if (e.message) return e.message;
    if (e.errorMessage) return e.errorMessage;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

export async function safeDisconnect(client: { disconnect: () => Promise<void> }): Promise<void> {
  try {
    await client.disconnect();
  } catch {
    // ignore disconnect errors
  }
}
