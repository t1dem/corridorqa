import { createPublicClient, formatUnits, http, isAddress, type Address } from "viem";
import { celo } from "viem/chains";
import { CELO_RPC_OPTIONS, CELO_RPC_URL, isReservedSettlementAddress } from "./celo-config";

export interface RecipientHygieneReport {
  valid: boolean;
  /** True only when independent ownership is established. Address checks alone cannot establish it. */
  independent: boolean;
  walletAddress: string;
  celoTxCount: number | null;
  celoBalance: string | null;
  warnings: string[];
  blockedReason?: string;
}

/**
 * Validates recipient wallet addresses before payout:
 * - Rejects malformed addresses, treasury self-transfers, and reserved/protocol addresses
 * - Optionally queries Celo Mainnet RPC for wallet history as a review signal; this does not establish independent ownership
 */
export async function checkRecipientHygiene(params: {
  recipient: string;
  treasuryAddress: Address;
  skipRpc?: boolean;
}): Promise<RecipientHygieneReport> {
  const { recipient, treasuryAddress, skipRpc = false } = params;

  if (!isAddress(recipient)) {
    return {
      valid: false,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
      blockedReason: "Recipient is not a valid EVM address.",
    };
  }

  const lower = recipient.toLowerCase();
  if (lower === treasuryAddress.toLowerCase()) {
    return {
      valid: false,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
      blockedReason: "Circular self-transfer back to agent treasury is prohibited.",
    };
  }

  if (isReservedSettlementAddress(lower)) {
    return {
      valid: false,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
      blockedReason: "Recipient cannot be a settlement protocol, token contract or zero address.",
    };
  }

  if (skipRpc) {
    return {
      valid: true,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
    };
  }

  const warnings: string[] = [];
  try {
    const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
    const [txCount, balanceWei] = await Promise.all([
      publicClient.getTransactionCount({ address: recipient }),
      publicClient.getBalance({ address: recipient }),
    ]);

    if (txCount === 0 && balanceWei === 0n) {
      warnings.push(
        "Fresh wallet (0 prior Celo txs) — ensure this belongs to an independent human tester and was NOT gas-funded by the treasury.",
      );
    }

    return {
      valid: true,
      independent: false,
      walletAddress: recipient,
      celoTxCount: txCount,
      celoBalance: formatUnits(balanceWei, 18),
      warnings,
    };
  } catch {
    warnings.push("Could not fetch Celo RPC wallet history; basic address checks passed.");
    return {
      valid: true,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings,
    };
  }
}
