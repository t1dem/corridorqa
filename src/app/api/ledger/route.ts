import { NextResponse } from "next/server";
import { readCommittedMainnetLedger } from "@/lib/mainnet-ledger-static";
import { mergeSettlementProofs, readProductPayoutProofs } from "@/lib/public-proof";
import { readChainstackX402Quote } from "@/lib/x402-client";

export const dynamic = "force-dynamic";

export async function GET() {
  const ledger = readCommittedMainnetLedger();
  const [product, x402Probe] = await Promise.all([readProductPayoutProofs(), readChainstackX402Quote()]);
  const settlements = mergeSettlementProofs(ledger.settlements, product.payouts);

  return NextResponse.json({
    ledger,
    settlements,
    productPayouts: product.payouts,
    productPayoutsError: product.error,
    x402Probe,
  }, {
    headers: { "Cache-Control": "public, s-maxage=15" },
  });
}
