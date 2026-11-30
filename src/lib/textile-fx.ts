import {
  decodeAbiParameters, decodeFunctionData, encodeFunctionData, erc20Abi, formatUnits,
  isAddress, maxUint256, parseAbi, parseAbiParameters, parseUnits, zeroAddress,
  type Address, type Hex,
} from "viem";
import { z } from "zod";
import {
  ACTIVE_CORRIDORS,
  CELO_CHAIN_ID,
  CELO_CONTRACTS,
  CORRIDOR_TOKENS,
  USDT_DECIMALS,
  isCorridorSymbol,
  isTransactionHash,
  maxCorridorPayoutRaw,
  minCorridorPayoutRaw,
  type CorridorSymbol,
} from "./celo-config";

export const TEXTILE_API_BASE = "https://api.textilecredit.com";
export const TEXTILE_QUOTE_TOO_LOW = "Textile quoted a rate below the amount shown to the tester.";
export const TEXTILE_REQUEST_TIMEOUT_MS = 75_000;
// Twenty seconds is about twenty Celo blocks for relay inclusion while leaving part of a normal 30-second quote for pre-send checks.
export const TEXTILE_MIN_EXECUTION_BUFFER_MS = 20_000;
export const TEXTILE_REACTOR_ABI = parseAbi([
  "function execute((bytes order, bytes sig) order) payable",
  "function executeBatch((bytes order, bytes sig)[] orders) payable",
]);
const PREFERRED_FILLER_ABI = parseAbiParameters("address[] preferredFillers, uint256 exclusiveUntil");
const LIMIT_ORDER_ABI = parseAbiParameters(
  "((address reactor, address swapper, uint256 nonce, uint256 deadline, address validationContract, bytes validationData) info, (address token, uint256 amount, uint256 maxAmount) input, (address token, uint256 amount, address recipient)[] outputs) order",
);

const uint256 = z.string().refine((value) => /^\d{1,78}$/.test(value) && BigInt(value) <= maxUint256);
const positiveUint256 = uint256.pipe(z.string().refine((value) => BigInt(value) > 0n));
const addressSchema = z.custom<Address>((value) => typeof value === "string" && isAddress(value, { strict: false }));
const unsignedTxSchema = z.object({
  to: addressSchema,
  data: z.custom<Hex>((value) =>
    typeof value === "string" && value.length >= 10 && value.length <= 131_072 && /^0x(?:[0-9a-fA-F]{2})+$/.test(value),
  ),
  value: z.literal("0"),
  chainId: z.literal(CELO_CHAIN_ID),
});

const firmQuoteFields = z.object({
  chainId: z.literal(CELO_CHAIN_ID).optional(),
  sellToken: addressSchema.optional(),
  buyToken: addressSchema.optional(),
  taker: addressSchema,
  reactor: addressSchema,
  spender: addressSchema.optional(),
  sellAmount: positiveUint256,
  buyAmount: positiveUint256,
  takerPays: positiveUint256,
  feeAmount: uint256,
  expiresAt: z.string().datetime({ offset: true }),
  orderDeadline: z.string().datetime({ offset: true }),
});

const firmResponse = z.object({
  data: z.object({
    status: z.literal("quoted"),
    rfqId: z.string().regex(/^[\w-]{1,128}$/),
    claimToken: z.string().regex(/^[\w-]{1,512}$/).optional(),
    route: z.undefined(),
    chainId: z.literal(CELO_CHAIN_ID).optional(),
    sellToken: addressSchema.optional(),
    buyToken: addressSchema.optional(),
    taker: addressSchema.optional(),
    quote: firmQuoteFields,
    transactions: z.object({
      approval: unsignedTxSchema.optional(),
      swap: unsignedTxSchema,
    }),
  }),
});

export function decodeTextileSwap(data: Hex) {
  if (data.length > 131_072) throw new Error("Textile swap calldata exceeds the size limit.");
  try {
    const call = decodeFunctionData({ abi: TEXTILE_REACTOR_ABI, data });
    const canonical = encodeFunctionData({ abi: TEXTILE_REACTOR_ABI, ...call });
    if (canonical.toLowerCase() !== data.toLowerCase()) throw new Error();
    return call.functionName === "execute" ? [call.args[0]] : call.args[0];
  } catch {
    throw new Error("Textile swap must use canonical LimitOrderReactor execute or executeBatch calldata.");
  }
}

export function assertTextileQuoteFresh(
  quote: { expiresAt: string; orderDeadline?: string },
  now = Date.now(),
): void {
  const expires = Date.parse(quote.expiresAt);
  const deadline = Date.parse(quote.orderDeadline ?? "");
  if (!Number.isFinite(expires) || !Number.isFinite(deadline) || Math.min(expires, deadline) <= now + TEXTILE_MIN_EXECUTION_BUFFER_MS) {
    throw new Error("Textile firm quote is expired or too close to its deadline.");
  }
}

async function readTextileJson(response: Response): Promise<unknown> {
  const maxBytes = 256 * 1024;
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Textile returned an empty response.");
  const bytes = Buffer.alloc(maxBytes);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(bytes.subarray(0, size).toString("utf8"));
      if (size + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Textile response exceeds the size limit.");
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export interface TextileTicker {
  ticker_id: string;
  base_currency: string;
  target_currency: string;
  last_price: string;
  bid: string;
  ask: string;
  base_volume: string;
  target_volume: string;
}

export interface TextilePreviewQuote {
  corridor: CorridorSymbol;
  status: "preview" | "no_quote";
  reason?: string;
  sellAmountRaw?: string;
  sellAmountUsdt?: string;
  buyAmountRaw?: string;
  buyAmountHuman?: string;
  feeAmountRaw?: string;
  takerPaysRaw?: string;
  effectiveRate?: string;
  openMarketQuotesReceived?: number;
  fetchedAt: string;
}

export interface TextileFirmQuote {
  rfqId: string;
  claimToken?: string;
  taker: Address;
  sellToken: Address;
  buyToken: Address;
  sellAmountRaw: string;
  buyAmountRaw: string;
  takerPaysRaw: string;
  feeAmountRaw: string;
  reactor: Address;
  expiresAt: string;
  orderDeadline: string;
  transactions: {
    approval?: { to: Address; data: Hex; value: string };
    swap: { to: Address; data: Hex; value: string; chainId: typeof CELO_CHAIN_ID };
  };
}

export function usdtToRaw(usdtAmount: string | number): string {
  const amount = String(usdtAmount);
  if (amount.length > 79 || !/^\d+(?:\.\d{1,6})?$/.test(amount)) {
    throw new Error("USD₮ amount must be a positive decimal with at most six fractional digits.");
  }
  const raw = parseUnits(amount, USDT_DECIMALS);
  if (raw <= 0n || raw > maxUint256) throw new Error("USD₮ amount is outside the supported range.");
  return raw.toString();
}

export function formatCorridorAmount(corridor: CorridorSymbol, rawAmount: string | bigint): string {
  const token = CORRIDOR_TOKENS[corridor];
  const full = formatUnits(BigInt(rawAmount), token.decimals);
  const [whole, frac = ""] = full.split(".");
  const precision = token.decimals <= 2 ? 2 : whole.length >= 3 ? 2 : 4;
  return frac ? `${whole}.${frac.slice(0, precision)}` : whole;
}

export function corridorHumanAmountToRaw(corridor: CorridorSymbol, amount: number): bigint {
  const token = CORRIDOR_TOKENS[corridor];
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Corridor amount must be a positive finite number.");
  try {
    return parseUnits(String(amount), token.decimals);
  } catch {
    return parseUnits(amount.toFixed(token.decimals), token.decimals);
  }
}

export function meetsPreviewPayoutMinimum(
  corridor: CorridorSymbol,
  previewLocalAmount: number,
  buyAmountRaw: string | bigint,
): boolean {
  const previewRaw = corridorHumanAmountToRaw(corridor, previewLocalAmount);
  return BigInt(buyAmountRaw) * 100n >= previewRaw * 95n;
}

export class TextileQuoteTooLowError extends Error {}

export async function fetchLiveTickers(): Promise<TextileTicker[]> {
  const res = await fetch(`${TEXTILE_API_BASE}/tickers`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Textile /tickers failed: HTTP ${res.status}`);
  }
  return (await readTextileJson(res)) as TextileTicker[];
}

/**
 * Free indicative RFQ preview (no API key, no wallet, no onchain tx).
 */
export async function previewCorridorSwap(params: {
  corridor: CorridorSymbol;
  sellAmountUsdt: string | number;
}): Promise<TextilePreviewQuote> {
  if (!isCorridorSymbol(params.corridor)) throw new Error("Unsupported Textile corridor.");
  const token = CORRIDOR_TOKENS[params.corridor];
  const sellAmountRaw = usdtToRaw(params.sellAmountUsdt);
  const res = await fetch(`${TEXTILE_API_BASE}/v2/rfq/preview`, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      chainId: CELO_CHAIN_ID,
      sellToken: CELO_CONTRACTS.USDT,
      buyToken: token.address,
      sellAmount: sellAmountRaw,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Textile preview failed: HTTP ${res.status}`);
  }

  const parsed = z.object({
    data: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("preview"),
        sellAmount: positiveUint256,
        buyAmount: positiveUint256,
        takerPays: positiveUint256,
        feeAmount: uint256,
        routing: z.object({ openMarketQuotesReceived: z.number().int().nonnegative() }).optional(),
      }),
      z.object({
        status: z.literal("no_quote"),
        reason: z.enum(["no_makers_online", "no_valid_quote", "no_restricted_liquidity"]).optional().catch(undefined),
      }),
    ]),
  }).parse(await readTextileJson(res));
  const d = parsed.data;
  const fetchedAt = new Date().toISOString();

  if (d.status === "no_quote") {
    return { corridor: params.corridor, status: "no_quote", reason: d.reason ?? "no_makers_online", fetchedAt };
  }
  if (BigInt(d.sellAmount) !== BigInt(sellAmountRaw) || BigInt(d.takerPays) > BigInt(sellAmountRaw) ||
      BigInt(d.feeAmount) >= BigInt(d.takerPays)) {
    throw new Error("Textile preview does not match the requested spend.");
  }

  const buyAmountHuman = formatCorridorAmount(params.corridor, d.buyAmount);
  const sellHuman = Number(params.sellAmountUsdt);
  const buyNum = Number(formatUnits(BigInt(d.buyAmount), token.decimals));
  const effectiveRate = sellHuman > 0 ? (buyNum / sellHuman).toFixed(buyNum > 100 ? 2 : 4) : "0";

  return {
    corridor: params.corridor,
    status: "preview",
    sellAmountRaw: d.sellAmount,
    sellAmountUsdt: String(params.sellAmountUsdt),
    buyAmountRaw: d.buyAmount,
    buyAmountHuman,
    feeAmountRaw: d.feeAmount,
    takerPaysRaw: d.takerPays,
    effectiveRate,
    openMarketQuotesReceived: d.routing?.openMarketQuotesReceived,
    fetchedAt,
  };
}

export async function scanAllCorridors(sellAmountUsdt: string | number = "1.20"): Promise<TextilePreviewQuote[]> {
  usdtToRaw(sellAmountUsdt);
  return Promise.all(
    ACTIVE_CORRIDORS.map((corridor) =>
      previewCorridorSwap({ corridor, sellAmountUsdt }).catch(() => ({
        corridor,
        status: "no_quote" as const,
        reason: "textile_preview_unavailable",
        fetchedAt: new Date().toISOString(),
      })),
    ),
  );
}

/** Validates the documented RFQ envelope and the order bytes the wallet will execute. */
export function validateFirmQuote(
  response: unknown,
  expected: { corridor: CorridorSymbol; sellAmountRaw: bigint; taker: Address; maxTakerPaysRaw: bigint },
): TextileFirmQuote {
  const result = firmResponse.safeParse(response);
  if (!result.success) throw new Error("Textile returned no executable firm quote or an invalid RFQ response.");

  const { data } = result.data;
  const { quote, transactions } = data;
  if (!isCorridorSymbol(expected.corridor)) throw new Error("Unsupported Textile corridor.");
  const token = CORRIDOR_TOKENS[expected.corridor];
  const { USDT, TEXTILE_REACTOR: reactor } = CELO_CONTRACTS;
  const matches = (address: Address, expectedAddress: Address) => address.toLowerCase() === expectedAddress.toLowerCase();
  if (!matches(quote.taker, expected.taker) || (data.taker && !matches(data.taker, expected.taker)) ||
      !matches(quote.reactor, reactor) || (quote.spender && !matches(quote.spender, reactor)) ||
      !matches(transactions.swap.to, reactor) ||
      [data.sellToken, quote.sellToken].some((value) => value && !matches(value, USDT)) ||
      [data.buyToken, quote.buyToken].some((value) => value && !matches(value, token.address))) {
    throw new Error("Textile firm quote does not match the expected wallet, tokens or reactor.");
  }

  assertTextileQuoteFresh(quote);
  const takerPays = BigInt(quote.takerPays);
  if (BigInt(quote.sellAmount) !== expected.sellAmountRaw ||
      takerPays > expected.sellAmountRaw || takerPays > expected.maxTakerPaysRaw) {
    throw new Error("Textile firm quote exceeds or does not match the requested spend.");
  }

  const approval = transactions.approval;
  if (approval) {
    const expectedData = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [reactor, takerPays] });
    if (!matches(approval.to, USDT) || approval.data.toLowerCase() !== expectedData.toLowerCase()) {
      throw new Error("Textile approval does not match the expected USD₮ allowance.");
    }
  }

  let signedBuy = 0n;
  let signedSell = 0n;
  let earliestDeadline = BigInt(Math.floor(Date.parse(quote.orderDeadline) / 1000));
  const signedOrders = decodeTextileSwap(transactions.swap.data);
  if (signedOrders.length === 0) throw new Error("Textile firm quote contains no signed orders.");
  for (const { order, sig } of signedOrders) {
    const [{ info, input, outputs }] = decodeAbiParameters(LIMIT_ORDER_ABI, order);
    if (sig === "0x" || !matches(info.reactor, reactor) || info.swapper === zeroAddress ||
        matches(info.swapper, expected.taker) || !matches(input.token, token.address) ||
        input.amount <= 0n || input.amount !== input.maxAmount || outputs.length === 0 ||
        info.deadline * 1_000n <= BigInt(Date.now() + TEXTILE_MIN_EXECUTION_BUFFER_MS)) {
      throw new Error("Textile signed order has an invalid maker, token, amount or deadline.");
    }
    if (!matches(info.validationContract, CELO_CONTRACTS.TEXTILE_PREFERRED_FILLER)) {
      throw new Error("Textile order does not use the Celo preferred-filler validator.");
    }
    const [fillers, exclusiveUntil] = decodeAbiParameters(PREFERRED_FILLER_ABI, info.validationData);
    if (fillers.length !== 1 || !matches(fillers[0], expected.taker) || exclusiveUntil < info.deadline) {
      throw new Error("Textile signed order is not exclusively bound to the expected taker.");
    }
    if (info.deadline < earliestDeadline) earliestDeadline = info.deadline;
    signedBuy += input.amount;
    for (const output of outputs) {
      if (!matches(output.token, USDT) || output.amount <= 0n || output.recipient === zeroAddress ||
          matches(output.recipient, expected.taker)) {
        throw new Error("Textile signed order has an invalid payout token, recipient or amount.");
      }
      signedSell += output.amount;
    }
  }
  if (signedBuy < minCorridorPayoutRaw(expected.corridor, takerPays)) {
    throw new TextileQuoteTooLowError(TEXTILE_QUOTE_TOO_LOW);
  }
  if (signedBuy !== BigInt(quote.buyAmount) || signedBuy > maxCorridorPayoutRaw(expected.corridor, takerPays) ||
      signedSell + BigInt(quote.feeAmount) !== takerPays) {
    throw new Error("Textile signed order amounts do not match the firm quote.");
  }

  return {
    rfqId: data.rfqId,
    claimToken: data.claimToken,
    sellToken: USDT,
    buyToken: token.address,
    taker: quote.taker,
    sellAmountRaw: quote.sellAmount,
    buyAmountRaw: quote.buyAmount,
    takerPaysRaw: quote.takerPays,
    feeAmountRaw: quote.feeAmount,
    reactor,
    expiresAt: quote.expiresAt,
    orderDeadline: new Date(Number(earliestDeadline) * 1_000).toISOString(),
    transactions,
  };
}

/**
 * Firm RFQ quote request (75s client timeout per Textile docs).
 * Note: leave includeAttribution=false when executing through Altana Smart Wallet,
 * because Altana appends the outer ERC-8021 attribution suffix on the intent itself.
 */
export async function requestFirmQuote(params: {
  corridor: CorridorSymbol;
  sellAmountUsdt: string | number;
  taker: Address;
  maxTakerPaysRaw?: bigint;
  apiKey?: string;
  takerProof?: { nonce: Hex; issuedAt: number; signature: Hex };
}): Promise<TextileFirmQuote> {
  if (!isCorridorSymbol(params.corridor)) throw new Error("Unsupported Textile corridor.");
  const token = CORRIDOR_TOKENS[params.corridor];
  const sellAmountRaw = usdtToRaw(params.sellAmountUsdt);
  const maxTakerPaysRaw = params.maxTakerPaysRaw ?? BigInt(sellAmountRaw);
  if (!isAddress(params.taker, { strict: false }) || params.taker.toLowerCase() === zeroAddress ||
      maxTakerPaysRaw <= 0n || maxTakerPaysRaw > maxUint256 || BigInt(sellAmountRaw) > maxTakerPaysRaw) {
    throw new Error("Invalid Textile taker or spend cap.");
  }
  const apiKey = params.apiKey ?? process.env.TEXTILE_API_KEY?.trim();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const body: Record<string, unknown> = {
    chainId: CELO_CHAIN_ID,
    sellToken: CELO_CONTRACTS.USDT,
    buyToken: token.address,
    sellAmount: sellAmountRaw,
    taker: params.taker,
    includeAttribution: false,
  };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (params.takerProof) {
    body.takerProof = params.takerProof;
  } else {
    throw new Error("Textile firm RFQ requires TEXTILE_API_KEY or a signed takerProof.");
  }

  const res = await fetch(`${TEXTILE_API_BASE}/v2/rfq/request`, {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TEXTILE_REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Textile firm RFQ failed: HTTP ${res.status}`);
  }

  return validateFirmQuote(await readTextileJson(res), {
    corridor: params.corridor,
    sellAmountRaw: BigInt(sellAmountRaw),
    taker: params.taker,
    maxTakerPaysRaw,
  });
}

export async function submitFirmQuoteTx(params: {
  rfqId: string;
  txHash: Hex;
  claimToken?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; status: number }> {
  if (!/^[\w-]{1,128}$/.test(params.rfqId) || !isTransactionHash(params.txHash)) {
    throw new Error("Invalid Textile RFQ ID or transaction hash.");
  }
  const apiKey = params.apiKey ?? process.env.TEXTILE_API_KEY?.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (params.claimToken) headers["X-Rfq-Claim"] = params.claimToken;

  const res = await fetch(`${TEXTILE_API_BASE}/v2/rfq/${encodeURIComponent(params.rfqId)}/submit`, {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ txHash: params.txHash }),
    signal: AbortSignal.timeout(15_000),
  });

  await res.body?.cancel();
  return { ok: res.ok, status: res.status };
}
