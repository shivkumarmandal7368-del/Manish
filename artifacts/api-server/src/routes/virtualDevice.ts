import { Router, type IRouter } from "express";
import {
  connectEmulator,
  getEmulatorScreenshotPng,
  getVirtualDeviceStatus,
  requestFarmerTask,
  saveVirtualDeviceConfig,
  startGmailCreateJob,
  submitGmailCreateOtp,
  syncGmailCreateFromTelegram,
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
