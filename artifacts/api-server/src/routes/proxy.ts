import { Router } from "express";
import { spawn } from "child_process";

const router = Router();

/**
 * POST /api/proxy/check
 * Body: { proxy: string }
 *
 * Tests whether the given proxy URL actually works by fetching the exit IP
 * through it using Python requests (already installed for gmail_uc_checker).
 *
 * Returns:
 *   { ok: true,  ip: "1.2.3.4" }          — proxy works, this is the exit IP
 *   { ok: false, error: "reason..." }      — proxy failed (407, timeout, etc.)
 */
router.post("/proxy/check", (req, res) => {
  const { proxy } = req.body as { proxy?: unknown };

  if (!proxy || typeof proxy !== "string") {
    res.status(400).json({ ok: false, error: "proxy field required" });
    return;
  }

  const script = `
import sys, json, requests
from urllib.parse import urlsplit, urlunsplit

raw_proxy_url = sys.stdin.readline().strip()

# The browser checker supports HTTP proxy gateways. A number of residential
# proxy dashboards show an https:// example even though the gateway itself
# speaks the HTTP CONNECT protocol. Requests interprets https:// as TLS to the
# proxy and fails before it can authenticate, so normalize that common form.
if "://" not in raw_proxy_url:
    raw_proxy_url = "http://" + raw_proxy_url
parts = urlsplit(raw_proxy_url)
if not parts.hostname:
    raise ValueError("Proxy host missing")
if parts.scheme.lower() not in ("http", "https"):
    raise ValueError("Only HTTP proxy URLs are supported")
proxy_url = urlunsplit(("http", parts.netloc, parts.path, parts.query, parts.fragment))
try:
    r = requests.get(
        "https://api.ipify.org?format=json",
        proxies={"http": proxy_url, "https": proxy_url},
        timeout=12,
    )
    r.raise_for_status()
    ip = r.json().get("ip", "unknown")
    hosting = False
    mobile = False
    isp = None
    try:
        geo = requests.get(
            f"http://ip-api.com/json/{ip}?fields=status,hosting,mobile,isp",
            timeout=8,
        )
        if geo.ok:
            g = geo.json()
            if g.get("status") == "success":
                hosting = bool(g.get("hosting"))
                mobile = bool(g.get("mobile"))
                isp = g.get("isp")
    except Exception:
        pass
    if hosting:
        print(json.dumps({
            "ok": False,
            "ip": ip,
            "hosting": True,
            "mobile": mobile,
            "isp": isp,
            "error": "Datacenter IP detect hua — residential/mobile proxy lagao (Replit IP se check block hai)",
        }))
    else:
        print(json.dumps({"ok": True, "ip": ip, "hosting": hosting, "mobile": mobile, "isp": isp}))
except requests.exceptions.ProxyError as e:
    msg = str(e)
    if "407" in msg:
        print(json.dumps({"ok": False, "error": "407 — username ya password galat hai, ya plan expire ho gaya"}))
    else:
        print(json.dumps({"ok": False, "error": f"Proxy connection failed: {msg[:200]}"}))
except requests.exceptions.ConnectTimeout:
    print(json.dumps({"ok": False, "error": "Proxy timeout — host unreachable ya port band hai"}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)[:200]}))
`;

  const proc = spawn("python3", ["-c", script], {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });

  let out = "";

  const timer = setTimeout(() => {
    try { proc.kill(); } catch {}
    if (!res.headersSent) {
      res.json({ ok: false, error: "Proxy check timeout (15s) — host unreachable" });
    }
  }, 15_000);

  proc.stdout.on("data", (d: Buffer) => { out += d.toString(); });
  proc.stderr.on("data", () => {}); // suppress Python tracebacks from server logs

  proc.stdin.write(proxy + "\n", "utf8");
  proc.stdin.end();

  proc.on("close", () => {
    clearTimeout(timer);
    if (res.headersSent) return;
    try {
      const lastLine = out.trim().split("\n").filter(Boolean).pop() ?? "";
      const parsed = JSON.parse(lastLine);
      res.json(parsed);
    } catch {
      res.json({ ok: false, error: "Unexpected response from proxy check" });
    }
  });

  proc.on("error", (err) => {
    clearTimeout(timer);
    if (!res.headersSent) {
      res.json({ ok: false, error: `Failed to spawn python3: ${err.message}` });
    }
  });
});

export default router;
