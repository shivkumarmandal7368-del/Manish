import React, { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/lib/authContext";
import { apiFetch, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

type AdminTelegramExcelSheet = {
  telegramAccountId: string;
  telegramLabel: string;
  headers: ["Gmail", "Pass", "2FA Secret", "Saved At"];
  rows: Array<{ email: string; password: string; twoFa: string; savedAt: string }>;
};

type AdminUserExcelSheets = {
  userId: string;
  name: string;
  username: string;
  role: "user" | "admin";
  liveSaveEnabled: boolean;
  telegramSheets: AdminTelegramExcelSheet[];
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

function ExcelSheetPreview({
  sheet,
  sheetIndex,
  userId,
  username,
}: {
  sheet: AdminTelegramExcelSheet;
  sheetIndex: number;
  userId: string;
  username: string;
}) {
  const downloadSheet = async () => {
    const res = await apiFetch(`/api/admin/gmail-pay/excel/${userId}/${sheet.telegramAccountId}`);
    if (!res.ok) throw new Error("Excel download failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${username}_telegram${sheetIndex + 1}_gmail_pay.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-w-[320px] max-w-[420px] flex-shrink-0 border border-border rounded-lg overflow-hidden bg-card/40">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/30">
        <div>
          <p className="text-xs font-semibold text-primary">Telegram {sheetIndex + 1}</p>
          <p className="text-[11px] text-muted-foreground font-mono">{sheet.telegramLabel}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-[10px]"
          disabled={sheet.rows.length === 0}
          onClick={() => void downloadSheet().catch(() => {})}
        >
          Excel ↓
        </Button>
      </div>
      <div className="overflow-auto max-h-[280px]">
        <Table>
          <TableHeader>
            <TableRow className="bg-[#217346] hover:bg-[#217346]">
              {sheet.headers.map(h => (
                <TableHead key={h} className="text-[10px] font-bold text-white h-8 px-2 whitespace-nowrap">
                  {h}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sheet.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-6">
                  Abhi koi row nahi
                </TableCell>
              </TableRow>
            ) : (
              sheet.rows.map((row, idx) => (
                <TableRow key={`${row.email}-${idx}`} className="font-mono text-[11px]">
                  <TableCell className="px-2 py-1.5 max-w-[140px] truncate" title={row.email}>
                    {row.email}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 max-w-[80px] truncate" title={row.password}>
                    {row.password || "—"}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 max-w-[90px] truncate" title={row.twoFa}>
                    {row.twoFa || "—"}
                  </TableCell>
                  <TableCell className="px-2 py-1.5 text-[10px] text-muted-foreground whitespace-nowrap">
                    {row.savedAt ? new Date(row.savedAt).toLocaleString("en-IN") : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <div className="px-3 py-1.5 border-t border-border text-[10px] text-muted-foreground font-mono">
        {sheet.rows.length} rows — wahi Excel jo user save karta hai
      </div>
    </div>
  );
}

function UserExcelRow({ user }: { user: AdminUserExcelSheets }) {
  const totalRows = user.telegramSheets.reduce((sum, s) => sum + s.rows.length, 0);

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-4 px-4 py-3 border-b border-border bg-muted/20">
        <div className="min-w-[140px]">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Naam</p>
          <p className="font-semibold text-base">{user.name}</p>
        </div>
        <div className="min-w-[120px]">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Username</p>
          <p className="font-mono text-sm">@{user.username}</p>
        </div>
        <div className="flex flex-wrap gap-2 ml-auto">
          <Badge variant="outline">{user.telegramSheets.length} Telegram</Badge>
          <Badge variant="secondary">{totalRows} Excel rows</Badge>
          <Badge variant={user.liveSaveEnabled ? "default" : "outline"}>
            LIVE SAVE {user.liveSaveEnabled ? "ON" : "OFF"}
          </Badge>
        </div>
      </div>

      <CardContent className="p-4">
        {user.telegramSheets.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">
            Abhi koi Telegram login nahi — jab user Telegram se kaam karega yahan Excel sheets dikhengi
          </p>
        ) : (
          <div className="flex gap-4 overflow-x-auto pb-2">
            {user.telegramSheets.map((sheet, idx) => (
              <ExcelSheetPreview
                key={sheet.telegramAccountId}
                sheet={sheet}
                sheetIndex={idx}
                userId={user.userId}
                username={user.username}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AdminPanelInner() {
  const { user, logout } = useAuth();
  const [userSheets, setUserSheets] = useState<AdminUserExcelSheets[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const downloadAllExcel = async () => {
    try {
      const res = await apiFetch("/api/admin/gmail-pay/excel");
      if (!res.ok) throw new Error("Excel download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "admin_all_users_gmail_pay.xlsx";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Excel download failed");
    }
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/admin/gmail-pay/sheets");
      const data = await parseApiJson<{ users: AdminUserExcelSheets[]; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? "Load failed");
      setUserSheets(data.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Load failed");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const totalRows = userSheets.reduce(
    (sum, u) => sum + u.telegramSheets.reduce((s, t) => s + t.rows.length, 0),
    0,
  );

  return (
    <div className="min-h-screen bg-background text-foreground p-4 md:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-primary">Admin Panel</h1>
          <p className="text-sm text-muted-foreground">
            Har user ke saamne naam + username — har Telegram ka alag Excel sheet (Gmail / Pass / 2FA)
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Badge variant="outline">{user?.name}</Badge>
          <Button variant="outline" onClick={() => void loadData()} disabled={loading}>
            Refresh
          </Button>
          <Button variant="secondary" onClick={() => void downloadAllExcel()}>
            Sab Users Excel ↓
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

      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        <span>{userSheets.length} users</span>
        <span>·</span>
        <span>{totalRows} total Excel rows (permanent save)</span>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : userSheets.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Abhi koi user nahi — signup ke baad yahan naam, username aur Telegram Excel sheets dikhengi
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {userSheets.map(u => (
            <UserExcelRow key={u.userId} user={u} />
          ))}
        </div>
      )}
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
