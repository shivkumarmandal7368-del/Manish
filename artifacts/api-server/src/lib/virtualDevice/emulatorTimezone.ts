/** Proxy country → Android timezone (signup fingerprint match). */

const COUNTRY_TZ: Record<string, string> = {
  in: "Asia/Kolkata",
  us: "America/New_York",
  uk: "Europe/London",
  gb: "Europe/London",
  ca: "America/Toronto",
  au: "Australia/Sydney",
  de: "Europe/Berlin",
  fr: "Europe/Paris",
  es: "Europe/Madrid",
  it: "Europe/Rome",
  br: "America/Sao_Paulo",
  mx: "America/Mexico_City",
  jp: "Asia/Tokyo",
  kr: "Asia/Seoul",
  sg: "Asia/Singapore",
  ae: "Asia/Dubai",
  id: "Asia/Jakarta",
  ph: "Asia/Manila",
  th: "Asia/Bangkok",
  vn: "Asia/Ho_Chi_Minh",
  pk: "Asia/Karachi",
  bd: "Asia/Dhaka",
  ng: "Africa/Lagos",
  za: "Africa/Johannesburg",
};

const COUNTRY_LOCALE: Record<string, string> = {
  in: "en-IN",
  us: "en-US",
  uk: "en-GB",
  gb: "en-GB",
};

/** Parse `country-in` from proxy username / URL. */
export function countryFromProxy(proxy?: string): string | null {
  if (!proxy?.trim()) return null;
  const m = proxy.match(/country-([a-z]{2})/i);
  return m ? m[1]!.toLowerCase() : null;
}

export function timezoneForProxy(proxy?: string): string {
  const cc = countryFromProxy(proxy);
  if (cc && COUNTRY_TZ[cc]) return COUNTRY_TZ[cc]!;
  return "Asia/Kolkata";
}

export function localeForProxy(proxy?: string): string {
  const cc = countryFromProxy(proxy);
  if (cc && COUNTRY_LOCALE[cc]) return COUNTRY_LOCALE[cc]!;
  return "en-US";
}
