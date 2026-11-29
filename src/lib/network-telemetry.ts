import { z } from "zod";

export const countryCodeSchema = z.enum(["BR", "NG", "ID", "CO", "AR"]);

export type NetworkStatus = {
  status: "ok" | "vpn" | "unsupported" | "unknown";
  countryCode: z.infer<typeof countryCodeSchema> | null;
  observedCountry: string | null;
};

export function readNetworkTelemetry(headers: Headers) {
  const trustEdge = process.env.TESTER_TRUST_EDGE_TELEMETRY === "1";
  const onVercel = process.env.VERCEL === "1";
  const edgeHeader = (vercel: string, cloudflare: string) =>
    (onVercel ? headers.get(vercel) : null) ?? (trustEdge ? headers.get(cloudflare) : null);
  const observedCountry = edgeHeader("x-vercel-ip-country", "cf-ipcountry")?.trim().toUpperCase();
  const countryCode = observedCountry && /^[A-Z]{2}$/.test(observedCountry) && observedCountry !== "XX"
    ? observedCountry : null;
  const supportedCountry = countryCodeSchema.safeParse(countryCode).data ?? null;
  const rawAsn = edgeHeader("x-vercel-ip-as-number", "cf-asn");
  const asn = rawAsn?.trim().match(/^(?:AS)?([0-9]{1,10})$/i)?.[1];
  // Only enable this behind an edge that overwrites this header for every request.
  const edgeAsnOrg = trustEdge ? headers.get("x-corridorqa-asn-org")?.trim().slice(0, 200) : undefined;
  const asnOrg = edgeAsnOrg || (asn ? `AS${asn}` : null);

  const city = readCity(edgeHeader("x-vercel-ip-city", "cf-ipcity"));
  const timeZone = readTimeZone(edgeHeader("x-vercel-ip-timezone", "cf-timezone"));
  const device = readCoarseDevice(headers.get("user-agent") ?? "");

  return { countryCode, supportedCountry, asnOrg, city, timeZone, device };
}

function readCity(value: string | null) {
  if (!value || value.length > 600) return undefined;
  try {
    const city = decodeURIComponent(value).trim();
    return city.length > 0 && city.length <= 100 && /\p{L}/u.test(city) &&
      !/[\p{Cc}\p{Cf}]/u.test(city) ? city : undefined;
  } catch {
    return undefined;
  }
}

function readTimeZone(value: string | null) {
  const zone = value?.trim();
  if (!zone || zone.length > 80 || !/^[A-Za-z][A-Za-z_+0-9/-]*$/.test(zone)) return undefined;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

function readCoarseDevice(userAgent: string) {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? "Android phone" : "Android tablet";
  if (/Windows NT/i.test(userAgent)) return "Windows computer";
  if (/Macintosh/i.test(userAgent)) return "Mac";
  if (/CrOS/i.test(userAgent)) return "Chromebook";
  if (/X11.*Linux/i.test(userAgent)) return "Linux computer";
  return undefined;
}
