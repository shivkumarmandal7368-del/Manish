import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP_DATA_DIR = process.env.APP_DATA_DIR ?? path.join(API_SERVER_ROOT, "data", "app");
const SESSIONS_FILE = path.join(APP_DATA_DIR, "sessions.json");

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

type SessionRecord = {
  token: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
};

type SessionsFile = {
  sessions: SessionRecord[];
};

async function ensureAppDir(): Promise<void> {
  await mkdir(APP_DATA_DIR, { recursive: true });
}

async function loadSessionsFile(): Promise<SessionsFile> {
  try {
    const raw = await readFile(SESSIONS_FILE, "utf8");
    return JSON.parse(raw) as SessionsFile;
  } catch {
    return { sessions: [] };
  }
}

async function saveSessionsFile(data: SessionsFile): Promise<void> {
  await ensureAppDir();
  await writeFile(SESSIONS_FILE, JSON.stringify(data, null, 2), "utf8");
}

function pruneExpired(sessions: SessionRecord[]): SessionRecord[] {
  const now = Date.now();
  return sessions.filter(s => Date.parse(s.expiresAt) > now);
}

export async function createSession(userId: string): Promise<SessionRecord> {
  const token = randomBytes(32).toString("hex");
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + SESSION_TTL_MS);
  const session: SessionRecord = {
    token,
    userId,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };

  const data = await loadSessionsFile();
  data.sessions = pruneExpired(data.sessions);
  data.sessions.push(session);
  await saveSessionsFile(data);
  return session;
}

export async function getSession(token: string | undefined | null): Promise<SessionRecord | null> {
  if (!token) return null;
  const data = await loadSessionsFile();
  const sessions = pruneExpired(data.sessions);
  if (sessions.length !== data.sessions.length) {
    data.sessions = sessions;
    await saveSessionsFile(data);
  }
  return sessions.find(s => s.token === token) ?? null;
}

export async function deleteSession(token: string): Promise<void> {
  const data = await loadSessionsFile();
  data.sessions = data.sessions.filter(s => s.token !== token);
  await saveSessionsFile(data);
}

export const SESSION_COOKIE_NAME = "gmail_pay_session";
