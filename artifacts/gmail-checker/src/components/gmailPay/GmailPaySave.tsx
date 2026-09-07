import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, apiUrl, isApiReachable, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Download, Loader2, LogOut, Pause, Play, Plus, RefreshCw, Save, ShieldCheck, User, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";

const GMAIL_PAY_BOT = "Gmailpaybot";
const PHONE_PREFIX = "+91";

type GmailPayAccount = {
  id: string;
  phone: string;
  label: string;
  loggedIn: boolean;
  excelRowCount: number;
  isActive: boolean;
};

type GmailPayStatus = {
  parserVersion?: number;
  configured: boolean;
  chatTarget: string | null;
  botUsername?: string;
  activeAccountId: string | null;
  activeLoggedIn: boolean;
  liveSaveEnabled: boolean;
  instantListenerEnabled?: boolean;
  instantListenerCount?: number;
  backupPollIntervalSec?: number;
  loggedInCount: number;
  totalExcelRows: number;
  telegramReady: boolean;
  accounts: GmailPayAccount[];
  excelRowCount: number;
  processedMessageCount: number;
  recentRows: string[][];
};

function pushLog(setter: React.Dispatch<React.SetStateAction<string[]>>, line: string) {
  const ts = new Date().toLocaleTimeString();
  setter(prev => [...prev.slice(-99), `[${ts}] ${line}`]);
}

export function GmailPaySave() {
  const [status, setStatus] = useState<GmailPayStatus | null>(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [pendingAccountId, setPendingAccountId] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [code, setCode] = useState("");
  const [telegramPassword, setTelegramPassword] = useState("");
  const [polling, setPolling] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [uiLogs, setUiLogs] = useState<string[]>([]);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const pollingRef = useRef(false);
  const initDoneRef = useRef(false);

  const refreshStatus = useCallback(async () => {
    try {
      const online = await isApiReachable();
      setApiOnline(online);
      if (!online) throw new Error("API offline — shell se start karo");

      const res = await apiFetch("/api/gmail-pay/status", { timeoutMs: 15_000 });
      const data = await parseApiJson<GmailPayStatus & { error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setStatus(data);
      setError("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Status failed";
      setError(msg);
    }
  }, []);

  const initGmailPay = useCallback(async () => {
    if (initDoneRef.current) return;
    try {
      const res = await apiFetch("/api/gmail-pay/init", { method: "POST" });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      initDoneRef.current = true;
      pushLog(setUiLogs, `Bot ready: @${GMAIL_PAY_BOT}`);
    } catch (e) {
      pushLog(setUiLogs, `Init: ${e instanceof Error ? e.message : "failed"}`);
    }
  }, []);

  const sendCode = async () => {
    if (!/^\d{10}$/.test(phoneDigits)) {
      setError("10 digit mobile number daalo");
      return;
    }
    setLoading(true);
    setError("");
    setNeedsPassword(false);
    pushLog(setUiLogs, `SEND CODE → ${PHONE_PREFIX}${phoneDigits}`);
    try {
      const res = await apiFetch("/api/gmail-pay/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneDigits }),
        timeoutMs: 90_000,
      });
      const data = await parseApiJson<{
        accountId?: string;
        deliveryHint?: string;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setPendingAccountId(data.accountId ?? null);
      setInfo(data.deliveryHint ?? "Telegram ne code bheja — app/SMS check karo.");
      setCode("");
      pushLog(setUiLogs, "Code sent — VERIFY dabao");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Code send failed";
      setError(msg);
      pushLog(setUiLogs, `ERROR: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async () => {
    if (!code.trim()) {
      setError("Telegram code daalo");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/auth/verify-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), accountId: pendingAccountId }),
      });
      const data = await parseApiJson<{ needsPassword?: boolean; accountId?: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (data.needsPassword) {
        setNeedsPassword(true);
        setInfo("Telegram 2FA password chahiye — neeche daalo.");
        pushLog(setUiLogs, "Code OK — 2FA chahiye");
      } else {
        setShowAddAccount(false);
        setPendingAccountId(null);
        setPhoneDigits("");
        setCode("");
        setInfo("Login ho gaya! Session save — logout tak rahega. LIVE SAVE start karo.");
        pushLog(setUiLogs, `Login OK — account ${data.accountId ?? ""}`);
      }
      await refreshStatus();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Verify failed";
      setError(msg);
      pushLog(setUiLogs, `ERROR: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const verifyPassword = async () => {
    if (!telegramPassword.trim()) {
      setError("Telegram 2FA password daalo");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/auth/verify-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: telegramPassword, accountId: pendingAccountId }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setShowAddAccount(false);
      setPendingAccountId(null);
      setPhoneDigits("");
      setCode("");
      setTelegramPassword("");
      setNeedsPassword(false);
      setInfo("Login complete! Session save — logout tak rahega.");
      pushLog(setUiLogs, "2FA OK — logged in");
      await refreshStatus();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "2FA verify failed";
      setError(msg);
      pushLog(setUiLogs, `ERROR: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  const switchAccount = async (accountId: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/accounts/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Active Telegram account switch ho gaya");
      pushLog(setUiLogs, `Switched → ${accountId.slice(-4)}`);
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Switch failed");
    } finally {
      setLoading(false);
    }
  };

  const logoutAccount = async (accountId: string) => {
    if (!window.confirm("Is Telegram account se logout? Dubara login karna padega.")) return;
    setLoading(true);
    try {
      const res = await apiFetch("/api/gmail-pay/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Logout ho gaya");
      pushLog(setUiLogs, `Logout ${accountId.slice(-4)}`);
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Logout failed");
    } finally {
      setLoading(false);
    }
  };

  const startLiveSave = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/live-save/start", { method: "POST" });
      const data = await parseApiJson<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(data.message ?? "LIVE SAVE ON — sab Telegram monitor ho rahe hain");
      pushLog(setUiLogs, "LIVE SAVE START — server hamesha save karega jab tak STOP na dabao");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Start failed");
    } finally {
      setLoading(false);
    }
  };

  const stopLiveSave = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/live-save/stop", { method: "POST" });
      const data = await parseApiJson<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(data.message ?? "LIVE SAVE OFF");
      pushLog(setUiLogs, "LIVE SAVE STOP");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Stop failed");
    } finally {
      setLoading(false);
    }
  };

  const pollOnce = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    setPolling(true);
    try {
      const res = await apiFetch("/api/gmail-pay/poll", { method: "POST", timeoutMs: 120_000 });
      const data = await parseApiJson<{
        totalAppended?: number;
        accountsPolled?: number;
        results?: Array<{ accountId: string; appended: number; excelRowCount: number; error?: string }>;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);

      if ((data.totalAppended ?? 0) > 0) {
        setInfo(`+${data.totalAppended} save — ${data.accountsPolled ?? 0} Telegram scan`);
        pushLog(setUiLogs, `Saved +${data.totalAppended} across ${data.accountsPolled ?? 0} accounts`);
      } else {
        pushLog(setUiLogs, `Poll OK — ${data.accountsPolled ?? 0} accounts, koi naya task nahi`);
      }
      setError("");
      await refreshStatus();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Poll failed";
      setError(msg);
      pushLog(setUiLogs, `ERROR: ${msg}`);
    } finally {
      pollingRef.current = false;
      setPolling(false);
    }
  }, [refreshStatus]);

  useEffect(() => {
    void initGmailPay().then(() => refreshStatus());
    const timer = window.setInterval(() => { void refreshStatus(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [initGmailPay, refreshStatus]);

  const downloadExcel = () => {
    const id = status?.activeAccountId;
    const qs = id ? `?accountId=${encodeURIComponent(id)}` : "";
    window.open(apiUrl(`/api/gmail-pay/excel${qs}`), "_blank");
  };

  const resetSave = async () => {
    if (!window.confirm("Active Telegram ka Excel + scan reset — continue?")) return;
    try {
      const res = await apiFetch("/api/gmail-pay/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accountId: status?.activeAccountId }),
      });
      const data = await parseApiJson<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(data.message ?? "Reset OK");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reset failed");
    }
  };

  const rowCount = status?.excelRowCount ?? 0;
  const liveSaveOn = status?.liveSaveEnabled ?? false;
  const loggedInCount = status?.loggedInCount ?? 0;
  const totalRows = status?.totalExcelRows ?? 0;
  const accounts = status?.accounts ?? [];
  const activeAccount = accounts.find(a => a.isActive);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {liveSaveOn && loggedInCount > 0 && (
        <div className="lg:col-span-3 rounded-lg border border-green-500/50 bg-green-500/10 p-3">
          <p className="text-sm font-mono text-green-300 font-semibold flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
            LIVE SAVE ON — {loggedInCount} Telegram · {totalRows} rows · OTP aate hi instant save
          </p>
          <p className="text-[10px] font-mono text-green-200/70 mt-1">
            QR ke baad OTP + time left message aate hi turant save — POLL NOW ki zaroorat nahi.
            Site/browser band karo tab bhi server save karta rahega (session logout tak).
            {status?.instantListenerCount ? ` · ${status.instantListenerCount} listener active` : ""}
          </p>
        </div>
      )}

      <div className="lg:col-span-1 space-y-4">
        <Card className="border-border bg-card/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-mono uppercase tracking-wider text-muted-foreground flex items-center gap-2">
              <Wallet className="w-4 h-4 text-primary" />
              Telegram Accounts
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-[10px] text-muted-foreground font-mono leading-relaxed">
              Jitne chaaho Telegram add karo (4, 5, 6…). START ek baar — sab logged-in par auto save. Har account ka alag Excel.
            </p>
            {accounts.length === 0 && !showAddAccount && (
              <p className="text-xs font-mono text-amber-400/90">Koi account nahi — neeche Add Telegram dabao</p>
            )}
            <div className="space-y-2">
              {accounts.map(account => (
                <div
                  key={account.id}
                  className={cn(
                    "flex items-center justify-between gap-2 p-2 rounded border text-xs font-mono",
                    account.isActive ? "border-primary/50 bg-primary/10" : "border-border bg-card/30",
                  )}
                >
                  <button
                    type="button"
                    className="flex items-center gap-2 text-left flex-1 min-w-0"
                    disabled={!account.loggedIn || loading}
                    onClick={() => void switchAccount(account.id)}
                  >
                    <User className="w-3 h-3 shrink-0" />
                    <span className="truncate">{account.label}</span>
                    {account.isActive && <Badge className="text-[9px] px-1 py-0">ACTIVE</Badge>}
                    {account.loggedIn
                      ? <Badge className="bg-green-500/20 text-green-400 border-green-500/30 text-[9px] px-1 py-0">IN</Badge>
                      : <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30 text-[9px] px-1 py-0">OUT</Badge>}
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-muted-foreground">{account.excelRowCount}</span>
                    {account.loggedIn && (
                      <button type="button" title="Logout" onClick={() => void logoutAccount(account.id)} className="p-1 text-muted-foreground hover:text-red-400">
                        <LogOut className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {!showAddAccount ? (
              <Button variant="outline" className="w-full font-mono text-xs" onClick={() => setShowAddAccount(true)}>
                <Plus className="w-3 h-3 mr-1" />ADD TELEGRAM
              </Button>
            ) : (
              <Card className="border-border/60 bg-card/30">
                <CardHeader className="pb-2 pt-3 px-3">
                  <CardTitle className="text-[10px] font-mono uppercase text-muted-foreground flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" /> Naya Telegram Login
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 px-3 pb-3">
                  <div className="flex gap-2">
                    <div className="flex items-center px-2 rounded border border-border bg-muted/30 font-mono text-xs text-muted-foreground shrink-0">
                      {PHONE_PREFIX}
                    </div>
                    <Input
                      placeholder="9876543210"
                      value={phoneDigits}
                      onChange={e => setPhoneDigits(e.target.value.replace(/\D/g, "").slice(0, 10))}
                      className="font-mono text-xs h-8"
                      inputMode="numeric"
                      maxLength={10}
                    />
                  </div>
                  <Button variant="outline" size="sm" className="w-full font-mono text-xs" onClick={() => void sendCode()} disabled={loading}>
                    SEND CODE
                  </Button>
                  <Input
                    placeholder="5 digit code"
                    value={code}
                    onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
                    className="font-mono text-xs h-8"
                    maxLength={6}
                  />
                  <Button size="sm" className="w-full font-mono text-xs" onClick={() => void verifyCode()} disabled={loading}>
                    VERIFY CODE
                  </Button>
                  {needsPassword && (
                    <>
                      <Input
                        type="password"
                        placeholder="Telegram 2FA"
                        value={telegramPassword}
                        onChange={e => setTelegramPassword(e.target.value)}
                        className="font-mono text-xs h-8"
                      />
                      <Button size="sm" className="w-full font-mono text-xs" onClick={() => void verifyPassword()} disabled={loading}>
                        VERIFY 2FA
                      </Button>
                    </>
                  )}
                  <Button variant="ghost" size="sm" className="w-full font-mono text-[10px]" onClick={() => { setShowAddAccount(false); setPendingAccountId(null); }}>
                    Cancel
                  </Button>
                </CardContent>
              </Card>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="lg:col-span-2 space-y-4">
        <div className="flex flex-wrap gap-2 items-center">
          {!liveSaveOn ? (
            <Button
              onClick={() => void startLiveSave()}
              disabled={loggedInCount === 0 || apiOnline === false || loading}
              className="font-mono"
            >
              <Play className="w-4 h-4 mr-2" />START LIVE SAVE (sab Telegram)
            </Button>
          ) : (
            <Button
              onClick={() => void stopLiveSave()}
              disabled={loading}
              className="font-mono"
              variant="destructive"
            >
              <Pause className="w-4 h-4 mr-2" />STOP LIVE SAVE
            </Button>
          )}
          <Button variant="outline" onClick={() => void pollOnce()} disabled={polling || loggedInCount === 0} className="font-mono">
            {polling ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />POLLING...</> : <><RefreshCw className="w-4 h-4 mr-2" />POLL NOW</>}
          </Button>
          <Button variant="outline" onClick={downloadExcel} disabled={rowCount === 0} className="font-mono">
            <Download className="w-4 h-4 mr-2" />DOWNLOAD EXCEL ({rowCount})
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void resetSave()} disabled={loggedInCount === 0} className="font-mono text-xs text-amber-400">
            Reset save
          </Button>
        </div>

        <p className="text-[10px] font-mono text-muted-foreground leading-relaxed border border-border/50 rounded p-2 bg-card/30">
          <Save className="w-3 h-3 inline mr-1" />
          <strong>START ek baar</strong> dabao — OTP message aate hi turant save (app password se pehle).
          Browser/site 1-2 din ya 5-6 din band rakho — server par chalega jab tak API chalu hai aur logout na ho.
          <br />
          <span className="text-muted-foreground/80">POLL NOW = optional manual backup scan.</span>
        </p>

        {error && <p className="text-sm font-mono text-red-400">{error}</p>}
        {info && <p className="text-sm font-mono text-green-400/90">{info}</p>}

        <Card className="border-border bg-card/50 overflow-hidden">
          <div className="border-b border-border p-3 text-xs font-mono text-muted-foreground">
            Excel preview — {rowCount} rows (Gmail / Pass / 2FA)
          </div>
          <div className="overflow-auto max-h-[280px]">
            {(status?.recentRows?.length ?? 0) > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="font-mono text-xs">Gmail</TableHead>
                    <TableHead className="font-mono text-xs">Pass</TableHead>
                    <TableHead className="font-mono text-xs">2FA Secret</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status!.recentRows.map((row, i) => (
                    <TableRow key={i} className="font-mono text-sm">
                      <TableCell>{row[0]}</TableCell>
                      <TableCell className="text-muted-foreground">{row[1] ? "••••••" : "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{row[2] ? "••••••" : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="p-8 text-center text-sm text-muted-foreground font-mono">
                Telegram login karo → account select karo → LIVE SAVE start karo
              </p>
            )}
          </div>
        </Card>

        <pre className="p-3 text-[10px] font-mono text-muted-foreground overflow-auto max-h-[120px] whitespace-pre-wrap border border-border rounded bg-card/30">
          {uiLogs.join("\n") || "Logs..."}
        </pre>
      </div>
    </div>
  );
}
