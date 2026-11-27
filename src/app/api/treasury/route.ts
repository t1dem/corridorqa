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
  const isConfigured = Boolean(process.env.ALTANA_WALLET_ADDRESS);

  try {
    const onchain = isConfigured
      ? await readOnchainTreasuryProof(walletAddress)
      : {
          chainId: 42220,
          walletAddress,
          celoBalance: "0",
          usdtBalance: "0",
          usdtBalanceRaw: "0",
          registeredKeysCount: 0,
          checkedAt: new Date().toISOString(),
        };

    return NextResponse.json({
      configured: isConfigured,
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
