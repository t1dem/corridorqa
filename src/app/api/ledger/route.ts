import { NextResponse } from "next/server";
import { readCommittedMainnetLedger } from "@/lib/mainnet-ledger-static";
import { mergeSettlementProofs, readProductPayoutProofs } from "@/lib/public-proof";
import { readChainstackX402Quote } from "@/lib/x402-client";

export const dynamic = "force-dynamic";

const LEDGER_CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=30";

let ledgerInFlight: ReturnType<typeof readLedgerProofs> | undefined;

function readLedgerProofs() {
  return Promise.all([readProductPayoutProofs(), readChainstackX402Quote()]);
}

export async function GET() {
  const ledger = readCommittedMainnetLedger();
  ledgerInFlight ??= readLedgerProofs().finally(() => { ledgerInFlight = undefined; });
  const [product, x402Probe] = await ledgerInFlight;
  const settlements = mergeSettlementProofs(ledger.settlements, product.payouts);

  return NextResponse.json({
    ledger,
    settlements,
    productPayouts: product.payouts,
    productPayoutsError: product.error,
    x402Probe,
  }, {
    headers: { "Cache-Control": LEDGER_CACHE_CONTROL },
  });
}
