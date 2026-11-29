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
  const observedCountry = (
    (onVercel ? headers.get("x-vercel-ip-country") : null) ??
    (trustEdge ? headers.get("cf-ipcountry") : null)
  )?.trim().toUpperCase();
  const countryCode = observedCountry && /^[A-Z]{2}$/.test(observedCountry) && observedCountry !== "XX"
    ? observedCountry : null;
  const supportedCountry = countryCodeSchema.safeParse(countryCode).data ?? null;
  const rawAsn = (onVercel ? headers.get("x-vercel-ip-as-number") : null) ??
    (trustEdge ? headers.get("cf-asn") : null);
  const asn = rawAsn?.trim().match(/^(?:AS)?([0-9]{1,10})$/i)?.[1];
  // Only enable this behind an edge that overwrites this header for every request.
  const edgeAsnOrg = trustEdge ? headers.get("x-corridorqa-asn-org")?.trim().slice(0, 200) : undefined;
  const asnOrg = edgeAsnOrg || (asn ? `AS${asn}` : null);

  return { countryCode, supportedCountry, asnOrg };
}
