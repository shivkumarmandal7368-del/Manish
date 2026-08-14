import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router, type IRouter, type Request, type Response } from "express";

const API_SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const VPS_SCRIPTS_DIR = path.resolve(API_SERVER_ROOT, "..", "virtual-device", "scripts");

const ALLOWED = new Set([
  "env.sh",
  "vps-fix-proxy.sh",
  "vps-quick-setup.sh",
  "proxy-agent.py",
  "proxy-agent-start.sh",
  "emulator-agent.py",
  "emulator-agent-start.sh",
  "adb-server-start.sh",
  "android-start.sh",
  "android-status.sh",
  "android-restart.sh",
]);

function scriptBaseUrl(req: Request): string {
  const proto = req.get("x-forwarded-proto") ?? req.protocol;
  const host = req.get("x-forwarded-host") ?? req.get("host") ?? "localhost";
  return `${proto}://${host}/api/virtual-device/vps-scripts`;
}

async function readScript(name: string): Promise<string> {
  if (!ALLOWED.has(name)) throw new Error("not found");
  return readFile(path.join(VPS_SCRIPTS_DIR, name), "utf8");
}

const router: IRouter = Router();

router.get("/virtual-device/vps-scripts/:name", async (req, res) => {
  try {
    const name = path.basename(req.params.name);
    let body = await readScript(name);
    if (name === "vps-quick-setup.sh") {
      body = body.replace("__SCRIPT_BASE__", scriptBaseUrl(req));
    }
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch {
    res.status(404).send("not found");
  }
});

/** Termux one-liner — private GitHub repo ke liye (raw 404). */
router.get("/virtual-device/vps-setup.sh", async (req, res) => {
  try {
    const base = scriptBaseUrl(req);
    let body = await readScript("vps-quick-setup.sh");
    body = body.replace("__SCRIPT_BASE__", base);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch (err: unknown) {
    res.status(500).send(err instanceof Error ? err.message : String(err));
  }
});

export default router;
