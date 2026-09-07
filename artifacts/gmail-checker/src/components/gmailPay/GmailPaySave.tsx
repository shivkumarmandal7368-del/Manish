import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, apiUrl, isApiReachable, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Download, Loader2, Pause, Play, RefreshCw, Save, ShieldCheck, Wallet } from "lucide-react";

const GMAIL_PAY_BOT = "Gmailpaybot";
const PHONE_PREFIX = "+91";
const POLL_MS = 12_000;

type GmailPayStatus = {
  parserVersion?: number;
  configured: boolean;
  chatTarget: string | null;
  botUsername?: string;
  telegramReady: boolean;
  authStep?: string;
  phone: string | null;
  excelRowCount: number;
  processedMessageCount: number;
  recentRows: string[][];
};

function pushLog(setter: React.Dispatch<React.SetStateAction<string[]>>, line: string) {
  const ts = new Date().toLocaleTimeString();
  setter(prev => [...prev.slice(-99), `[${ts}] ${line}`]);
}

function phoneDigitsFromStatus(phone: string | null | undefined): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (digits.startsWith("91") && digits.length === 12) return digits.slice(2);
  if (digits.length === 10) return digits;
  return digits.slice(-10);
}

export function GmailPaySave() {
  const [status, setStatus] = useState<GmailPayStatus | null>(null);
  const [phoneDigits, setPhoneDigits] = useState("");
  const [code, setCode] = useState("");
  const [telegramPassword, setTelegramPassword] = useState("");
  const [watching, setWatching] = useState(false);
  const [polling, setPolling] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [uiLogs, setUiLogs] = useState<string[]>([]);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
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
      if (!phoneDigits && data.phone) {
        setPhoneDigits(phoneDigitsFromStatus(data.phone));
      }
      setError("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Status failed";
      setError(msg);
    }
  }, [phoneDigits]);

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
    pushLog(setUiLogs, `SEND CODE → ${PHONE_PREFIX}${phoneDigits}`);
    try {
      const prep = await apiFetch("/api/gmail-pay/prepare-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneDigits }),
      });
      const prepData = await parseApiJson<{ ok?: boolean; error?: string }>(prep);
      if (!prep.ok) throw new Error(prepData.error ?? `HTTP ${prep.status}`);

      const res = await apiFetch("/api/telegram/auth/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: `${PHONE_PREFIX}${phoneDigits}` }),
        timeoutMs: 90_000,
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string; deliveryHint?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(data.deliveryHint ?? "Telegram ne code bheja — app/SMS check karo.");
      setCode("");
      pushLog(setUiLogs, "Code sent — VERIFY dabao");
      await refreshStatus();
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
    pushLog(setUiLogs, "VERIFY CODE...");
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
        pushLog(setUiLogs, "Code OK — 2FA password chahiye");
      } else {
        setInfo("Login ho gaya! Ab LIVE SAVE start karo.");
        pushLog(setUiLogs, "Login successful!");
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
      const res = await apiFetch("/api/telegram/auth/verify-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: telegramPassword }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Login complete! Ab LIVE SAVE start karo.");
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

  const pollOnce = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    setPolling(true);
    try {
      const res = await apiFetch("/api/gmail-pay/poll", { method: "POST", timeoutMs: 120_000 });
      const data = await parseApiJson<{
        appended?: number;
        parsed?: number;
        scanned?: number;
        excelRowCount?: number;
        error?: string;
      }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);

      if ((data.appended ?? 0) > 0) {
        setInfo(`+${data.appended} nayi row save (${data.excelRowCount ?? 0} total Excel mein)`);
        pushLog(setUiLogs, `Saved +${data.appended} (total=${data.excelRowCount ?? 0})`);
      } else {
        pushLog(setUiLogs, `Poll OK — koi naya complete task nahi (scanned=${data.scanned ?? 0})`);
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
  }, [initGmailPay, refreshStatus]);

  useEffect(() => {
    if (!watching) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = null;
      return;
    }
    void pollOnce();
    pollRef.current = setInterval(() => {
      void pollOnce();
    }, POLL_MS);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [watching, pollOnce]);

  const downloadExcel = () => {
    window.open(apiUrl("/api/gmail-pay/excel"), "_blank");
  };

  const resetSave = async () => {
    if (!window.confirm("Gmail Pay Excel + scan reset — sab delete. Continue?")) return;
    try {
      const res = await apiFetch("/api/gmail-pay/reset", { method: "POST" });
      const data = await parseApiJson<{ ok?: boolean; message?: string; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo(data.message ?? "Reset OK");
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reset failed");
    }
  };

  const rowCount = status?.excelRowCount ?? 0;
  const loggedIn = status?.telegramReady;
  const needsPassword = status?.authStep === "needs_password";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {loggedIn && (
        <div className="lg:col-span-3 rounded-lg border border-green-500/50 bg-green-500/10 p-3">
          <p className="text-sm font-mono text-green-300 font-semibold flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
            Gmail Pay ready — @{GMAIL_PAY_BOT} · LIVE SAVE se auto save
          </p>
          <p className="text-[10px] font-mono text-green-200/70 mt-1">
            TELEGRAM → EXCEL alag hai — wahan kuch change nahi. Har {POLL_MS / 1000}s poll.
          </p>
        </div>
      )}

      <div className="lg:col-span-1 space-y-4">
        <Card className="border-border bg-card/50">
          <CardHeader className="pb-3">
            <CardTitle className="text-xs font-mono uppercase tracking-wider text-muted-foreground flex items-center gap-2">
              <Wallet className="w-4 h-4 text-primary" />
              Gmail Pay Bot
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-mono flex-wrap">
              <span>Bot:</span>
              <Badge variant="outline" className="font-mono">@{GMAIL_PAY_BOT}</Badge>
              <span>Telegram:</span>
              {loggedIn
                ? <Badge className="bg-green-500/20 text-green-400 border-green-500/30">LOGGED IN</Badge>
                : <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30">LOGIN NEEDED</Badge>}
              <span>Saved:</span>
              <Badge variant="outline">{rowCount} rows</Badge>
            </div>
          </CardContent>
        </Card>

        {!loggedIn && (
          <Card className="border-border bg-card/50">
            <CardHeader className="pb-3">
              <CardTitle className="text-xs font-mono uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-primary" />
                Telegram Login
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-[10px] text-muted-foreground font-mono leading-relaxed">
                Sirf 10 digit number daalo — <strong>{PHONE_PREFIX}</strong> pehle se set hai.
              </p>
              <div className="flex gap-2">
                <div className="flex items-center px-3 rounded-md border border-border bg-muted/30 font-mono text-sm text-muted-foreground shrink-0">
                  {PHONE_PREFIX}
                </div>
                <Input
                  placeholder="9876543210"
                  value={phoneDigits}
                  onChange={e => setPhoneDigits(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  className="font-mono text-sm"
                  inputMode="numeric"
                  maxLength={10}
                />
              </div>
              <Button variant="outline" className="w-full font-mono" onClick={() => void sendCode()} disabled={loading || apiOnline === false}>
                {loading ? "WAIT..." : "SEND CODE"}
              </Button>
              <Input
                placeholder="Telegram code (5 digits)"
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, ""))}
                className="font-mono text-sm"
                maxLength={6}
              />
              <Button className="w-full font-mono" onClick={() => void verifyCode()} disabled={loading}>
                VERIFY CODE
              </Button>
              {needsPassword && (
                <>
                  <Input
                    type="password"
                    placeholder="Telegram 2FA password"
                    value={telegramPassword}
                    onChange={e => setTelegramPassword(e.target.value)}
                    className="font-mono text-sm"
                  />
                  <Button className="w-full font-mono" onClick={() => void verifyPassword()} disabled={loading}>
                    VERIFY 2FA
                  </Button>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <div className="lg:col-span-2 space-y-4">
        <div className="flex flex-wrap gap-2 items-center">
          <Button
            onClick={() => setWatching(w => !w)}
            disabled={!loggedIn || apiOnline === false}
            className="font-mono"
            variant={watching ? "destructive" : "default"}
          >
            {watching
              ? <><Pause className="w-4 h-4 mr-2" />STOP LIVE SAVE</>
              : <><Play className="w-4 h-4 mr-2" />START LIVE SAVE</>}
          </Button>
          <Button variant="outline" onClick={() => void pollOnce()} disabled={polling || !loggedIn} className="font-mono">
            {polling ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />POLLING...</> : <><RefreshCw className="w-4 h-4 mr-2" />POLL NOW</>}
          </Button>
          <Button variant="outline" onClick={downloadExcel} disabled={rowCount === 0} className="font-mono">
            <Download className="w-4 h-4 mr-2" />DOWNLOAD EXCEL ({rowCount})
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void resetSave()} className="font-mono text-xs text-amber-400">
            Reset save
          </Button>
        </div>

        <p className="text-[10px] font-mono text-muted-foreground leading-relaxed border border-border/50 rounded p-2 bg-card/30">
          <Save className="w-3 h-3 inline mr-1" />
          App Password ke baad task delete ho jata hai — <strong>LIVE SAVE ON</strong> rakho jab kaam kar rahe ho.
          Login ek baar, phir kabhi bhi wapas aake LIVE SAVE chalao — purane + naye dono save honge.
        </p>

        {error && <p className="text-sm font-mono text-red-400">{error}</p>}
        {info && <p className="text-sm font-mono text-green-400/90">{info}</p>}

        <Card className="border-border bg-card/50 overflow-hidden">
          <div className="border-b border-border p-3 text-xs font-mono text-muted-foreground">
            Excel preview — {rowCount} total rows (Gmail / Pass / 2FA / App Password)
          </div>
          <div className="overflow-auto max-h-[280px]">
            {(status?.recentRows?.length ?? 0) > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="font-mono text-xs">Gmail</TableHead>
                    <TableHead className="font-mono text-xs">Pass</TableHead>
                    <TableHead className="font-mono text-xs">App Password</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status!.recentRows.map((row, i) => (
                    <TableRow key={i} className="font-mono text-sm">
                      <TableCell>{row[0]}</TableCell>
                      <TableCell className="text-muted-foreground">{row[1] ? "••••••" : "—"}</TableCell>
                      <TableCell className="text-muted-foreground">{row[3] ? "••••••" : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="p-8 text-center text-sm text-muted-foreground font-mono">
                Login karo → LIVE SAVE start karo → Gmail Pay bot pe kaam karo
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
