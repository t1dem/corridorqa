import { z } from "zod";

export const countryCodeSchema = z.enum(["BR", "NG", "ID", "CO", "AR"]);

export type NetworkStatus = {
  status: "ok" | "vpn" | "unsupported" | "unknown";
  countryCode: z.infer<typeof countryCodeSchema> | null;
  observedCountry: string | null;
};

export type CloudflareRequestCf = {
  country?: unknown;
  asn?: unknown;
  asOrganization?: unknown;
  city?: unknown;
  timezone?: unknown;
};

export function readCloudflareCf(request: Request): CloudflareRequestCf | undefined {
  const cf = (request as Request & { cf?: unknown }).cf;
  return cf && typeof cf === "object" ? cf as CloudflareRequestCf : undefined;
}

export function readNetworkTelemetry(headers: Headers, cloudflareCf?: CloudflareRequestCf) {
  const source = cloudflareCf ? "cloudflare" : process.env.VERCEL === "1" ? "vercel" : "none";
  const countryValue = source === "cloudflare"
    ? cloudflareCf?.country
    : source === "vercel" ? headers.get("x-vercel-ip-country") : undefined;
  const countryCode = readCountry(countryValue) ?? null;
  const supportedCountry = countryCodeSchema.safeParse(countryCode).data ?? null;

  const asnValue = source === "cloudflare"
    ? cloudflareCf?.asn
    : source === "vercel" ? headers.get("x-vercel-ip-as-number") : undefined;
  const asn = readAsn(asnValue);
  const asnOrganization = source === "cloudflare" ? readAsnOrganization(cloudflareCf?.asOrganization) : undefined;
  const asnOrg = asnOrganization ?? (asn ? `AS${asn}` : null);

  const cityValue = source === "cloudflare"
    ? stringValue(cloudflareCf?.city)
    : source === "vercel" ? headers.get("x-vercel-ip-city") : undefined;
  const timeZoneValue = source === "cloudflare"
    ? stringValue(cloudflareCf?.timezone)
    : source === "vercel" ? headers.get("x-vercel-ip-timezone") : undefined;
  const city = readCity(cityValue, source === "vercel");
  const timeZone = readTimeZone(timeZoneValue);
  const device = readCoarseDevice(headers.get("user-agent") ?? "");

  return { countryCode, supportedCountry, asnOrg, city, timeZone, device };
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : undefined;
}

function readCountry(value: unknown) {
  const country = stringValue(value)?.toUpperCase();
  return country && /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : undefined;
}

function readAsn(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return stringValue(value)?.match(/^(?:AS)?([0-9]{1,10})$/i)?.[1];
}

function readAsnOrganization(value: unknown) {
  const organization = stringValue(value);
  return organization && organization.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(organization) ? organization : undefined;
}

function readCity(value: string | null | undefined, decode: boolean) {
  if (!value || value.length > 600) return undefined;
  try {
    const city = (decode ? decodeURIComponent(value) : value).trim();
    return city.length > 0 && city.length <= 100 && /\p{L}/u.test(city) &&
      !/[\p{Cc}\p{Cf}]/u.test(city) ? city : undefined;
  } catch {
    return undefined;
  }
}

function readTimeZone(value: string | null | undefined) {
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
