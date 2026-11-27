import { NextResponse } from "next/server";
import { readMainnetLedger } from "@/lib/mainnet-ledger";
import { USEBUY_ENDPOINTS, probeUsebuyX402Quote } from "@/lib/x402-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const ledger = readMainnetLedger();
  const x402Probe = await probeUsebuyX402Quote({
    endpoint: USEBUY_ENDPOINTS.CHAINSTACK_CELO,
  }).catch(() => null);

  return NextResponse.json({
    ledger,
    x402Probe,
  });
}
