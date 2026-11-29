import { ConvexHttpClient } from "convex/browser";
import type { Address, Hex } from "viem";
import { api } from "../../convex/_generated/api";
import { isTransactionHash, type CorridorSymbol } from "./celo-config";
import type { MainnetSettlementProof } from "./mainnet-ledger-core";

export interface ProductPayoutProof {
  txHash: string;
  corridor: CorridorSymbol;
  rewardUsdt: number;
  spentUsdt?: number;
  localAmount?: number;
  attributionTagVerified?: boolean;
  settledAt: number;
}

export interface PublicSettlementProof {
  id: string;
  source: "script" | "product";
  missionId?: string;
  missionTitle?: string;
  testerHandle?: string;
  recipientAddress?: Address;
  corridor: CorridorSymbol;
  usdtSpent: string;
  localAmountPaid?: string;
  txHash: Hex;
  rfqId?: string;
  attributionTagVerified: boolean;
  attributionCodes?: string[];
  ripioUrl?: string | null;
  x402Receipt?: string;
  settledAt: string;
}

export interface ProductPayoutsResult {
  payouts: ProductPayoutProof[];
  error: string | null;
}

function proofAmount(value: number): string {
  return value.toFixed(6).replace(/\.?0+$/, "");
}

export async function readProductPayoutProofs(): Promise<ProductPayoutsResult> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  if (!convexUrl) return { payouts: [], error: "Convex is not configured." };
  try {
    const client = new ConvexHttpClient(convexUrl, {
      logger: false,
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }),
    });
    const payouts = await client.query(api.payouts.listPaidProofs, {});
    return { payouts, error: null };
  } catch {
    return { payouts: [], error: "Product payouts could not be loaded." };
  }
}

function productSettlement(payout: ProductPayoutProof): PublicSettlementProof | null {
  if (!isTransactionHash(payout.txHash)) return null;
  return {
    id: `product-${payout.txHash.toLowerCase()}`,
    source: "product",
    corridor: payout.corridor,
    usdtSpent: proofAmount(payout.spentUsdt ?? payout.rewardUsdt),
    localAmountPaid: payout.localAmount === undefined ? undefined : `${proofAmount(payout.localAmount)} ${payout.corridor}`,
    txHash: payout.txHash,
    attributionTagVerified: payout.attributionTagVerified === true,
    settledAt: new Date(payout.settledAt).toISOString(),
  };
}

export function mergeSettlementProofs(
  scriptSettlements: MainnetSettlementProof[],
  productPayouts: ProductPayoutProof[],
): PublicSettlementProof[] {
  const byHash = new Map<string, PublicSettlementProof>();
  for (const settlement of scriptSettlements) {
    const key = settlement.txHash.toLowerCase();
    if (!byHash.has(key)) byHash.set(key, { ...settlement, source: "script" });
  }
  for (const payout of productPayouts) {
    const settlement = productSettlement(payout);
    if (!settlement) continue;
    const key = settlement.txHash.toLowerCase();
    if (!byHash.has(key)) byHash.set(key, settlement);
  }
  return [...byHash.values()].sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt));
}
