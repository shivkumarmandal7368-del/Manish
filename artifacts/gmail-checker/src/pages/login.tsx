import React, { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/lib/authContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

function readNextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next");
  if (!next || !next.startsWith("/") || next.startsWith("//")) return "/";
  return next;
}

export default function LoginPage() {
  const { login, user } = useAuth();
  const [, setLocation] = useLocation();
  const nextPath = useMemo(() => readNextPath(), []);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user) return;
    if (user.role === "admin" && nextPath === "/admin") {
      setLocation("/admin");
      return;
    }
    setLocation(nextPath === "/login" ? "/" : nextPath);
  }, [user, nextPath, setLocation]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await login(username.trim(), password);
      setLocation(nextPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Gmail Pay Save — Login</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">Username</label>
              <Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" />
            </div>
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">Password</label>
              <Input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            {error ? <p className="text-sm text-red-500">{error}</p> : null}
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Login..." : "Login"}
            </Button>
          </form>
          <p className="text-sm text-muted-foreground mt-4 text-center">
            Naya account?{" "}
            <Link href="/signup" className="text-primary underline">
              Signup karo
            </Link>
          </p>
          <p className="text-sm text-muted-foreground mt-2 text-center">
            Admin?{" "}
            <Link href="/login?next=/admin" className="text-primary underline">
              Admin login
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
