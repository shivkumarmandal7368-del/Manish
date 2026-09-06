import React, { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, apiUrl, isApiReachable, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Download, Loader2, Pause, Play, RefreshCw, Save, Wallet } from "lucide-react";

type GmailPayStatus = {
  parserVersion?: number;
  configured: boolean;
  chatTarget: string | null;
  telegramReady: boolean;
  excelRowCount: number;
  processedMessageCount: number;
  recentRows: string[][];
};

const POLL_MS = 12_000;

function pushLog(setter: React.Dispatch<React.SetStateAction<string[]>>, line: string) {
  const ts = new Date().toLocaleTimeString();
  setter(prev => [...prev.slice(-99), `[${ts}] ${line}`]);
}

export function GmailPaySave() {
  const [status, setStatus] = useState<GmailPayStatus | null>(null);
  const [chatTarget, setChatTarget] = useState("");
  const [watching, setWatching] = useState(false);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [uiLogs, setUiLogs] = useState<string[]>([]);
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollingRef = useRef(false);

  const refreshStatus = useCallback(async () => {
    try {
      const online = await isApiReachable();
      setApiOnline(online);
      if (!online) throw new Error("API offline — shell se start karo");

      const res = await apiFetch("/api/gmail-pay/status", { timeoutMs: 15_000 });
      const data = await parseApiJson<GmailPayStatus & { error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setStatus(data);
      if (data.chatTarget && !chatTarget) setChatTarget(data.chatTarget);
      setError("");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Status failed";
      setError(msg);
    }
  }, [chatTarget]);

  const saveConfig = async () => {
    if (!chatTarget.trim()) {
      setError("Gmail Pay bot username daalo");
      return;
    }
    setError("");
    try {
      const res = await apiFetch("/api/gmail-pay/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatTarget: chatTarget.trim().replace(/^@/, "") }),
      });
      const data = await parseApiJson<{ ok?: boolean; error?: string }>(res);
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInfo("Gmail Pay bot save ho gaya. Ab LIVE SAVE start karo.");
      pushLog(setUiLogs, `Bot saved: ${chatTarget.trim()}`);
      await refreshStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Config save failed");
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
    void refreshStatus();
  }, [refreshStatus]);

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
  const ready = status?.telegramReady && status?.configured;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {ready && (
        <div className="lg:col-span-3 rounded-lg border border-green-500/50 bg-green-500/10 p-3">
          <p className="text-sm font-mono text-green-300 font-semibold flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-green-400 animate-pulse" />
            Gmail Pay LIVE SAVE active — App Password ke baad task delete hone se pehle auto save
          </p>
          <p className="text-[10px] font-mono text-green-200/70 mt-1">
            TELEGRAM → EXCEL alag hai — ye sirf Gmail Pay bot ke liye. Har {POLL_MS / 1000}s poll.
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
            <p className="text-[10px] text-muted-foreground font-mono leading-relaxed">
              Pehle <strong>TELEGRAM → EXCEL</strong> tab se login karo. Yahan sirf Gmail Pay bot ka username daalo.
            </p>
            <Input
              placeholder="Gmail Pay bot (@username)"
              value={chatTarget}
              onChange={e => setChatTarget(e.target.value)}
              className="font-mono text-sm"
            />
            <Button className="w-full font-mono" onClick={() => void saveConfig()}>
              SAVE BOT
            </Button>
            <div className="flex items-center gap-2 text-xs font-mono flex-wrap">
              <span>Telegram:</span>
              {status?.telegramReady
                ? <Badge className="bg-green-500/20 text-green-400 border-green-500/30">LOGGED IN</Badge>
                : <Badge className="bg-amber-500/20 text-amber-400 border-amber-500/30">LOGIN NEEDED</Badge>}
              <span>Saved:</span>
              <Badge variant="outline">{rowCount} rows</Badge>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="lg:col-span-2 space-y-4">
        <div className="flex flex-wrap gap-2 items-center">
          <Button
            onClick={() => setWatching(w => !w)}
            disabled={!status?.telegramReady || !status?.configured || apiOnline === false}
            className="font-mono"
            variant={watching ? "destructive" : "default"}
          >
            {watching
              ? <><Pause className="w-4 h-4 mr-2" />STOP LIVE SAVE</>
              : <><Play className="w-4 h-4 mr-2" />START LIVE SAVE</>}
          </Button>
          <Button variant="outline" onClick={() => void pollOnce()} disabled={polling} className="font-mono">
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
          Gmail Pay mein App Password daalte hi task delete ho jata hai — isliye <strong>LIVE SAVE ON</strong> rakho jab kaam kar rahe ho.
          Har complete task se Gmail + Pass + App Password Excel mein save hoga.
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
                Abhi kuch save nahi — LIVE SAVE start karo aur Gmail Pay bot pe kaam karo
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
