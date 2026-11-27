import { formatUnits, parseUnits, type Address, type Hex } from "viem";
import {
  ACTIVE_CORRIDORS,
  CELO_CHAIN_ID,
  CELO_CONTRACTS,
  CORRIDOR_TOKENS,
  USDT_DECIMALS,
  type CorridorSymbol,
} from "./celo-config";

export const TEXTILE_API_BASE = "https://api.textilecredit.com";
export const TEXTILE_REQUEST_TIMEOUT_MS = 75_000;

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
  sellToken: Address;
  buyToken: Address;
  sellAmountRaw: string;
  buyAmountRaw: string;
  takerPaysRaw: string;
  feeAmountRaw: string;
  reactor: Address;
  expiresAt: string;
  orderDeadline?: string;
  transactions: {
    approval?: { to: Address; data: Hex; value: string };
    swap: { to: Address; data: Hex; value: string; chainId?: number };
  };
}

export function usdtToRaw(usdtAmount: string | number): string {
  return parseUnits(String(usdtAmount), USDT_DECIMALS).toString();
}

export function formatCorridorAmount(corridor: CorridorSymbol, rawAmount: string | bigint): string {
  const token = CORRIDOR_TOKENS[corridor];
  const full = formatUnits(BigInt(rawAmount), token.decimals);
  const [whole, frac = ""] = full.split(".");
  const precision = token.decimals <= 2 ? 2 : whole.length >= 3 ? 2 : 4;
  return frac ? `${whole}.${frac.slice(0, precision)}` : whole;
}

export async function fetchLiveTickers(): Promise<TextileTicker[]> {
  const res = await fetch(`${TEXTILE_API_BASE}/tickers`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`Textile /tickers failed: HTTP ${res.status}`);
  }
  return (await res.json()) as TextileTicker[];
}

/**
 * Free indicative RFQ preview (no API key, no wallet, no onchain tx).
 */
export async function previewCorridorSwap(params: {
  corridor: CorridorSymbol;
  sellAmountUsdt: string | number;
}): Promise<TextilePreviewQuote> {
  const token = CORRIDOR_TOKENS[params.corridor];
  const sellAmountRaw = usdtToRaw(params.sellAmountUsdt);
  const res = await fetch(`${TEXTILE_API_BASE}/v2/rfq/preview`, {
    method: "POST",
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
    const body = await res.text().catch(() => "");
    throw new Error(`Textile preview failed (${params.corridor}): HTTP ${res.status} ${body}`);
  }

  const json = (await res.json()) as {
    data?: {
      status?: string;
      reason?: string;
      sellAmount?: string;
      buyAmount?: string;
      feeAmount?: string;
      takerPays?: string;
      routing?: { openMarketQuotesReceived?: number };
    };
  };

  const d = json.data;
  const fetchedAt = new Date().toISOString();

  if (!d || d.status !== "preview" || !d.buyAmount) {
    return {
      corridor: params.corridor,
      status: "no_quote",
      reason: d?.reason || "no_makers_online",
      fetchedAt,
    };
  }

  const buyAmountHuman = formatCorridorAmount(params.corridor, d.buyAmount);
  const sellHuman = Number(params.sellAmountUsdt);
  const buyNum = Number(formatUnits(BigInt(d.buyAmount), token.decimals));
  const effectiveRate = sellHuman > 0 ? (buyNum / sellHuman).toFixed(buyNum > 100 ? 2 : 4) : "0";

  return {
    corridor: params.corridor,
    status: "preview",
    sellAmountRaw: d.sellAmount ?? sellAmountRaw,
    sellAmountUsdt: String(params.sellAmountUsdt),
    buyAmountRaw: d.buyAmount,
    buyAmountHuman,
    feeAmountRaw: d.feeAmount ?? "0",
    takerPaysRaw: d.takerPays ?? sellAmountRaw,
    effectiveRate,
    openMarketQuotesReceived: d.routing?.openMarketQuotesReceived,
    fetchedAt,
  };
}

export async function scanAllCorridors(sellAmountUsdt: string | number = "1.20"): Promise<TextilePreviewQuote[]> {
  return Promise.all(
    ACTIVE_CORRIDORS.map((corridor) =>
      previewCorridorSwap({ corridor, sellAmountUsdt }).catch((err) => ({
        corridor,
        status: "no_quote" as const,
        reason: err instanceof Error ? err.message : "network_error",
        fetchedAt: new Date().toISOString(),
      })),
    ),
  );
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
  apiKey?: string;
  takerProof?: { nonce: Hex; issuedAt: number; signature: Hex };
}): Promise<TextileFirmQuote> {
  const token = CORRIDOR_TOKENS[params.corridor];
  const sellAmountRaw = usdtToRaw(params.sellAmountUsdt);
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
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TEXTILE_REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Textile firm RFQ failed (${params.corridor}): HTTP ${res.status} ${errText}`);
  }

  const json = (await res.json()) as {
    data?: {
      id?: string;
      rfqId?: string;
      claimToken?: string;
      sellToken?: Address;
      buyToken?: Address;
      sellAmount?: string;
      buyAmount?: string;
      takerPays?: string;
      feeAmount?: string;
      expiresAt?: string;
      orderDeadline?: string;
      quote?: { reactor?: Address };
      transactions?: {
        approval?: { to: Address; data: Hex; value: string };
        swap?: { to: Address; data: Hex; value: string; chainId?: number };
      };
    };
  };

  const d = json.data;
  if (!d?.transactions?.swap || !d.buyAmount || !d.takerPays) {
    throw new Error(`Textile firm RFQ returned incomplete quote: ${JSON.stringify(json)}`);
  }

  return {
    rfqId: d.id ?? d.rfqId ?? "unknown",
    claimToken: d.claimToken,
    sellToken: d.sellToken ?? CELO_CONTRACTS.USDT,
    buyToken: d.buyToken ?? token.address,
    sellAmountRaw: d.sellAmount ?? sellAmountRaw,
    buyAmountRaw: d.buyAmount,
    takerPaysRaw: d.takerPays,
    feeAmountRaw: d.feeAmount ?? "0",
    reactor: d.quote?.reactor ?? CELO_CONTRACTS.TEXTILE_REACTOR,
    expiresAt: d.expiresAt ?? new Date(Date.now() + 55_000).toISOString(),
    orderDeadline: d.orderDeadline,
    transactions: {
      approval: d.transactions.approval,
      swap: d.transactions.swap,
    },
  };
}

export async function submitFirmQuoteTx(params: {
  rfqId: string;
  txHash: Hex;
  claimToken?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; status: number }> {
  const apiKey = params.apiKey ?? process.env.TEXTILE_API_KEY?.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (params.claimToken) headers["X-Rfq-Claim"] = params.claimToken;

  const res = await fetch(`${TEXTILE_API_BASE}/v2/rfq/${encodeURIComponent(params.rfqId)}/submit`, {
    method: "POST",
    headers,
    body: JSON.stringify({ txHash: params.txHash }),
    signal: AbortSignal.timeout(15_000),
  });

  return { ok: res.ok, status: res.status };
}
