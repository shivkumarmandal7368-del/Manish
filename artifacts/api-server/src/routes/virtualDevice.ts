import { Router, type IRouter } from "express";
import {
  connectEmulator,
  emulatorKey,
  emulatorOpenSignup,
  emulatorTap,
  emulatorTapLabel,
  emulatorTypeText,
  getEmulatorScreenshotPng,
  getVirtualDeviceStatus,
  markTaskAwaitingOtp,
  queueEmulatorHideKeyboard,
  queueEmulatorKey,
  queueEmulatorTap,
  queueEmulatorTapLabel,
  queueEmulatorTypeText,
  requestFarmerTask,
  saveVirtualDeviceConfig,
  startGmailCreateJob,
  streamEmulatorLive,
  submitGmailCreateOtp,
  syncEmulatorTimezoneFromProxy,
  syncGmailCreateFromTelegram,
  emulatorHideKeyboard,
} from "../lib/virtualDevice/service.js";

const router: IRouter = Router();

router.get("/virtual-device/status", async (_req, res) => {
  try {
    res.json(await getVirtualDeviceStatus());
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/config", async (req, res) => {
  try {
    const { adbHost, adbPort, emulatorSerial, proxy, proxies, proxyAgentPort, farmerBot } = req.body as {
      adbHost?: string;
      adbPort?: string;
      emulatorSerial?: string;
      proxy?: string;
      proxies?: string[];
      proxyAgentPort?: number;
      farmerBot?: string;
    };
    const config = await saveVirtualDeviceConfig({
      adbHost,
      adbPort,
      emulatorSerial,
      proxy,
      proxies,
      proxyAgentPort,
      farmerBot,
    });
    res.json({ ok: true, config });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/connect", async (_req, res) => {
  try {
    res.json(await connectEmulator());
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get("/virtual-device/emulator/stream", (req, res) => {
  streamEmulatorLive(res, () => undefined);
});

router.get("/virtual-device/emulator/screenshot", async (_req, res) => {
  try {
    const png = await getEmulatorScreenshotPng();
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(png);
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/tap", (req, res) => {
  try {
    const x = Number(req.body?.x);
    const y = Number(req.body?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      res.status(400).json({ error: "x, y required" });
      return;
    }
    queueEmulatorTap(x, y);
    res.json({ ok: true, queued: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/tap-sync", async (req, res) => {
  try {
    const x = Number(req.body?.x);
    const y = Number(req.body?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      res.status(400).json({ error: "x, y required" });
      return;
    }
    await emulatorTap(x, y);
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/tap-label", (req, res) => {
  try {
    const label = String(req.body?.label ?? "").trim();
    if (!label) {
      res.status(400).json({ error: "label required (e.g. Create account, SKIP, NEXT)" });
      return;
    }
    queueEmulatorTapLabel(label);
    res.json({ ok: true, queued: true, label });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/hide-keyboard", (_req, res) => {
  try {
    queueEmulatorHideKeyboard();
    res.json({ ok: true, queued: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/sync-timezone", async (_req, res) => {
  try {
    res.json({ ok: true, ...(await syncEmulatorTimezoneFromProxy()) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/key", (req, res) => {
  try {
    const key = String(req.body?.key ?? "").trim();
    if (!key) {
      res.status(400).json({ error: "key required (back, home, enter)" });
      return;
    }
    queueEmulatorKey(key);
    res.json({ ok: true, queued: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/text", (req, res) => {
  try {
    const text = String(req.body?.text ?? "");
    if (!text) {
      res.status(400).json({ error: "text required" });
      return;
    }
    queueEmulatorTypeText(text);
    res.json({ ok: true, queued: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/emulator/open-signup", async (_req, res) => {
  try {
    await emulatorOpenSignup();
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/tasks/:id/manual-ready", async (req, res) => {
  try {
    res.json({ ok: true, task: await markTaskAwaitingOtp(req.params.id) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/telegram/request-task", async (_req, res) => {
  try {
    res.json({ ok: true, ...(await requestFarmerTask()) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/telegram/sync", async (_req, res) => {
  try {
    res.json(await syncGmailCreateFromTelegram());
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/tasks/:id/start", async (req, res) => {
  try {
    const phone = String(req.body?.phone ?? "").trim();
    if (!phone) {
      res.status(400).json({ error: "Phone number required" });
      return;
    }
    res.json({ ok: true, task: await startGmailCreateJob(req.params.id, phone) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.post("/virtual-device/tasks/:id/otp", async (req, res) => {
  try {
    const otp = String(req.body?.otp ?? "").trim();
    if (!otp) {
      res.status(400).json({ error: "OTP required" });
      return;
    }
    res.json({ ok: true, task: await submitGmailCreateOtp(req.params.id, otp) });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
