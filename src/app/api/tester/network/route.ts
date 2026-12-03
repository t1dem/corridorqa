import { ConvexHttpClient } from "convex/browser";
import { signClaimNetwork } from "@/lib/claim-network";
import { api } from "../../../../../convex/_generated/api";
import { isDatacenterOrVpnOrg } from "@/lib/fraud-verifier";
import { countryCodeSchema, readCloudflareCf, readNetworkTelemetry, type NetworkStatus } from "@/lib/network-telemetry";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { countryCode: edgeCountry, supportedCountry, asnOrg } = readNetworkTelemetry(request.headers, readCloudflareCf(request));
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

  const headers = { "Cache-Control": "no-store" };
  const result: NetworkStatus = { status, countryCode, observedCountry };
  if (new URL(request.url).searchParams.has("claim")) {
    const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
    const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
    if (!secret || !convexUrl) {
      return Response.json({ error: "Network attestation is unavailable." }, { status: 503, headers });
    }
    const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return Response.json({ error: "Sign in to check your network." }, { status: 401, headers });
    const client = new ConvexHttpClient(convexUrl, { auth: token, logger: false });
    const user = await client.query(api.users.me).catch(() => null);
    if (!user) return Response.json({ error: "Sign in to check your network." }, { status: 401, headers });
    const networkToken = await signClaimNetwork(secret, user.tokenIdentifier, observedCountry, vpn);
    return Response.json({ ...result, networkToken }, { headers });
  }
  return Response.json(result, { headers });
}
