import { isDatacenterOrVpnOrg } from "@/lib/fraud-verifier";
import { countryCodeSchema, readNetworkTelemetry, type NetworkStatus } from "@/lib/network-telemetry";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const { countryCode: edgeCountry, supportedCountry, asnOrg } = readNetworkTelemetry(request.headers);
  const vpn = isDatacenterOrVpnOrg(asnOrg);
  const devCountry = !edgeCountry && !vpn && process.env.NODE_ENV !== "production"
    ? countryCodeSchema.safeParse(process.env.TESTER_DEV_COUNTRY?.trim().toUpperCase()).data ?? null
    : null;
  const observedCountry = edgeCountry ?? devCountry;
  const countryCode = supportedCountry ?? devCountry;

  let status: NetworkStatus["status"] = "unknown";
  if (vpn) status = "vpn";
  else if (countryCode) status = "ok";
  else if (observedCountry) status = "unsupported";

  return Response.json({ status, countryCode, observedCountry } satisfies NetworkStatus, {
    headers: { "Cache-Control": "no-store" },
  });
}
