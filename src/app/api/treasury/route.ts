import { NextResponse } from "next/server";
import { readOnchainTreasuryProof } from "@/lib/altana-policy";
import {
  CELO_CONTRACTS,
  REPO_SLUG,
  getActiveAttributionTag,
  getExpectedRepoTag,
} from "@/lib/celo-config";
import { getTreasuryWalletAddress, readStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const store = readStore();
  const walletAddress = getTreasuryWalletAddress();

  try {
    const onchain = await readOnchainTreasuryProof(walletAddress);

    return NextResponse.json({
      configured: true,
      repoSlug: REPO_SLUG,
      expectedRepoTag: getExpectedRepoTag(),
      activeAttributionTag: getActiveAttributionTag(),
      contracts: CELO_CONTRACTS,
      policy: store.policy,
      onchain,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Treasury RPC read failed" },
      { status: 500 },
    );
  }
}
