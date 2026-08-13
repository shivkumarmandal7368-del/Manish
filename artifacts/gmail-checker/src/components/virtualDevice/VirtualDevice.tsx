import React, { useCallback, useEffect, useState } from "react";
import { apiFetch, apiUrl, parseApiJson } from "@/lib/apiBase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, RefreshCw, Smartphone, Play, CheckCircle2, AlertTriangle } from "lucide-react";

import { Textarea } from "@/components/ui/textarea";

type VdTask = {
  id: string;
  email: string;
  password: string;
  firstName?: string;
  lastName?: string;
  status: string;
  phone?: string;
  error?: string;
  exitIp?: string;
  proxySession?: string;
};

type VdStatus = {
  version?: number;
  config?: { adbHost?: string; adbPort?: string; proxy?: string; proxies?: string[]; farmerBot?: string };
  taskCount?: number;
  pendingCount?: number;
  tasks?: VdTask[];
  emulator?: { booted: boolean; playStore: boolean; gms: boolean } | null;
  adbDevices?: string;
  proxyAgentOk?: boolean;
};

const LS_PROXY = "vbc_proxy";
const DEFAULT_VPS_IP = "151.247.197.242";
const DEFAULT_PROXY_LINE = "rp.scrapegw.com:6060:qz1kytn61xw4suv-country-in:ii3pduweunennc3";
const parseProxies = (text: string) => text.split(/\n+/).map(l => l.trim()).filter(Boolean);

const STATUS_COLOR: Record<string, string> = {
  pending: "bg-yellow-500/20 text-yellow-400",
  running: "bg-blue-500/20 text-blue-400",
  awaiting_otp: "bg-purple-500/20 text-purple-400",
  completed: "bg-green-500/20 text-green-400",
  failed: "bg-red-500/20 text-red-400",
};

export function VirtualDevice() {
  const [status, setStatus] = useState<VdStatus | null>(null);
  const [adbHost, setAdbHost] = useState(DEFAULT_VPS_IP);
  const [proxyText, setProxyText] = useState(() => {
    try {
      const v = localStorage.getItem(LS_PROXY);
      if (v != null) {
        const parsed = JSON.parse(v) as string;
        if (parsed.trim()) return parsed;
      }
    } catch { /* ignore */ }
    return DEFAULT_PROXY_LINE;
  });
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [farmerBot, setFarmerBot] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [screenTick, setScreenTick] = useState(0);
  const [showScreen, setShowScreen] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch("/api/virtual-device/status");
      const data = await parseApiJson<VdStatus>(res);
      setStatus(data);
      if (data.config?.adbHost) setAdbHost(data.config.adbHost);
      if (data.config?.proxy) setProxyText(data.config.proxy);
      else if (data.config?.proxies?.[0]) setProxyText(data.config.proxies[0]);
      if (data.config?.farmerBot) setFarmerBot(data.config.farmerBot);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Status failed");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!showScreen || !adbHost.trim()) return;
    const id = window.setInterval(() => setScreenTick(Date.now()), 3000);
    return () => window.clearInterval(id);
  }, [showScreen, adbHost]);

  const screenSrc = adbHost.trim()
    ? `${apiUrl("/api/virtual-device/emulator/screenshot")}?t=${screenTick}`
    : "";

  useEffect(() => {
    try { localStorage.setItem(LS_PROXY, JSON.stringify(proxyText)); } catch {}
  }, [proxyText]);

  const saveConfig = async () => {
    setLoading(true); setError("");
    const proxies = parseProxies(proxyText);
    if (proxies.length === 0) {
      setError("Residential proxy required — Browser Check wala proxy yahan bhi");
      setLoading(false);
      return;
    }
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adbHost: adbHost.trim(),
          farmerBot: farmerBot.trim().replace(/^@/, ""),
          ...(proxies.length > 1 ? { proxies } : { proxy: proxies[0] }),
        }),
      }));
      setInfo("VPS + proxy saved — ek proxy, har account ek sticky IP");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally { setLoading(false); }
  };

  const connectEmu = async () => {
    setLoading(true); setError("");
    try {
      const res = await parseApiJson<{ message?: string; emulator?: VdStatus["emulator"] }>(
        await apiFetch("/api/virtual-device/emulator/connect", { method: "POST" }),
      );
      setInfo(res.message ?? "Connected");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Connect failed");
    } finally { setLoading(false); }
  };

  const requestTask = async () => {
    if (!farmerBot.trim()) {
      setError("Gmail Farmer bot @username daalo — bot profile se copy karo");
      return;
    }
    setRequesting(true); setError("");
    try {
      await saveConfig();
      const res = await parseApiJson<{ message?: string; email?: string; added?: number; taskId?: string }>(
        await apiFetch("/api/virtual-device/telegram/request-task", { method: "POST" }),
      );
      if (!res.added || !res.email) {
        setError(res.message ?? "Naya task nahi mila — Telegram mein bot reply check karo");
        setInfo("");
        return;
      }
      setInfo(res.message ?? `Task: ${res.email}`);
      if (res.taskId) setSelectedId(res.taskId);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "New task failed — Telegram login check karo");
    } finally { setRequesting(false); }
  };

  const startTask = async () => {
    if (!selectedId || !phone.trim()) { setError("Task select karo + phone number daalo"); return; }
    if (parseProxies(proxyText).length === 0) {
      setError("Pehle proxy save karo — Browser Check jaisa");
      return;
    }
    setLoading(true); setError("");
    try {
      await parseApiJson(await apiFetch(`/api/virtual-device/tasks/${selectedId}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: phone.trim() }),
        timeoutMs: 600_000,
      }));
      setInfo("Signup chal raha hai — 2-5 min wait karo...");
      await refresh();
      const latest = (await parseApiJson<VdStatus>(await apiFetch("/api/virtual-device/status"))).tasks
        ?.find(t => t.id === selectedId);
      if (latest?.status === "awaiting_otp") {
        setInfo("Phone bheja — ab OTP daalo");
      } else if (latest?.status === "failed") {
        setInfo("");
        setError(latest.error ?? "Signup failed");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Start failed");
    } finally { setLoading(false); }
  };

  const submitOtp = async () => {
    if (!selectedId || !otp.trim()) { setError("OTP daalo"); return; }
    setLoading(true); setError("");
    try {
      await parseApiJson(await apiFetch(`/api/virtual-device/tasks/${selectedId}/otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otp: otp.trim() }),
        timeoutMs: 600_000,
      }));
      setInfo("Account ban gaya + bot pe Done bheja");
      setOtp("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "OTP failed");
    } finally { setLoading(false); }
  };

  const emu = status?.emulator;
  const tasks = status?.tasks ?? [];

  return (
    <div className="space-y-4">
      {status?.version != null && status.version < 12 && (
        <p className="text-sm text-yellow-400 border border-yellow-500/40 rounded-md p-2">
          Purana API v{status.version} — Replit: <code className="text-primary">git pull && bash scripts/upgrade-api.sh</code>
        </p>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-mono flex items-center gap-2">
            <Smartphone className="w-4 h-4" /> VPS Emulator (Play Store + GMS)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            VPS pe scripts: <code className="text-primary">artifacts/virtual-device/scripts/</code>
          </p>
          <div className="flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-[200px]">
              <label className="text-xs text-muted-foreground">VPS IP (ADB server port 5037)</label>
              <Input value={adbHost} onChange={e => setAdbHost(e.target.value)} placeholder="151.247.197.242" className="font-mono" />
            </div>
            <Button onClick={saveConfig} disabled={loading} variant="outline" size="sm">Save</Button>
            <Button onClick={connectEmu} disabled={loading} size="sm">Connect</Button>
            <Button onClick={refresh} variant="ghost" size="sm"><RefreshCw className="w-4 h-4" /></Button>
          </div>
          <div>
            <label className="text-xs text-muted-foreground">Residential Proxy (ek line — sticky session, Browser Check wala same)</label>
            <Textarea
              value={proxyText}
              onChange={e => setProxyText(e.target.value)}
              placeholder="rp.scrapegw.com:6060:user-country-in:password"
              className={`font-mono text-xs min-h-[56px] mt-1 ${parseProxies(proxyText).length > 0 ? "border-green-500/50" : "border-yellow-500/40"}`}
            />
            <p className="text-[10px] text-muted-foreground mt-1">
              Ek account = ek IP (START se OTP tak same). Account complete hone ke baad agla account nayi IP.
            </p>
          </div>
          {emu && (
            <div className="flex flex-wrap gap-2 text-xs font-mono">
              <Badge variant="outline" className="text-muted-foreground">
                API v{status?.version ?? "?"}
              </Badge>
              <Badge variant="outline" className={emu.booted ? "text-green-400" : "text-red-400"}>
                Boot: {emu.booted ? "OK" : "OFF"}
              </Badge>
              <Badge variant="outline" className={emu.playStore ? "text-green-400" : "text-red-400"}>
                Play Store: {emu.playStore ? "OK" : "NO"}
              </Badge>
              <Badge variant="outline" className={emu.gms ? "text-green-400" : "text-red-400"}>
                GMS: {emu.gms ? "OK" : "NO"}
              </Badge>
              <Badge variant="outline" className={status?.proxyAgentOk ? "text-green-400" : "text-yellow-400"}>
                Proxy Agent: {status?.proxyAgentOk ? "OK" : "OFF"}
              </Badge>
            </div>
          )}
        </CardContent>
      </Card>

      {adbHost.trim() && (
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-base font-mono">Emulator Screen (live)</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => setShowScreen(v => !v)}>
              {showScreen ? "Hide" : "Show"}
            </Button>
          </CardHeader>
          {showScreen && (
            <CardContent>
              <p className="text-xs text-muted-foreground mb-2">
                Har 3 sec refresh — START SIGNUP ke dauran yahan dikhega kya ho raha hai
              </p>
              <div className="rounded border border-border overflow-hidden bg-black/40 max-w-md mx-auto">
                <img
                  src={screenSrc}
                  alt="VPS emulator screen"
                  className="w-full h-auto"
                  onError={() => { /* screenshot fail — Connect dabao */ }}
                />
              </div>
            </CardContent>
          )}
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base font-mono">Gmail Farmer PRO</CardTitle>
          <div className="flex gap-2">
            <Button onClick={requestTask} disabled={requesting || loading} size="sm" variant="default">
              {requesting ? <Loader2 className="w-4 h-4 animate-spin" /> : "NEW TASK"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <label className="text-xs text-muted-foreground">Bot @username (Gmail Farmer PRO)</label>
            <Input
              value={farmerBot}
              onChange={e => setFarmerBot(e.target.value)}
              placeholder="GmailFarmerProBot"
              className="font-mono mt-1"
            />
            <p className="text-[10px] text-muted-foreground mt-1">
              Bot button: <strong>+ New Account</strong> (jaise Telegram mein). Har baar NEW TASK = naya task table mein.
            </p>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Pass</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="text-muted-foreground text-center">No tasks — NEW TASK dabao</TableCell></TableRow>
              ) : tasks.map(t => (
                <TableRow
                  key={t.id}
                  className={selectedId === t.id ? "bg-primary/10 cursor-pointer" : "cursor-pointer"}
                  onClick={() => setSelectedId(t.id)}
                >
                  <TableCell className="font-mono text-xs">{t.email}</TableCell>
                  <TableCell className="font-mono text-xs">{t.password}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">{t.exitIp ?? "—"}</TableCell>
                  <TableCell>
                    <Badge className={STATUS_COLOR[t.status] ?? ""}>{t.status}</Badge>
                    {t.error && <span className="text-xs text-red-400 ml-1">{t.error}</span>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-mono flex items-center gap-2">
            <Play className="w-4 h-4" /> Phone + OTP
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            NEW TASK → phone daalo → START (name/DOB/gender/phone auto) → OTP → SUBMIT (username/password + bot Done auto)
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+91XXXXXXXXXX" className="font-mono" />
            <Button onClick={startTask} disabled={loading || !selectedId}>
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "START SIGNUP"}
            </Button>
            <Input value={otp} onChange={e => setOtp(e.target.value)} placeholder="OTP code" className="font-mono" />
            <Button onClick={submitOtp} disabled={loading || !selectedId} variant="secondary">SUBMIT OTP</Button>
          </div>
        </CardContent>
      </Card>

      {info && <p className="text-sm text-green-400 flex items-center gap-1"><CheckCircle2 className="w-4 h-4" />{info}</p>}
      {error && <p className="text-sm text-red-400 flex items-center gap-1"><AlertTriangle className="w-4 h-4" />{error}</p>}
    </div>
  );
}
