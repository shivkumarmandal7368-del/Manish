import type { NextFunction, Request, Response } from "express";
import { getUserById, type AppUser } from "./userStore.js";
import { getSession, SESSION_COOKIE_NAME } from "./sessionStore.js";
import { runWithTenant } from "./tenantContext.js";

declare global {
  namespace Express {
    interface Request {
      appUser?: AppUser;
    }
  }
}

function readSessionToken(req: Request): string | undefined {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken) return cookieToken;
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim();
  }
  return undefined;
}

export async function resolveRequestUser(req: Request): Promise<AppUser | null> {
  const token = readSessionToken(req);
  const session = await getSession(token);
  if (!session) return null;
  return getUserById(session.userId);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  void (async () => {
    try {
      const user = await resolveRequestUser(req);
      if (!user) {
        res.status(401).json({ error: "Pehle login karo" });
        return;
      }
      req.appUser = user;
      runWithTenant({ userId: user.id, role: user.role }, () => next());
    } catch (err) {
      next(err);
    }
  })();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  void (async () => {
    try {
      const user = await resolveRequestUser(req);
      if (!user) {
        res.status(401).json({ error: "Pehle login karo" });
        return;
      }
      if (user.role !== "admin") {
        res.status(403).json({ error: "Admin access only" });
        return;
      }
      req.appUser = user;
      next();
    } catch (err) {
      next(err);
    }
  })();
}
