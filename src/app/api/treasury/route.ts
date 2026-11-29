import { NextResponse } from "next/server";
import { readOnchainTreasuryProof } from "@/lib/altana-policy";
import {
  CELO_CONTRACTS,
  REPO_SLUG,
  getActiveAttributionTag,
  getExpectedRepoTag,
} from "@/lib/celo-config";
import { getConfiguredTreasuryWalletAddress } from "@/lib/mainnet-ledger-core";
import { readCommittedMainnetLedger } from "@/lib/mainnet-ledger-static";

export const dynamic = "force-dynamic";

let proofInFlight: ReturnType<typeof readOnchainTreasuryProof> | undefined;

export async function GET() {
  const walletAddress = getConfiguredTreasuryWalletAddress(readCommittedMainnetLedger());

  try {
    proofInFlight ??= readOnchainTreasuryProof(walletAddress).finally(() => { proofInFlight = undefined; });
    const onchain = await proofInFlight;

    return NextResponse.json({
      configured: true,
      repoSlug: REPO_SLUG,
      expectedRepoTag: getExpectedRepoTag(),
      activeAttributionTag: getActiveAttributionTag(),
      contracts: CELO_CONTRACTS,
      onchain,
    }, { headers: { "Cache-Control": "public, s-maxage=15" } });
  } catch {
    return NextResponse.json(
      { error: "Treasury RPC read failed" },
      { status: 502 },
    );
  }
}
