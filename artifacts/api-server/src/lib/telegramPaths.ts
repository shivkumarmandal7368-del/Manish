import path from "node:path";
import { fileURLToPath } from "node:url";

/** Bundled entry is dist/index.mjs — store data beside dist/ in api-server root. */
const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const TELEGRAM_DATA_DIR = process.env.TELEGRAM_DATA_DIR
  ?? path.join(API_SERVER_ROOT, "data", "telegram");

export const TELEGRAM_PATHS = {
  config: path.join(TELEGRAM_DATA_DIR, "config.json"),
  session: path.join(TELEGRAM_DATA_DIR, "session.txt"),
  processedIds: path.join(TELEGRAM_DATA_DIR, "processed_ids.json"),
  excel: path.join(TELEGRAM_DATA_DIR, "export.xlsx"),
  authState: path.join(TELEGRAM_DATA_DIR, "auth_state.json"),
  logs: path.join(TELEGRAM_DATA_DIR, "logs.txt"),
} as const;
