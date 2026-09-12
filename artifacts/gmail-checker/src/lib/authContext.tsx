import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { apiFetch, parseApiJson } from "@/lib/apiBase";

export type AuthUser = {
  id: string;
  name: string;
  username: string;
  role: "user" | "admin";
  createdAt: string;
};

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  signup: (name: string, username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiFetch("/api/auth/me", { timeoutMs: 10_000 });
      if (!res.ok) {
        setUser(null);
        return;
      }
      const data = await parseApiJson<{ user: AuthUser }>(res);
      setUser(data.user);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      await refreshUser();
      setLoading(false);
    })();
  }, [refreshUser]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await parseApiJson<{ user: AuthUser; error?: string }>(res);
    if (!res.ok) throw new Error(data.error ?? "Login failed");
    setUser(data.user);
  }, []);

  const signup = useCallback(async (name: string, username: string, password: string) => {
    const res = await apiFetch("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, username, password }),
    });
    const data = await parseApiJson<{ user: AuthUser; error?: string }>(res);
    if (!res.ok) throw new Error(data.error ?? "Signup failed");
    setUser(data.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, refreshUser, login, signup, logout }),
    [user, loading, refreshUser, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

function appBasePath(): string {
  return import.meta.env.BASE_URL.replace(/\/$/, "") || "";
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-muted-foreground">
        Loading...
      </div>
    );
  }
  if (!user) {
    window.location.href = `${appBasePath()}/login?next=${encodeURIComponent(window.location.pathname)}`;
    return null;
  }
  return <>{children}</>;
}

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-muted-foreground">
        Loading...
      </div>
    );
  }
  if (!user) {
    window.location.href = `${appBasePath()}/login?next=${encodeURIComponent("/manneesuperadmin")}`;
    return null;
  }
  if (user.role !== "admin") {
    window.location.href = `${appBasePath()}/`;
    return null;
  }
  return <>{children}</>;
}
