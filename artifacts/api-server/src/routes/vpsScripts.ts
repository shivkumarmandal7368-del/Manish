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
  "vps-paste-install.sh",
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

async function readScript(name: string): Promise<string | null> {
  if (!ALLOWED.has(name)) return null;
  const candidates = [
    path.join(VPS_SCRIPTS_DIR, name),
    path.resolve(process.cwd(), "artifacts/virtual-device/scripts", name),
    path.resolve(process.cwd(), "../virtual-device/scripts", name),
  ];
  for (const p of candidates) {
    try {
      return await readFile(p, "utf8");
    } catch { /* try next */ }
  }
  return null;
}

const router: IRouter = Router();

router.get("/virtual-device/vps-scripts/:name", async (req, res) => {
  const name = path.basename(req.params.name);
  const body = await readScript(name);
  if (!body) {
    res.status(404).send("not found");
    return;
  }
  let out = body;
  if (name === "vps-quick-setup.sh") {
    out = out.replace("__SCRIPT_BASE__", scriptBaseUrl(req));
  }
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(out);
});

/** Termux: curl Replit | bash — self-contained FAST agent (no GitHub). */
router.get("/virtual-device/vps-setup.sh", async (req, res) => {
  const body = await readScript("vps-paste-install.sh");
  if (!body) {
    res.status(500).send("vps-paste-install.sh missing on server — contact admin");
    return;
  }
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(body);
});

export default router;
