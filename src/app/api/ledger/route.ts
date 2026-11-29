import { NextResponse } from "next/server";
import { readMainnetLedger } from "@/lib/mainnet-ledger";
import { readChainstackX402Quote } from "@/lib/x402-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const ledger = readMainnetLedger();
  const x402Probe = await readChainstackX402Quote();

  return NextResponse.json({ ledger, x402Probe }, {
    headers: { "Cache-Control": "public, s-maxage=15" },
  });
}
