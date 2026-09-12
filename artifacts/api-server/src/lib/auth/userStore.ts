import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import type { UserRole } from "./tenantContext.js";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP_DATA_DIR = process.env.APP_DATA_DIR ?? path.join(API_SERVER_ROOT, "data", "app");
const USERS_FILE = path.join(APP_DATA_DIR, "users.json");

export type AppUser = {
  id: string;
  name: string;
  username: string;
  passwordHash: string;
  role: UserRole;
  createdAt: string;
};

type UsersFile = {
  users: AppUser[];
};

async function ensureAppDir(): Promise<void> {
  await mkdir(APP_DATA_DIR, { recursive: true });
}

async function loadUsersFile(): Promise<UsersFile> {
  try {
    const raw = await readFile(USERS_FILE, "utf8");
    return JSON.parse(raw) as UsersFile;
  } catch {
    return { users: [] };
  }
}

async function saveUsersFile(data: UsersFile): Promise<void> {
  await ensureAppDir();
  await writeFile(USERS_FILE, JSON.stringify(data, null, 2), "utf8");
}

export async function listUsers(): Promise<AppUser[]> {
  const data = await loadUsersFile();
  return data.users;
}

export async function getUserById(id: string): Promise<AppUser | null> {
  const data = await loadUsersFile();
  return data.users.find(u => u.id === id) ?? null;
}

export async function getUserByUsername(username: string): Promise<AppUser | null> {
  const normalized = username.trim().toLowerCase();
  const data = await loadUsersFile();
  return data.users.find(u => u.username === normalized) ?? null;
}

export async function createUser(input: {
  name: string;
  username: string;
  password: string;
  role?: UserRole;
}): Promise<AppUser> {
  const name = input.name.trim();
  const username = input.username.trim().toLowerCase();
  const password = input.password;

  if (!name || name.length < 2) throw new Error("Naam kam se kam 2 character ka hona chahiye");
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw new Error("Username 3-32 chars: a-z, 0-9, . _ -");
  }
  if (password.length < 4) throw new Error("Password kam se kam 4 character ka hona chahiye");

  const data = await loadUsersFile();
  if (data.users.some(u => u.username === username)) {
    throw new Error("Ye username pehle se use ho raha hai");
  }

  const user: AppUser = {
    id: randomUUID(),
    name,
    username,
    passwordHash: await bcrypt.hash(password, 10),
    role: input.role ?? "user",
    createdAt: new Date().toISOString(),
  };
  data.users.push(user);
  await saveUsersFile(data);
  return user;
}

export async function verifyUserPassword(username: string, password: string): Promise<AppUser | null> {
  const user = await getUserByUsername(username);
  if (!user) return null;
  const ok = await bcrypt.compare(password, user.passwordHash);
  return ok ? user : null;
}

export async function ensureDefaultAdminUser(): Promise<void> {
  const data = await loadUsersFile();
  if (data.users.length > 0) return;

  const adminUsername = (process.env.GMAIL_PAY_ADMIN_USERNAME ?? "admin").trim().toLowerCase();
  const adminPassword = process.env.GMAIL_PAY_ADMIN_PASSWORD ?? "admin123";
  const adminName = process.env.GMAIL_PAY_ADMIN_NAME ?? "Admin";

  await createUser({
    name: adminName,
    username: adminUsername,
    password: adminPassword,
    role: "admin",
  });
}

export function publicUser(user: AppUser) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
  };
}
