/** Gmail browser checks must never run on the server's datacenter egress IP. */
export function hasConfiguredProxy(proxy?: string, proxies?: string[]): boolean {
  if (proxy?.trim()) return true;
  return Array.isArray(proxies) && proxies.some((p) => typeof p === "string" && p.trim().length > 0);
}

export const PROXY_REQUIRED_MESSAGE =
  "Residential proxy required — Gmail check sirf aapke proxy se hoga, Replit/datacenter IP se nahi";

/** Rotating residential pools occasionally return a datacenter node (~1 in 10). */
export const MAX_DATACENTER_EXIT_RETRIES = 10;
