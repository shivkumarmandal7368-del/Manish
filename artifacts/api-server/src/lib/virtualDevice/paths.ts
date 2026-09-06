import path from "node:path";
import { fileURLToPath } from "node:url";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const VD_DATA_DIR = process.env.VIRTUAL_DEVICE_DATA_DIR
  ?? path.join(API_SERVER_ROOT, "data", "virtual-device");

export const VD_PATHS = {
  config: path.join(VD_DATA_DIR, "config.json"),
  tasks: path.join(VD_DATA_DIR, "tasks.json"),
  processedIds: path.join(VD_DATA_DIR, "processed_ids.json"),
  logs: path.join(VD_DATA_DIR, "logs.txt"),
} as const;
