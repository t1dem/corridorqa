import { createPublicClient, formatUnits, http, isAddress, zeroAddress, type Address } from "viem";
import { celo } from "viem/chains";
import { CELO_CONTRACTS, CELO_RPC_URL } from "./celo-config";

export interface RecipientHygieneReport {
  valid: boolean;
  independent: boolean;
  walletAddress: string;
  celoTxCount: number | null;
  celoBalance: string | null;
  warnings: string[];
  blockedReason?: string;
}

const RESERVED_ADDRESSES = new Set(
  [
    zeroAddress,
    CELO_CONTRACTS.USDT,
    CELO_CONTRACTS.TEXTILE_REACTOR,
    CELO_CONTRACTS.ALTANA_KEYSTORE,
    CELO_CONTRACTS.ALTANA_KEYSTORE_CONTROLLER,
    CELO_CONTRACTS.ERC8004_REGISTRY,
  ].map((a) => a.toLowerCase()),
);

/**
 * Verifies recipient wallet hygiene against Loops House independent-user rules:
 * - Rejects zero address, treasury self-transfers, and protocol contract addresses
 * - Optionally queries Celo Mainnet RPC to inspect wallet history (nonce & balance)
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

  if (RESERVED_ADDRESSES.has(lower)) {
    return {
      valid: false,
      independent: false,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
      blockedReason: "Recipient cannot be a protocol contract or zero address.",
    };
  }

  if (skipRpc) {
    return {
      valid: true,
      independent: true,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings: [],
    };
  }

  const warnings: string[] = [];
  try {
    const publicClient = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL) });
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
      independent: true,
      walletAddress: recipient,
      celoTxCount: txCount,
      celoBalance: formatUnits(balanceWei, 18),
      warnings,
    };
  } catch {
    warnings.push("Could not fetch Celo RPC wallet history (network timeout); basic address checks passed.");
    return {
      valid: true,
      independent: true,
      walletAddress: recipient,
      celoTxCount: null,
      celoBalance: null,
      warnings,
    };
  }
}
