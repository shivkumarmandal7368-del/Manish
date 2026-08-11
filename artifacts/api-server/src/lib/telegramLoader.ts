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
    const telegram = require("telegram") as typeof import("telegram");
    const sessions = require("telegram/sessions") as typeof import("telegram/sessions");
    libs = {
      TelegramClient: telegram.TelegramClient,
      StringSession: sessions.StringSession,
      Api: telegram.Api,
    };
  }
  return libs;
}

export type { TelegramClient };
