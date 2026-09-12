import React, { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/lib/authContext";
import { apiFetch, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

type AdminUserSummary = {
  id: string;
  name: string;
  username: string;
  role: "user" | "admin";
  createdAt: string;
  telegramAccountCount: number;
  loggedInTelegramCount: number;
  savedRowCount: number;
  liveSaveEnabled: boolean;
};

type AdminSavedRow = {
  userId: string;
  userName: string;
  username: string;
  telegramAccountId: string;
  telegramLabel: string;
  email: string;
  password: string;
  twoFa: string;
  savedAt: string;
};

function AdminLoginGate() {
  const { login, user, loading: authLoading } = useAuth();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground">
        Loading...
      </div>
    );
  }

  if (user && user.role !== "admin") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>Admin Panel — Access Denied</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Aap <strong>@{user.username}</strong> se login ho — ye admin account nahi hai.
            </p>
            <Link href="/">
              <Button className="w-full">User Dashboard par jao</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (user?.role === "admin") {
    return null;
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md border-primary/30">
        <CardHeader>
          <CardTitle className="text-primary">Admin Panel Login</CardTitle>
          <p className="text-sm text-muted-foreground">Sirf admin ke liye — users wala login nahi</p>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">Admin Username</label>
              <Input value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" />
            </div>
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">Admin Password</label>
              <Input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            {error ? <p className="text-sm text-red-500">{error}</p> : null}
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? "Login..." : "Admin Panel kholo"}
            </Button>
          </form>
          <p className="text-sm text-muted-foreground mt-4 text-center">
            Normal user?{" "}
            <Link href="/login" className="text-primary underline">
              User login
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function AdminPanelInner() {
  const { user, logout } = useAuth();
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [rows, setRows] = useState<AdminSavedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [usersRes, rowsRes] = await Promise.all([
        apiFetch("/api/admin/users"),
        apiFetch("/api/admin/gmail-pay/rows"),
      ]);
      const usersData = await parseApiJson<{ users: AdminUserSummary[]; error?: string }>(usersRes);
      const rowsData = await parseApiJson<{ rows: AdminSavedRow[]; error?: string }>(rowsRes);
      if (!usersRes.ok) throw new Error(usersData.error ?? "Users load failed");
      if (!rowsRes.ok) throw new Error(rowsData.error ?? "Rows load failed");
      setUsers(usersData.users);
      setRows(rowsData.rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="min-h-screen bg-background text-foreground p-4 md:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-primary">Admin Panel</h1>
          <p className="text-sm text-muted-foreground">Saare users ka Gmail Pay data — naam ke saath</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{user?.name}</Badge>
          <Button variant="outline" onClick={() => void loadData()} disabled={loading}>
            Refresh
          </Button>
          <Link href="/">
            <Button variant="secondary">Dashboard</Button>
          </Link>
          <Button variant="ghost" onClick={() => void logout()}>
            Logout
          </Button>
        </div>
      </div>

      {error ? <p className="text-sm text-red-500">{error}</p> : null}

      <Card>
        <CardHeader>
          <CardTitle>Users ({users.length})</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Naam</TableHead>
                <TableHead>Username</TableHead>
                <TableHead>Telegram</TableHead>
                <TableHead>Saved Rows</TableHead>
                <TableHead>LIVE SAVE</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map(u => (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">{u.name}</TableCell>
                  <TableCell>{u.username}</TableCell>
                  <TableCell>
                    {u.loggedInTelegramCount}/{u.telegramAccountCount}
                  </TableCell>
                  <TableCell>{u.savedRowCount}</TableCell>
                  <TableCell>{u.liveSaveEnabled ? "ON" : "OFF"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Saved Data ({rows.length})</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User Naam</TableHead>
                <TableHead>Telegram</TableHead>
                <TableHead>Gmail</TableHead>
                <TableHead>Pass</TableHead>
                <TableHead>2FA</TableHead>
                <TableHead>Saved At</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, idx) => (
                <TableRow key={`${row.userId}-${row.email}-${idx}`}>
                  <TableCell className="font-medium">{row.userName}</TableCell>
                  <TableCell>{row.telegramLabel}</TableCell>
                  <TableCell>{row.email}</TableCell>
                  <TableCell>{row.password}</TableCell>
                  <TableCell className="max-w-[120px] truncate">{row.twoFa}</TableCell>
                  <TableCell>{row.savedAt}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminPage() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground">
        Loading...
      </div>
    );
  }

  if (!user || user.role !== "admin") {
    return <AdminLoginGate />;
  }

  return <AdminPanelInner />;
}
