import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { VD_PATHS } from "./paths.js";

export type VdTaskStatus =
  | "pending"
  | "running"
  | "awaiting_phone"
  | "awaiting_otp"
  | "completed"
  | "failed";

export interface VdTask extends Record<string, unknown> {
  id: string;
  messageId: number;
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  recoveryEmail?: string;
  status: VdTaskStatus;
  phone?: string;
  otp?: string;
  error?: string;
  proxySession?: string;
  proxyUrl?: string;
  exitIp?: string;
  dateOfBirth?: string;
  registrationId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface VdConfig {
  adbHost?: string;
  adbPort?: string;
  emulatorSerial?: string;
  proxy?: string;
  proxies?: string[];
  proxyAgentPort?: number;
  emulatorAgentPort?: number;
  /** Gmail Farmer PRO bot @username */
  farmerBot?: string;
}

async function ensureDir(): Promise<void> {
  await mkdir(VD_PATHS.config.replace(/\/[^/]+$/, ""), { recursive: true });
}

export async function vdLog(level: string, msg: string, detail?: string): Promise<void> {
  await ensureDir();
  const line = `[${new Date().toISOString()}] [${level}] ${msg}${detail ? ` | ${detail}` : ""}\n`;
  await appendFile(VD_PATHS.logs, line, "utf8");
}

export async function loadVdConfig(): Promise<VdConfig> {
  await ensureDir();
  if (!existsSync(VD_PATHS.config)) return {};
  try {
    return JSON.parse(await readFile(VD_PATHS.config, "utf8")) as VdConfig;
  } catch {
    return {};
  }
}

export async function saveVdConfig(config: VdConfig): Promise<void> {
  await ensureDir();
  await writeFile(VD_PATHS.config, JSON.stringify(config, null, 2), "utf8");
}

export async function loadVdTasks(): Promise<VdTask[]> {
  await ensureDir();
  if (!existsSync(VD_PATHS.tasks)) return [];
  try {
    const data = JSON.parse(await readFile(VD_PATHS.tasks, "utf8")) as { tasks?: VdTask[] };
    return data.tasks ?? [];
  } catch {
    return [];
  }
}

export async function saveVdTasks(tasks: VdTask[]): Promise<void> {
  await ensureDir();
  await writeFile(VD_PATHS.tasks, JSON.stringify({ tasks, updatedAt: Date.now() }, null, 2), "utf8");
}

/** Sirf ek naya task — purane tasks hata do. */
export async function replaceWithSingleTask(
  task: Omit<VdTask, "status" | "createdAt" | "updatedAt">,
): Promise<VdTask> {
  const full: VdTask = {
    ...task,
    status: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await saveVdTasks([full]);
  return full;
}

export async function upsertVdTasks(newTasks: Omit<VdTask, "status" | "createdAt" | "updatedAt">[]): Promise<number> {
  const existing = await loadVdTasks();
  const byEmail = new Map(existing.map(t => [t.email, t]));
  let added = 0;

  for (const nt of newTasks) {
    if (byEmail.has(nt.email)) continue;
    const task: VdTask = {
      ...nt,
      status: "pending",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    existing.unshift(task);
    byEmail.set(nt.email, task);
    added += 1;
  }

  await saveVdTasks(existing);
  return added;
}

export async function updateVdTask(id: string, patch: Partial<VdTask>): Promise<VdTask | null> {
  const tasks = await loadVdTasks();
  const idx = tasks.findIndex(t => t.id === id);
  if (idx < 0) return null;
  tasks[idx] = { ...tasks[idx], ...patch, updatedAt: Date.now() };
  await saveVdTasks(tasks);
  return tasks[idx];
}

export async function loadVdProcessedIds(): Promise<Set<number>> {
  await ensureDir();
  if (!existsSync(VD_PATHS.processedIds)) return new Set();
  try {
    const arr = JSON.parse(await readFile(VD_PATHS.processedIds, "utf8")) as number[];
    return new Set(arr);
  } catch {
    return new Set();
  }
}

export async function appendVdProcessedIds(ids: number[]): Promise<void> {
  const set = await loadVdProcessedIds();
  for (const id of ids) set.add(id);
  await ensureDir();
  await writeFile(VD_PATHS.processedIds, JSON.stringify([...set], null, 2), "utf8");
}
