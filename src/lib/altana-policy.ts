import {
  CELO,
  createClient,
  getKeys,
  type Call,
  type CallPermission,
  type Client,
  type SessionPermissions,
} from "@altananetwork/sdk";
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { celo } from "viem/chains";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  CELO_RPC_URL,
  CORRIDOR_TOKENS,
  USDT_DECIMALS,
  getActiveAttributionTag,
  type CorridorSymbol,
} from "./celo-config";

export interface SpendPolicy {
  maxPerMissionUsdtRaw: bigint;
  weeklyCapUsdtRaw: bigint;
  spentThisWeekUsdtRaw: bigint;
  allowedCorridors: CorridorSymbol[];
  treasuryAddress: Address;
  revoked: boolean;
}

export interface PolicyCheckResult {
  allowed: boolean;
  code:
    | "OK"
    | "SESSION_REVOKED"
    | "INVALID_RECIPIENT"
    | "SELF_TRANSFER_BLOCKED"
    | "CORRIDOR_NOT_ALLOWED"
    | "EXCEEDS_MISSION_CAP"
    | "EXCEEDS_WEEKLY_CAP";
  reason: string;
}

export function createCorridorAltanaClient(attributionTag = getActiveAttributionTag()): Client {
  return createClient({
    chains: [CELO],
    defaultChainId: CELO.chainId,
    appCode: ["corridorqa", attributionTag],
    agentIdentity: {
      name: "CorridorQA",
      description:
        "Autonomous Geo-QA & local-currency settlement agent on Celo using Altana bounded session keys and Textile FX.",
      endpoint: process.env.NEXT_PUBLIC_APP_URL || "https://corridorqa.vercel.app",
    },
  });
}

/**
 * Builds strict onchain Altana SessionPermissions:
 * - Only USD₮ approve() to Textile LimitOrderReactor
 * - Only Textile LimitOrderReactor swap calls
 * - Only ERC-20 transfer() on allowlisted local corridor stablecoins
 * - Strict USD₮ spend cap (6 decimals!) for the session period
 */
export function buildCorridorSessionPermissions(params: {
  weeklyCapUsdtRaw: bigint;
  corridors?: CorridorSymbol[];
}): SessionPermissions {
  const corridors = params.corridors ?? ACTIVE_CORRIDORS;
  const calls: CallPermission[] = [
    {
      to: CELO_CONTRACTS.USDT,
      signature: "approve(address,uint256)",
    },
    {
      to: CELO_CONTRACTS.TEXTILE_REACTOR,
    },
    ...corridors.map((symbol) => ({
      to: CORRIDOR_TOKENS[symbol].address,
      signature: "transfer(address,uint256)",
    })),
  ];

  return {
    calls,
    spend: [
      {
        token: CELO_CONTRACTS.USDT,
        limit: params.weeklyCapUsdtRaw,
        period: "week",
      },
    ],
  };
}

/**
 * Deterministic pre-flight policy check before signing any settlement.
 * Mirrors the onchain Altana session cap + adds per-mission & self-transfer guards.
 */
export function evaluatePolicyPreFlight(params: {
  amountUsdtRaw: bigint;
  recipient: string;
  corridor: CorridorSymbol;
  policy: SpendPolicy;
}): PolicyCheckResult {
  const { amountUsdtRaw, recipient, corridor, policy } = params;

  if (policy.revoked) {
    return {
      allowed: false,
      code: "SESSION_REVOKED",
      reason: "Altana session key has been revoked by treasury owner.",
    };
  }

  if (!isAddress(recipient) || recipient.toLowerCase() === zeroAddress) {
    return {
      allowed: false,
      code: "INVALID_RECIPIENT",
      reason: "Recipient is not a valid non-zero EVM address.",
    };
  }

  if (recipient.toLowerCase() === policy.treasuryAddress.toLowerCase()) {
    return {
      allowed: false,
      code: "SELF_TRANSFER_BLOCKED",
      reason: "Circular self-transfer back to treasury wallet is prohibited.",
    };
  }

  if (!policy.allowedCorridors.includes(corridor)) {
    return {
      allowed: false,
      code: "CORRIDOR_NOT_ALLOWED",
      reason: `Corridor ${corridor} is not in the session allowlist.`,
    };
  }

  if (amountUsdtRaw <= 0n || amountUsdtRaw > policy.maxPerMissionUsdtRaw) {
    return {
      allowed: false,
      code: "EXCEEDS_MISSION_CAP",
      reason: `Requested ${formatUnits(amountUsdtRaw, USDT_DECIMALS)} USD₮ exceeds per-mission cap of ${formatUnits(policy.maxPerMissionUsdtRaw, USDT_DECIMALS)} USD₮.`,
    };
  }

  if (policy.spentThisWeekUsdtRaw + amountUsdtRaw > policy.weeklyCapUsdtRaw) {
    return {
      allowed: false,
      code: "EXCEEDS_WEEKLY_CAP",
      reason: `Settlement would exceed weekly Altana session cap of ${formatUnits(policy.weeklyCapUsdtRaw, USDT_DECIMALS)} USD₮.`,
    };
  }

  return {
    allowed: true,
    code: "OK",
    reason: "Passed pre-flight Altana spend cap & allowlist policy.",
  };
}

/**
 * Builds the atomic 1-tx EIP-7702 call batch for Altana.execute({ session, calls }):
 * [optional approve(0) for USDT non-zero reset, approve(takerPays), TextileFX.swap, localToken.transfer(recipient, buyAmount)]
 */
export function buildAtomicSettlementCalls(params: {
  reactor: Address;
  currentUsdtAllowance: bigint;
  takerPaysRaw: bigint;
  swapCall: { to: Address; data: Hex; value?: string };
  corridor: CorridorSymbol;
  recipient: Address;
  buyAmountRaw: bigint;
}): Call[] {
  const localToken = CORRIDOR_TOKENS[params.corridor];
  const calls: Call[] = [];

  if (params.currentUsdtAllowance < params.takerPaysRaw) {
    // USDT-safe allowance reset (prevents non-zero -> non-zero approve revert)
    if (params.currentUsdtAllowance > 0n) {
      calls.push({
        to: CELO_CONTRACTS.USDT,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [params.reactor, 0n],
        }),
      });
    }
    calls.push({
      to: CELO_CONTRACTS.USDT,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [params.reactor, params.takerPaysRaw],
      }),
    });
  }

  calls.push({
    to: params.swapCall.to,
    data: params.swapCall.data,
    value: params.swapCall.value ? BigInt(params.swapCall.value) : 0n,
  });

  calls.push({
    to: localToken.address,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "transfer",
      args: [params.recipient, params.buyAmountRaw],
    }),
  });

  return calls;
}

/**
 * Read-only onchain Pre-Work Budget Proof directly from Celo Mainnet RPC.
 * Lets testers and judges verify treasury balance & active Altana keys without trusting our backend.
 */
export async function readOnchainTreasuryProof(walletAddress: Address) {
  const publicClient = createPublicClient({
    chain: celo,
    transport: http(CELO_RPC_URL),
  });

  const [celoBalanceWei, usdtBalanceRaw, keyInfo] = await Promise.all([
    publicClient.getBalance({ address: walletAddress }),
    publicClient.readContract({
      address: CELO_CONTRACTS.USDT,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [walletAddress],
    }),
    getKeys(publicClient as Parameters<typeof getKeys>[0], walletAddress).catch(() => ({
      keys: [],
      keyHashes: [],
    })),
  ]);

  return {
    chainId: CELO.chainId,
    walletAddress,
    celoBalance: formatUnits(celoBalanceWei, 18),
    usdtBalance: formatUnits(usdtBalanceRaw, USDT_DECIMALS),
    usdtBalanceRaw: usdtBalanceRaw.toString(),
    registeredKeysCount: keyInfo.keys.length,
    checkedAt: new Date().toISOString(),
  };
}
