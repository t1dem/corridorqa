import {
  CELO,
  createClient,
  getKeys,
  startOfSpendPeriod,
  type Call,
  type CallPermission,
  type Client,
  type SessionPermissions,
} from "@altananetwork/sdk";
import {
  BaseError,
  ContractFunctionZeroDataError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  decodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  http,
  isAddress,
  maxUint256,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import {
  ACTIVE_CORRIDORS,
  CELO_CHAIN_ID,
  CELO_CONTRACTS,
  CELO_RPC_OPTIONS,
  CELO_RPC_URL,
  CORRIDOR_TOKENS,
  USDT_DECIMALS,
  getActiveAttributionTag,
  isCorridorSymbol,
  isReservedSettlementAddress,
  maxCorridorPayoutRaw,
  type CorridorSymbol,
} from "./celo-config";
import { verifySettlementReceipt } from "./settlement";
import { decodeTextileSwap, meetsPreviewPayoutMinimum } from "./textile-fx";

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
      // Written into the public ERC-8004 record, so it must be the live site even when a script runs locally.
      endpoint: "https://corridorqa.t1demdev.workers.dev",
    },
  });
}

const TEXTILE_SIGNATURES = ["execute((bytes,bytes))", "executeBatch((bytes,bytes)[])"] as const;
const APPROVE_SIGNATURE = "approve(address,uint256)";
const TRANSFER_SIGNATURE = "transfer(address,uint256)";
// Porto's mandatory session wildcard is a sentinel value, not a function signature.
const ORCHESTRATOR_ANY_SELECTOR = "0x32323232" as Hex;
const ALTANA_POLICY_ABI = parseAbi([
  "function ORCHESTRATOR() view returns (address)",
  "function canExecutePackedInfos(bytes32 keyHash) view returns (bytes32[])",
  "function spendInfos(bytes32 keyHash) view returns ((address token, uint8 period, uint256 limit, uint256 spent, uint256 lastUpdated, uint256 currentSpent, uint256 current)[])",
]);

function packCallPermission(target: Address, selector: Hex) {
  return `${target.toLowerCase()}${"0".repeat(16)}${selector.slice(2).toLowerCase()}`;
}

function packFunctionCallPermission(target: Address, signature: string) {
  return packCallPermission(target, toFunctionSelector(signature));
}

export function validateSettlementCallScope(params: {
  packedCalls: readonly string[];
  orchestrator: Address;
  spend: readonly { token: Address; period: number; limit: bigint }[];
  weeklyCapUsdtRaw: bigint;
}) {
  const permits = new Set(params.packedCalls.map((call) => call.toLowerCase()));
  const orchestratorWildcard = packCallPermission(params.orchestrator, ORCHESTRATOR_ANY_SELECTOR);
  const required = [
    packFunctionCallPermission(CELO_CONTRACTS.USDT, APPROVE_SIGNATURE),
    ...TEXTILE_SIGNATURES.map((signature) => packFunctionCallPermission(CELO_CONTRACTS.TEXTILE_REACTOR, signature)),
  ];
  // The orchestrator wildcard is accepted but not required: the packed view may omit it,
  // and requiring it would reject sessions that execute fine.
  const known = new Set([
    ...required, orchestratorWildcard,
    ...ACTIVE_CORRIDORS.map((corridor) => packFunctionCallPermission(CORRIDOR_TOKENS[corridor].address, TRANSFER_SIGNATURE)),
  ]);
  if (!required.every((call) => permits.has(call)) || [...permits].some((call) => !known.has(call))) {
    throw new Error("The onchain Altana call scope is outdated. Revoke this session and grant a fresh key.");
  }
  return ACTIVE_CORRIDORS.filter((corridor) => {
    const { address } = CORRIDOR_TOKENS[corridor];
    const cap = params.spend.find(({ token, period }) => token.toLowerCase() === address.toLowerCase() && period === 3);
    return permits.has(packFunctionCallPermission(address, TRANSFER_SIGNATURE)) && cap !== undefined &&
      cap.limit > 0n && cap.limit <= maxCorridorPayoutRaw(corridor, params.weeklyCapUsdtRaw);
  });
}

export function currentWeekSpentAmount(spend: { current: bigint; currentSpent: bigint }, nowMs = Date.now()) {
  const weekStart = startOfSpendPeriod(Math.floor(nowMs / 1_000), "week");
  return spend.current === BigInt(weekStart) ? spend.currentSpent : 0n;
}

export async function readSettlementSessionBudget(
  walletAddress: Address,
  keyHash: Hex,
  options?: { verifyCallScope?: boolean },
) {
  const client = createPublicClient({ transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
  const [chainId, keyInfo, spend, packedCalls, orchestrator] = await Promise.all([
    client.getChainId(),
    getKeys(client, walletAddress),
    client.readContract({ address: walletAddress, abi: ALTANA_POLICY_ABI, functionName: "spendInfos", args: [keyHash] }),
    options?.verifyCallScope
      ? client.readContract({ address: walletAddress, abi: ALTANA_POLICY_ABI, functionName: "canExecutePackedInfos", args: [keyHash] })
      : null,
    options?.verifyCallScope
      ? client.readContract({ address: walletAddress, abi: ALTANA_POLICY_ABI, functionName: "ORCHESTRATOR" })
      : null,
  ]);
  const index = keyInfo.keyHashes.findIndex((hash) => hash.toLowerCase() === keyHash.toLowerCase());
  const key = keyInfo.keys[index];
  if (chainId !== CELO_CHAIN_ID || !key || key.isSuperAdmin || Number(key.expiry) * 1_000 <= Date.now()) {
    throw new Error("Altana settlement session is unavailable, expired or not scoped.");
  }
  const weekly = spend.find(({ token, period }) => token.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase() && period === 3);
  if (!weekly || weekly.limit <= 0n) throw new Error("Altana session has no onchain weekly USD₮ cap.");
  let allowedCorridors = ACTIVE_CORRIDORS;
  if (packedCalls && orchestrator) {
    allowedCorridors = validateSettlementCallScope({
      packedCalls,
      orchestrator,
      spend,
      weeklyCapUsdtRaw: weekly.limit,
    });
  }
  return { weeklyCapUsdtRaw: weekly.limit, spentThisWeekUsdtRaw: currentWeekSpentAmount(weekly), allowedCorridors };
}

export const DEFAULT_SESSION_EXPIRY_DAYS = 14;
export const DEFAULT_WEEKLY_CAP_USDT = 10;

export function buildCorridorSessionPermissions(params: {
  weeklyCapUsdtRaw: bigint;
  corridors?: CorridorSymbol[];
}): SessionPermissions {
  const corridors = [...new Set(params.corridors ?? ACTIVE_CORRIDORS)];
  if (params.weeklyCapUsdtRaw <= 0n || params.weeklyCapUsdtRaw > maxUint256) {
    throw new Error("Weekly USD₮ cap must be a positive uint256 amount.");
  }
  if (!corridors.length || !corridors.every(isCorridorSymbol)) {
    throw new Error("A valid corridor allowlist is required.");
  }
  const localCaps = corridors.map((corridor) => ({
    token: CORRIDOR_TOKENS[corridor].address,
    limit: maxCorridorPayoutRaw(corridor, params.weeklyCapUsdtRaw),
    period: "week" as const,
  }));
  if (localCaps.some(({ limit }) => limit <= 0n || limit > maxUint256)) {
    throw new Error("Weekly cap is outside the supported range for the selected corridors.");
  }
  const calls: CallPermission[] = [
    {
      to: CELO_CONTRACTS.USDT,
      signature: APPROVE_SIGNATURE,
    },
    ...TEXTILE_SIGNATURES.map((signature) => ({ to: CELO_CONTRACTS.TEXTILE_REACTOR, signature })),
    ...corridors.map((symbol) => ({
      to: CORRIDOR_TOKENS[symbol].address,
      signature: TRANSFER_SIGNATURE,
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
      ...localCaps,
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

  if (isReservedSettlementAddress(recipient)) {
    return { allowed: false, code: "INVALID_RECIPIENT", reason: "Recipient cannot be a settlement protocol or token contract." };
  }

  if (!isCorridorSymbol(corridor) || !policy.allowedCorridors.includes(corridor)) {
    return {
      allowed: false,
      code: "CORRIDOR_NOT_ALLOWED",
      reason: `Corridor ${corridor} is not in the session allowlist.`,
    };
  }

  if (amountUsdtRaw <= 0n || amountUsdtRaw > maxUint256 ||
      policy.maxPerMissionUsdtRaw > maxUint256 || amountUsdtRaw > policy.maxPerMissionUsdtRaw) {
    return {
      allowed: false,
      code: "EXCEEDS_MISSION_CAP",
      reason: `Requested ${formatUnits(amountUsdtRaw, USDT_DECIMALS)} USD₮ exceeds per-mission cap of ${formatUnits(policy.maxPerMissionUsdtRaw, USDT_DECIMALS)} USD₮.`,
    };
  }

  if (policy.spentThisWeekUsdtRaw < 0n || policy.weeklyCapUsdtRaw > maxUint256 ||
      policy.spentThisWeekUsdtRaw + amountUsdtRaw > policy.weeklyCapUsdtRaw) {
    return {
      allowed: false,
      code: "EXCEEDS_WEEKLY_CAP",
      reason: amountUsdtRaw > policy.weeklyCapUsdtRaw
        ? "The shared weekly payout cap is below this payout amount."
        : "The shared weekly payout budget is used up; it resets Monday 00:00 UTC. You can retry this payout after the reset.",
    };
  }

  return {
    allowed: true,
    code: "OK",
    reason: "Passed pre-flight Altana spend cap & allowlist policy.",
  };
}

export function previewPayoutMinimumFailure(params: {
  corridor: CorridorSymbol;
  previewLocalAmount?: number;
  buyAmountRaw: string | bigint;
  attempt?: number;
}): string | undefined {
  if ((params.attempt ?? 0) > 1 || params.previewLocalAmount === undefined) return undefined;
  return meetsPreviewPayoutMinimum(params.corridor, params.previewLocalAmount, params.buyAmountRaw)
    ? undefined
    : "The rate dropped below the amount shown to the tester. Retry to pay at the current rate.";
}

const SIGNED_ORDER_ABI = parseAbiParameters(
  "((address reactor, address swapper, uint256 nonce, uint256 deadline, address validationContract, bytes validationData) info, (address token, uint256 amount, uint256 maxAmount) input, (address token, uint256 amount, address recipient)[] outputs) order",
);

export function signedSettlementDeadlineMs(swapData: Hex): number {
  // The entire batch must succeed. The earliest signed deadline bounds it on-chain even if the RFQ expires sooner.
  const orders = decodeTextileSwap(swapData);
  const deadlines = orders.map(({ order }) => {
    const [{ info }] = decodeAbiParameters(SIGNED_ORDER_ABI, order);
    return Number(info.deadline * 1_000n);
  });
  const deadline = Math.min(...deadlines);
  if (!Number.isSafeInteger(deadline)) throw new Error("The signed Textile deadline is invalid.");
  return deadline;
}

const TRANSFER_EVENT = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const ORDER_DEADLINE_SAFETY_MS = 120_000;
const SETTLEMENT_LOG_WINDOW_BLOCKS = 7_200n;

type SettlementBlock = { number: bigint | null; timestamp: bigint };
type SettlementChainReader = {
  getBlock(params: { blockTag: "finalized" } | { blockNumber: bigint }): Promise<SettlementBlock>;
  getLogs(params: {
    address: Address;
    event: typeof TRANSFER_EVENT;
    args: { from: Address; to: Address };
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<{ args?: { value?: bigint } }[]>;
  getTransactionReceipt(params: { hash: Hex }): Promise<TransactionReceipt>;
};

export type PayoutChainCheck =
  | { kind: "paid"; txHash: Hex; verification: ReturnType<typeof verifySettlementReceipt> }
  | { kind: "unsent" }
  | { kind: "pending" };

export async function checkPayoutOnChain(params: {
  chain: SettlementChainReader;
  corridor: CorridorSymbol;
  recipient: Address;
  treasury: Address;
  fromBlock: bigint;
  buyAmountRaw: string;
  takerPaysRaw: string;
  orderDeadlineMs: number;
  knownTxHash?: Hex;
  now?: number;
}): Promise<PayoutChainCheck> {
  const { chain, corridor, recipient, treasury, fromBlock, buyAmountRaw, takerPaysRaw, orderDeadlineMs, knownTxHash } = params;
  try {
    if (knownTxHash) {
      const receipt = await chain.getTransactionReceipt({ hash: knownTxHash }).catch((error: unknown) => {
        // The relay can report a hash for a dropped transaction. The finalized scan still has to rule out a fill.
        if (error instanceof TransactionReceiptNotFoundError) return undefined;
        throw error;
      });
      if (receipt) {
        if (receipt.transactionHash.toLowerCase() !== knownTxHash.toLowerCase() || receipt.blockNumber <= fromBlock) {
          return { kind: "pending" };
        }
        if (receipt.status === "success") {
          const quote = { taker: treasury, buyAmountRaw, takerPaysRaw };
          const verification = verifySettlementReceipt({ receipt, quote, corridor, recipient });
          return { kind: "paid", txHash: knownTxHash, verification };
        }
        if (receipt.status !== "reverted") return { kind: "pending" };
      }
    }

    if (orderDeadlineMs + ORDER_DEADLINE_SAFETY_MS > (params.now ?? Date.now())) return { kind: "pending" };
    const finalized = await chain.getBlock({ blockTag: "finalized" });
    if (finalized.number === null || finalized.number < fromBlock) return { kind: "pending" };
    const windowEnd = fromBlock + SETTLEMENT_LOG_WINDOW_BLOCKS;
    const toBlock = finalized.number <= windowEnd ? finalized.number : windowEnd;
    const lastScanned = toBlock === finalized.number ? finalized : await chain.getBlock({ blockNumber: toBlock });
    // Wall time and block counts cannot establish that the entire fill window has finalized.
    if (lastScanned.number !== toBlock || lastScanned.timestamp * 1_000n <= BigInt(orderDeadlineMs)) {
      return { kind: "pending" };
    }
    const logs = await chain.getLogs({
      address: CORRIDOR_TOKENS[corridor].address,
      event: TRANSFER_EVENT,
      args: { from: treasury, to: recipient },
      fromBlock,
      toBlock,
    });
    const buy = BigInt(buyAmountRaw);
    // Only the relay links a hash to this attempt. A matching transfer by itself only blocks a resend.
    return logs.some((log) => log.args?.value === undefined || log.args.value === buy)
      ? { kind: "pending" }
      : { kind: "unsent" };
  } catch {
    return { kind: "pending" };
  }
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
  if (!isCorridorSymbol(params.corridor) || !isAddress(params.recipient) || isReservedSettlementAddress(params.recipient) ||
      params.reactor.toLowerCase() !== CELO_CONTRACTS.TEXTILE_REACTOR.toLowerCase() ||
      params.swapCall.to.toLowerCase() !== CELO_CONTRACTS.TEXTILE_REACTOR.toLowerCase() ||
      (params.swapCall.value !== undefined && params.swapCall.value !== "0") ||
      params.currentUsdtAllowance < 0n || params.currentUsdtAllowance > maxUint256 ||
      params.takerPaysRaw <= 0n || params.takerPaysRaw > maxUint256 ||
      params.buyAmountRaw <= 0n || params.buyAmountRaw > maxUint256 ||
      params.buyAmountRaw > maxCorridorPayoutRaw(params.corridor, params.takerPaysRaw)) {
    throw new Error("Invalid atomic settlement target, allowance or amount.");
  }
  if (!decodeTextileSwap(params.swapCall.data).length) throw new Error("Textile swap contains no orders.");

  const localToken = CORRIDOR_TOKENS[params.corridor];
  const calls: Call[] = [];
  const approve = (amount: bigint): Call => ({
    to: CELO_CONTRACTS.USDT,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [params.reactor, amount] }),
  });

  // Include a fresh exact approval so Altana tracks the USDT outflow in this batch.
  if (params.currentUsdtAllowance > 0n) calls.push(approve(0n));
  calls.push(approve(params.takerPaysRaw));
  calls.push({ to: params.swapCall.to, data: params.swapCall.data, value: 0n });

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
    transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS),
  });

  const [celoBalanceWei, usdtBalanceRaw, keyInfo] = await Promise.all([
    publicClient.getBalance({ address: walletAddress }),
    publicClient.readContract({
      address: CELO_CONTRACTS.USDT,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [walletAddress],
    }),
    getKeys(publicClient, walletAddress).catch((error: unknown) => {
      if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionZeroDataError)) {
        return { keys: [], keyHashes: [] };
      }
      throw error;
    }),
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
