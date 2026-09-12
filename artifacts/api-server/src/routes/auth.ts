import { Router, type IRouter } from "express";
import {
  createUser,
  ensureDefaultAdminUser,
  publicUser,
  verifyUserPassword,
} from "../lib/auth/userStore.js";
import {
  createSession,
  deleteSession,
  SESSION_COOKIE_NAME,
} from "../lib/auth/sessionStore.js";
import { resolveRequestUser } from "../lib/auth/authMiddleware.js";

const router: IRouter = Router();

/** HTTP VPS par secure:true cookie save nahi hoti — refresh par logout ho jata tha */
const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.COOKIE_SECURE === "true",
  maxAge: 1000 * 60 * 60 * 24 * 30,
  path: "/",
};

function clearSessionCookie(res: import("express").Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    path: "/",
    secure: process.env.COOKIE_SECURE === "true",
  });
}

router.post("/auth/signup", async (req, res) => {
  const { name, username, password } = req.body ?? {};
  if (!name || !username || !password) {
    res.status(400).json({ error: "name, username, password required" });
    return;
  }
  try {
    await ensureDefaultAdminUser();
    const user = await createUser({
      name: String(name),
      username: String(username),
      password: String(password),
      role: "user",
    });
    const session = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, session.token, COOKIE_OPTS);
    res.json({ ok: true, user: publicUser(user) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/auth/login", async (req, res) => {
  const { username, password } = req.body ?? {};
  if (!username || !password) {
    res.status(400).json({ error: "username aur password required" });
    return;
  }
  try {
    await ensureDefaultAdminUser();
    const user = await verifyUserPassword(String(username), String(password));
    if (!user) {
      res.status(401).json({ error: "Galat username ya password" });
      return;
    }
    const session = await createSession(user.id);
    res.cookie(SESSION_COOKIE_NAME, session.token, COOKIE_OPTS);
    res.json({ ok: true, user: publicUser(user) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

router.post("/auth/logout", async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof token === "string" && token) {
    await deleteSession(token);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get("/auth/me", async (req, res) => {
  try {
    const user = await resolveRequestUser(req);
    if (!user) {
      res.status(401).json({ error: "Not logged in" });
      return;
    }
    res.json({ user: publicUser(user) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
