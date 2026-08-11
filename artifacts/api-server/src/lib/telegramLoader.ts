import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

type TelegramClient = import("telegram").TelegramClient;
type StringSessionClass = typeof import("telegram/sessions").StringSession;
type TelegramApi = typeof import("telegram").Api;

let libs: {
  TelegramClient: new (...args: ConstructorParameters<typeof import("telegram").TelegramClient>) => TelegramClient;
  StringSession: StringSessionClass;
  Api: TelegramApi;
} | null = null;

/** Load GramJS via CJS require — avoids ESM directory-import crash on Node. */
export function getTelegramLibs() {
  if (!libs) {
    try {
      const telegram = require("telegram") as typeof import("telegram");
      const sessions = require("telegram/sessions") as typeof import("telegram/sessions");
      libs = {
        TelegramClient: telegram.TelegramClient,
        StringSession: sessions.StringSession,
        Api: telegram.Api,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Telegram library load fail: ${msg}. Replit Shell mein "pnpm install" chalao aur API Server restart karo.`,
      );
    }
  }
  return libs;
}

export function getTelegramUtils() {
  const telegram = require("telegram") as typeof import("telegram");
  return telegram.utils;
}

export type { TelegramClient };
