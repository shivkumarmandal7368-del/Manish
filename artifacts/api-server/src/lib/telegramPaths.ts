import path from "node:path";
import { fileURLToPath } from "node:url";

const artifactDir = path.dirname(fileURLToPath(import.meta.url));

/** Persistent Telegram data (session, Excel, processed IDs). */
export const TELEGRAM_DATA_DIR = path.resolve(artifactDir, "../../data/telegram");

export const TELEGRAM_PATHS = {
  config: path.join(TELEGRAM_DATA_DIR, "config.json"),
  session: path.join(TELEGRAM_DATA_DIR, "session.txt"),
  processedIds: path.join(TELEGRAM_DATA_DIR, "processed_ids.json"),
  excel: path.join(TELEGRAM_DATA_DIR, "export.xlsx"),
  authState: path.join(TELEGRAM_DATA_DIR, "auth_state.json"),
} as const;
