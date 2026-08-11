import React, { useCallback, useEffect, useState } from "react";
import { apiFetch, apiUrl, isApiReachable, normalizePhone, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Download, Loader2, MessageSquare, RefreshCw, ShieldCheck } from "lucide-react";

type TelegramStatus = {
  configured: boolean;
  authorized: boolean;
  authStep: string;
  chatTarget: string | null;
  phone: string | null;
  excelRowCount: number;
  processedMessageCount: number;
  recentRows: string[][];
  lastError: string | null;
};

export function TelegramToExcel() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [chatTarget, setChatTarget] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [telegramPassword, setTelegramPassword] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const refreshStatus = useCallback(async () => {
    try {
      const reachable = await isApiReachable();
      if (!reachable) {
        setError("API server reach nahi ho rahi — Replit mein API Server restart karo.");
        return;
      }
      const res = await apiFetch("/api/telegram/status");
      const data = await parseApiJson<TelegramStatus>(res);
      if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
      setStatus(data);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status load failed");
    }
  }, []);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);

  const saveConfig = async () => {
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const res = await apiFetch("/api/telegram/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiId: Number(apiId),
          apiHash: apiHash.trim(),
          chatTarget: chatTarget.trim().replace(/^@/, ""),
          ...(phone.trim() ? { phone: normalizePhone(phone) } : {}),
        }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Config save ho gayi. Ab Telegram code bhejo.");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Config save failed");
    } finally {
      setLoading(false);
    }
  };

  const sendCode = async () => {
    if (!phone.trim()) {
      setError("Phone number daalo (+91...)");
      return;
    }
    const normalizedPhone = normalizePhone(phone);
    setPhone(normalizedPhone);
    setLoading(true);
    setError("");
    try {
      const reachable = await isApiReachable();
      if (!reachable) {
        throw new Error("API server reach nahi ho rahi — Replit mein API Server workflow restart karo.");
      }
      const res = await apiFetch("/api/telegram/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: normalizedPhone }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Telegram ne code bheja — app mein check karo.");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Code send failed");
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/telegram/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim() }),
      });
      const data = await parseApiJson<{ needsPassword?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.needsPassword) {
        setInfo("Telegram 2FA password chahiye — neeche daalo.");
      } else {
        setInfo("Login successful! Ab SYNC dabao.");
      }
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Code verify failed");
    } finally {
      setLoading(false);
    }
  };

  const verifyPassword = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/telegram/auth/verify-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: telegramPassword }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Login complete! Ab SYNC dabao.");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Password verify failed");
    } finally {
      setLoading(false);
    }
  };

  const sync = async () => {
    setSyncing(true);
    setError("");
    setInfo("");
    try {
      const res = await apiFetch("/api/telegram/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 300 }),
      });
      const data = await parseApiJson<{ appended?: number; scanned?: number; skippedDuplicates?: number; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(`${data.appended ?? 0} nayi row Excel mein append hui (${data.scanned ?? 0} messages scan, ${data.skippedDuplicates ?? 0} duplicate skip).`);
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  };

  const downloadExcel = () => {
    window.open(apiUrl("/api/telegram/excel"), "_blank");
  };

  const authorized = status?.authorized;
  const rowCount = status?.excelRowCount ?? 0;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-1 space-y-4">
        <Card className="border-border bg-card/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-mono uppercase tracking-wider text-muted-foreground flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-primary" />
              Telegram Setup
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-[10px] text-muted-foreground font-mono leading-relaxed">
              Personal Telegram account se login. Sirf specified chat/bot ke messages process honge.
              API ID/Hash: <a href="https://my.telegram.org" target="_blank" rel="noreferrer" className="text-primary underline">my.telegram.org</a>
            </p>
            <Input placeholder="API ID" value={apiId} onChange={e => setApiId(e.target.value)} className="font-mono text-sm" />
            <Input placeholder="API Hash (32 chars)" value={apiHash} onChange={e => setApiHash(e.target.value)} className="font-mono text-sm" />
            <Input placeholder="Chat / Bot username (e.g. GmailFProBot)" value={chatTarget} onChange={e => setChatTarget(e.target.value)} className="font-mono text-sm" />
            <Input placeholder="Phone (+918797518348)" value={phone} onChange={e => setPhone(e.target.value)} className="font-mono text-sm" />
            <p className="text-[10px] text-amber-400/80 font-mono">
              Pehle SAVE CONFIG, phir SEND CODE. API Hash poora copy karo — 32 characters.
            </p>
            <Button className="w-full font-mono" onClick={saveConfig} disabled={loading}>
              SAVE CONFIG
            </Button>
          </CardContent>
        </Card>

        <Card className="border-border bg-card/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-mono uppercase tracking-wider text-muted-foreground flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-primary" />
              Telegram Login
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button variant="outline" className="w-full font-mono" onClick={sendCode} disabled={loading}>
              SEND CODE
            </Button>
            <Input placeholder="Telegram code" value={code} onChange={e => setCode(e.target.value)} className="font-mono text-sm" />
            <Button className="w-full font-mono" onClick={verifyCode} disabled={loading}>
              VERIFY CODE
            </Button>
            {(status?.authStep === "needs_password") && (
              <>
                <Input
                  type="password"
                  placeholder="Telegram 2FA password"
                  value={telegramPassword}
                  onChange={e => setTelegramPassword(e.target.value)}
                  className="font-mono text-sm"
                />
                <Button className="w-full font-mono" onClick={verifyPassword} disabled={loading}>
                  VERIFY 2FA PASSWORD
                </Button>
              </>
            )}
            <div className="flex items-center gap-2 text-xs font-mono">
              Status:
              {authorized
                ? <Badge className="bg-green-500/20 text-green-400 border-green-500/30">CONNECTED</Badge>
                : <Badge variant="outline">NOT LOGGED IN</Badge>}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="lg:col-span-2 space-y-4">
        <div className="flex flex-wrap gap-2 items-center">
          <Button onClick={sync} disabled={syncing || !authorized} className="font-mono">
            {syncing ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />SYNCING...</> : <><RefreshCw className="w-4 h-4 mr-2" />SYNC MESSAGES</>}
          </Button>
          <Button variant="outline" onClick={downloadExcel} disabled={rowCount === 0} className="font-mono">
            <Download className="w-4 h-4 mr-2" />DOWNLOAD EXCEL ({rowCount})
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void refreshStatus()} className="font-mono text-xs">
            Refresh
          </Button>
        </div>

        {error && <p className="text-sm font-mono text-red-400">{error}</p>}
        {info && <p className="text-sm font-mono text-green-400/90">{info}</p>}
        {status?.lastError && <p className="text-xs font-mono text-amber-400/80">Last: {status.lastError}</p>}

        <Card className="border-border bg-card/50">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-mono uppercase text-muted-foreground">
              Message format (sirf yeh process hoga)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-[11px] font-mono text-muted-foreground space-y-1">
            <p>1. <span className="text-foreground">Task</span></p>
            <p>2. <span className="text-foreground">user@gmail.com</span> → Column A</p>
            <p>3. <span className="text-foreground">task password: xyz</span> → Column B</p>
            <p>4. Screenshot → 2FA key OCR → Column C</p>
            <p className="pt-2 text-primary/80">Duplicate message IDs dubara process nahi honge. Existing Excel rows overwrite nahi hongi.</p>
          </CardContent>
        </Card>

        <Card className="border-border bg-card/50 overflow-hidden">
          <div className="border-b border-border p-3 text-xs font-mono text-muted-foreground">
            Excel preview — {rowCount} total rows
          </div>
          <div className="overflow-auto max-h-[420px]">
            {(status?.recentRows?.length ?? 0) > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="font-mono text-xs">Email</TableHead>
                    <TableHead className="font-mono text-xs">Password</TableHead>
                    <TableHead className="font-mono text-xs">2FA</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status!.recentRows.map((row, i) => (
                    <TableRow key={i} className="font-mono text-sm">
                      <TableCell>{row[0]}</TableCell>
                      <TableCell className="text-muted-foreground">{row[1] ? "••••••" : "—"}</TableCell>
                      <TableCell className="text-muted-foreground truncate max-w-[200px]">{row[2] ? "••••••" : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="p-8 text-center text-sm text-muted-foreground font-mono">Abhi koi data nahi — login karke SYNC dabao</p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
