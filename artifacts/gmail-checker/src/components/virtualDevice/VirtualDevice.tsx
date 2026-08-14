import React, { useCallback, useEffect, useRef, useState } from "react";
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
  emulatorAgentOk?: boolean;
  controlMode?: "vps-fast" | "remote-adb-slow" | "none";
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
  const [manualMode, setManualMode] = useState(true);
  const [liveMode, setLiveMode] = useState(true);
  const [screenDataUrl, setScreenDataUrl] = useState("");
  const [screenError, setScreenError] = useState("");
  const [streamOk, setStreamOk] = useState(false);
  const [pendingAction, setPendingAction] = useState("");
  const [manualText, setManualText] = useState("");
  const [tapRipple, setTapRipple] = useState<{ x: number; y: number } | null>(null);
  const lastTapAtRef = useRef(0);
  const isTouchDevice = typeof window !== "undefined" && "ontouchstart" in window;
  const screenImgRef = useRef<HTMLImageElement>(null);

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
    if (!liveMode || !showScreen || !adbHost.trim() || pendingAction) {
      if (pendingAction) setStreamOk(false);
      return;
    }
    const url = apiUrl("/api/virtual-device/emulator/stream");
    let es: EventSource | null = null;
    let reconnectTimer: number | undefined;
    let closed = false;

    const connect = () => {
      if (closed) return;
      es?.close();
      es = new EventSource(url);
      es.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data as string) as { type?: string; b64?: string; message?: string };
          if (data.type === "frame" && data.b64) {
            setScreenDataUrl(`data:image/jpeg;base64,${data.b64}`);
            setStreamOk(true);
          } else if (data.type === "error" && data.message) {
            setStreamOk(false);
            setScreenError(data.message);
          }
        } catch { /* ignore */ }
      };
      es.onerror = () => {
        setStreamOk(false);
        es?.close();
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      es?.close();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
    };
  }, [liveMode, showScreen, adbHost, pendingAction]);

  // Screenshot polling — SSE often fails on Replit :5173 proxy; polling always works
  useEffect(() => {
    if (!showScreen || !adbHost.trim() || pendingAction) return;
    let cancelled = false;
    let blobUrl: string | null = null;

    const poll = async () => {
      if (liveMode && streamOk) return;
      try {
        const res = await fetch(apiUrl(`/api/virtual-device/emulator/screenshot.jpg?t=${Date.now()}`));
        if (!res.ok) {
          const text = await res.text();
          let msg = text.slice(0, 160);
          try {
            const j = JSON.parse(text) as { error?: string };
            if (j.error) msg = j.error;
          } catch { /* raw text */ }
          throw new Error(msg);
        }
        const blob = await res.blob();
        if (cancelled || !blob.type.startsWith("image/")) return;
        const url = URL.createObjectURL(blob);
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        blobUrl = url;
        setScreenDataUrl(url);
        setScreenError("");
      } catch (e) {
        if (!cancelled) {
          setScreenError(e instanceof Error ? e.message : String(e));
        }
      }
    };

    void poll();
    const id = window.setInterval(() => void poll(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [showScreen, adbHost, pendingAction, liveMode, streamOk]);

  useEffect(() => {
    if (liveMode || !showScreen || !adbHost.trim()) return;
    const id = window.setInterval(() => setScreenTick(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [liveMode, showScreen, adbHost]);

  const screenSrc = screenDataUrl
    || (adbHost.trim() ? `${apiUrl("/api/virtual-device/emulator/screenshot.jpg")}?t=${screenTick}` : "");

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
      const res = await parseApiJson<{ message?: string; emulator?: VdStatus["emulator"]; timezone?: string }>(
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

  const bumpScreen = () => setScreenTick(Date.now());

  const fireTap = async (x: number, y: number, rippleX?: number, rippleY?: number, retry = 0) => {
    const now = Date.now();
    if (retry === 0 && now - lastTapAtRef.current < 400) return;
    if (retry === 0) lastTapAtRef.current = now;
    if (rippleX != null && rippleY != null && retry === 0) {
      setTapRipple({ x: rippleX, y: rippleY });
      window.setTimeout(() => setTapRipple(null), 450);
    }
    setPendingAction(retry > 0 ? "tap retry" : "tap");
    setError("");
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/tap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ x, y }),
        timeoutMs: 45_000,
      }));
      setInfo(retry > 0 ? "Tap ✓ (retry)" : "Tap ✓");
      bumpScreen();
    } catch (e) {
      if (retry < 1) {
        await fireTap(x, y, rippleX, rippleY, retry + 1);
      } else {
        setError(e instanceof Error ? e.message : "Tap failed — Connect dubara dabao");
      }
    } finally {
      setPendingAction("");
    }
  };

  const tapScreenCoords = (clientX: number, clientY: number) => {
    const img = screenImgRef.current;
    if (!img) return;
    const rect = img.getBoundingClientRect();
    const relX = clientX - rect.left;
    const relY = clientY - rect.top;
    if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) return;
    if (!img.naturalWidth || !img.naturalHeight) return;
    const scaleX = img.naturalWidth / rect.width;
    const scaleY = img.naturalHeight / rect.height;
    void fireTap(relX * scaleX, relY * scaleY, relX, relY);
  };

  const onScreenClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!manualMode || isTouchDevice) return;
    tapScreenCoords(e.clientX, e.clientY);
  };

  const onScreenTouch = (e: React.TouchEvent<HTMLImageElement>) => {
    if (!manualMode) return;
    e.preventDefault();
    const touch = e.changedTouches[0];
    if (!touch) return;
    tapScreenCoords(touch.clientX, touch.clientY);
  };

  const tapLabel = async (label: string) => {
    setPendingAction(label);
    setError("");
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/tap-label", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
        timeoutMs: 30_000,
      }));
      setInfo(`${label} ✓`);
      bumpScreen();
    } catch (e) {
      setError(e instanceof Error ? e.message : `Tap ${label} failed`);
    } finally {
      setPendingAction("");
    }
  };

  const hideKeyboard = async () => {
    setPendingAction("keyboard");
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/hide-keyboard", { method: "POST", timeoutMs: 30_000 }));
      setInfo("Keyboard hidden ✓");
      bumpScreen();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Keyboard hide failed");
    } finally {
      setPendingAction("");
    }
  };

  const syncTimezone = async () => {
    setLoading(true); setError("");
    try {
      const res = await parseApiJson<{ timezone?: string; locale?: string }>(
        await apiFetch("/api/virtual-device/emulator/sync-timezone", { method: "POST" }),
      );
      setInfo(`Timezone set: ${res.timezone ?? "?"} (${res.locale ?? "?"})`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Timezone sync failed");
    } finally { setLoading(false); }
  };

  const emulatorKey = async (key: string) => {
    setPendingAction(key);
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key }),
        timeoutMs: 30_000,
      }));
      setInfo(`${key} ✓`);
      bumpScreen();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Key failed");
    } finally {
      setPendingAction("");
    }
  };

  const sendManualText = async () => {
    if (!manualText.trim()) return;
    const text = manualText;
    setManualText("");
    setPendingAction("paste");
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        timeoutMs: 30_000,
      }));
      setInfo("Pasted ✓");
      bumpScreen();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Paste failed");
      setManualText(text);
    } finally {
      setPendingAction("");
    }
  };

  const openSignup = async () => {
    setError("");
    try {
      await parseApiJson(await apiFetch("/api/virtual-device/emulator/open-signup", { method: "POST" }));
      setInfo("Play Store → Add Google account khula");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Open signup failed");
    }
  };

  const markManualReady = async () => {
    if (!selectedId) { setError("Pehle task table se row select karo"); return; }
    setLoading(true); setError("");
    try {
      await parseApiJson(await apiFetch(`/api/virtual-device/tasks/${selectedId}/manual-ready`, { method: "POST" }));
      setInfo("Manual signup done — ab OTP daalo aur SUBMIT OTP dabao");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Manual ready failed");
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
      {status?.version != null && status.version < 21 && (
        <p className="text-sm text-yellow-400 border border-yellow-500/40 rounded-md p-2">
          Purana API v{status.version} — Replit Shell: <code className="text-primary">git pull && bash scripts/shell-restore.sh</code> (v21 = screen fix)
        </p>
      )}
      {status?.controlMode === "remote-adb-slow" && (
        <p className="text-sm text-orange-400 border border-orange-500/40 rounded-md p-2 space-y-1">
          <strong>SLOW mode</strong> — VPS pe scripts upload karo. Termux (SSH) mein ye line (GitHub private hai — Replit se):
          <code className="block text-primary text-[10px] mt-1 break-all">
            curl -fsSL &quot;{apiUrl("/api/virtual-device/vps-setup.sh")}&quot; | bash
          </code>
          End mein <strong>FAST ✓</strong> dikhe. Pehle Replit: git pull + upgrade-api.sh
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
            <Button onClick={() => void syncTimezone()} disabled={loading} size="sm" variant="outline">Sync TZ</Button>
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
              <Badge variant="outline" className={status?.emulatorAgentOk ? "text-green-400" : "text-orange-400"}>
                {status?.emulatorAgentOk ? "FAST ✓" : "SLOW (agent OFF)"}
              </Badge>
            </div>
          )}
        </CardContent>
      </Card>

      {adbHost.trim() && (
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-base font-mono flex items-center gap-2">
              Virtual Phone
              {status?.emulatorAgentOk && (
                <Badge variant="outline" className="text-green-400 text-[10px]">FAST</Badge>
              )}
              {liveMode && streamOk && (
                <Badge variant="outline" className="text-green-400 text-[10px]">LIVE</Badge>
              )}
            </CardTitle>
            <div className="flex gap-2">
              {!liveMode && (
                <Button variant="ghost" size="sm" onClick={bumpScreen}>
                  <RefreshCw className="w-4 h-4" />
                </Button>
              )}
              <Button
                variant={liveMode ? "default" : "outline"}
                size="sm"
                onClick={() => setLiveMode(v => !v)}
              >
                {liveMode ? "Live ON" : "Live OFF"}
              </Button>
              <Button
                variant={manualMode ? "default" : "outline"}
                size="sm"
                onClick={() => setManualMode(v => !v)}
              >
                {manualMode ? "Manual ON" : "Manual OFF"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setShowScreen(v => !v)}>
                {showScreen ? "Hide" : "Show"}
              </Button>
            </div>
          </CardHeader>
          {showScreen && (
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {liveMode && streamOk
                  ? "LIVE ✓ — tap dabao, \"Tap ✓\" aane tak wait. Fail ho to auto retry."
                  : screenError
                    ? `Screen: ${screenError}`
                    : liveMode
                      ? "Screenshot load ho rahi hai... (2–3 sec)"
                      : "Live OFF — screenshot har 5 sec"}
              </p>
              <div
                className={`relative rounded border overflow-hidden bg-black/40 max-w-md mx-auto ${
                  manualMode ? "border-primary cursor-crosshair" : "border-border"
                }`}
                style={{ touchAction: "none" }}
              >
                <img
                  ref={screenImgRef}
                  src={screenSrc}
                  alt="VPS emulator screen"
                  className="w-full h-auto select-none pointer-events-auto"
                  draggable={false}
                  onClick={onScreenClick}
                  onTouchEnd={onScreenTouch}
                  onError={() => { setStreamOk(false); }}
                />
                {tapRipple && (
                  <span
                    className="absolute w-8 h-8 -ml-4 -mt-4 rounded-full border-2 border-primary bg-primary/30 pointer-events-none animate-ping"
                    style={{ left: tapRipple.x, top: tapRipple.y }}
                  />
                )}
              </div>
              {pendingAction && (
                <p className="text-xs text-center text-primary flex items-center justify-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {pendingAction === "tap" ? "Tap bhej rahe hain..." : `${pendingAction}...`}
                </p>
              )}
              {manualMode && (
                <div className="space-y-2 max-w-md mx-auto">
                  <div className="flex flex-wrap gap-2 justify-center">
                    <Button size="sm" variant="default" disabled={!!pendingAction} onClick={() => void tapLabel("Create account")}>
                      Create account
                    </Button>
                    <Button size="sm" variant="secondary" disabled={!!pendingAction} onClick={() => void tapLabel("SKIP")}>SKIP</Button>
                    <Button size="sm" variant="secondary" disabled={!!pendingAction} onClick={() => void tapLabel("NEXT")}>NEXT</Button>
                    <Button size="sm" variant="outline" disabled={!!pendingAction} onClick={() => void hideKeyboard()}>⌨ Hide</Button>
                  </div>
                  <div className="flex flex-wrap gap-2 justify-center">
                    <Button size="sm" variant="outline" disabled={!!pendingAction} onClick={() => void emulatorKey("back")}>◀ Back</Button>
                    <Button size="sm" variant="outline" disabled={!!pendingAction} onClick={() => void emulatorKey("home")}>⌂ Home</Button>
                    <Button size="sm" variant="outline" disabled={!!pendingAction} onClick={() => void emulatorKey("enter")}>↵ Enter</Button>
                    <Button size="sm" variant="outline" disabled={!!pendingAction} onClick={() => void openSignup()}>Open Signup</Button>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={manualText}
                      onChange={e => setManualText(e.target.value)}
                      placeholder="Text — Paste dabao"
                      className="font-mono text-xs"
                      disabled={!!pendingAction}
                      onKeyDown={e => { if (e.key === "Enter") void sendManualText(); }}
                    />
                    <Button size="sm" disabled={!manualText.trim() || !!pendingAction} onClick={() => void sendManualText()}>Paste</Button>
                  </div>
                  <Button
                    className="w-full"
                    variant="secondary"
                    size="sm"
                    disabled={!selectedId || !!pendingAction}
                    onClick={() => void markManualReady()}
                  >
                    Phone OTP ready (manual signup done)
                  </Button>
                </div>
              )}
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
            <strong>Auto:</strong> NEW TASK → phone → START SIGNUP (slow).{" "}
            <strong>Manual (recommended):</strong> Virtual Phone pe khud tap karke signup → Phone OTP ready → OTP → SUBMIT.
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
