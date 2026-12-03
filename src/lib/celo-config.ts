import { codeFromRepo } from "@celo/attribution-tags";
import { zeroAddress, type Address, type Hex } from "viem";

export const CELO_CHAIN_ID = 42220 as const;
export const CELO_RPC_URL = process.env.CELO_RPC_URL || "https://forno.celo.org";
export const CELO_RPC_OPTIONS = { timeout: 5_000, retryCount: 0 } as const;
export const REPO_SLUG = "t1dem/corridorqa";
export const OFFICIAL_LOOPS_ATTRIBUTION_TAG = "celo_15daba53aafd";

/**
 * Verified Celo Mainnet contract addresses (Loops House / Textile FX / Altana / ERC-8004).
 */
export const CELO_CONTRACTS = {
  USDT: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as Address,
  TEXTILE_PREFERRED_FILLER: "0x10b9eba3a175df418a35cb8329a527691ee258c5" as Address,
  TEXTILE_REACTOR: "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3" as Address,
  ALTANA_KEYSTORE: "0x83b30935f36d6ccf9B1ec3b5E47F2866b97cd27c" as Address,
  ALTANA_KEYSTORE_CONTROLLER: "0x47bA5fc2A5b0CcB24BA3fAC9D4B59400eE9fd1D6" as Address,
  ERC8004_REGISTRY: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as Address,
} as const;

export const USDT_DECIMALS = 6;
export const MAX_PER_MISSION_USDT_RAW = 2_000_000n;
export const MAX_RELAY_FEE_USDT_RAW = 250_000n;
export const DEFAULT_WEEKLY_CAP_USDT_RAW = 10_000_000n;

export type CorridorSymbol = "wBRL" | "cNGN" | "IDRX" | "wCOP" | "wARS";

export interface CorridorCashOut {
  provider: string;
  url?: string;
  buildUrl?: (params: { humanAmount: string; recipientAddress: Address }) => string | null;
  note?: string;
}

export interface CorridorToken {
  symbol: CorridorSymbol;
  name: string;
  countryCode: "BR" | "NG" | "ID" | "CO" | "AR";
  countryName: string;
  fiatCode: "BRL" | "NGN" | "IDR" | "COP" | "ARS";
  address: Address;
  decimals: number;
  tickerId: string;
  defaultRecommended: boolean;
  ripioSupported: boolean;
  ripioTokenParam?: string;
  cashOut: CorridorCashOut;
}

function ripioCashOut(corridor: CorridorSymbol): CorridorCashOut {
  return {
    provider: "Ripio",
    buildUrl: ({ humanAmount, recipientAddress }) => buildRipioOffRampUrl({ corridor, humanAmount, recipientAddress }),
  };
}

/**
 * Live Celo Mainnet corridor tokens verified against Textile FX /v2/rfq/preview on 2026-11-27.
 * Note: IDRX uses 2 decimals, cNGN uses 6 decimals, wFIAT tokens (wBRL/wCOP/wARS) use 18 decimals.
 * wMXN is omitted from active defaults because makers are currently offline.
 */
export const CORRIDOR_TOKENS: Record<CorridorSymbol, CorridorToken> = {
  wBRL: {
    symbol: "wBRL",
    name: "Wrapped Brazilian Real",
    countryCode: "BR",
    countryName: "Brazil",
    fiatCode: "BRL",
    address: "0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0",
    decimals: 18,
    tickerId: "USDT_WBRL",
    defaultRecommended: true,
    ripioSupported: true,
    ripioTokenParam: "WBRL",
    cashOut: ripioCashOut("wBRL"),
  },
  cNGN: {
    symbol: "cNGN",
    name: "Compliant Nigerian Naira",
    countryCode: "NG",
    countryName: "Nigeria",
    fiatCode: "NGN",
    address: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
    decimals: 6,
    tickerId: "USDT_NGN",
    defaultRecommended: true,
    ripioSupported: false,
    cashOut: {
      provider: "cNGN",
      url: "https://app.cngn.co/",
      note: "Redeem to a Nigerian bank account with a verified cNGN account.",
    },
  },
  IDRX: {
    symbol: "IDRX",
    name: "Indonesian Rupiah Stablecoin",
    countryCode: "ID",
    countryName: "Indonesia",
    fiatCode: "IDR",
    address: "0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22",
    decimals: 2,
    tickerId: "USDT_IDR",
    defaultRecommended: true,
    ripioSupported: false,
    cashOut: {
      provider: "IDRX",
      url: "https://app.idrx.co/",
      note: "Minimum redeem Rp20,000. Verified IDRX account required.",
    },
  },
  wCOP: {
    symbol: "wCOP",
    name: "Wrapped Colombian Peso",
    countryCode: "CO",
    countryName: "Colombia",
    fiatCode: "COP",
    address: "0x8a1D45e102e886510e891d2Ec656a708991e2D76",
    decimals: 18,
    tickerId: "USDT_COP",
    defaultRecommended: true,
    ripioSupported: true,
    ripioTokenParam: "WCOP",
    cashOut: ripioCashOut("wCOP"),
  },
  wARS: {
    symbol: "wARS",
    name: "Wrapped Argentine Peso",
    countryCode: "AR",
    countryName: "Argentina",
    fiatCode: "ARS",
    address: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D",
    decimals: 18,
    tickerId: "USDT_WARS",
    defaultRecommended: false, // Not recommended by default; this flag is not currently read by the app.
    ripioSupported: true,
    ripioTokenParam: "WARS",
    cashOut: ripioCashOut("wARS"),
  },
};

export const ACTIVE_CORRIDORS: CorridorSymbol[] = ["wBRL", "cNGN", "IDRX", "wCOP", "wARS"];

// Generous upper bounds on local units per USD, used to bound raw payout amounts.
const MAX_LOCAL_PER_USD = { wBRL: 20n, cNGN: 10_000n, IDRX: 100_000n, wCOP: 25_000n, wARS: 20_000n };

// Conservative catastrophe floors near half of recent market rates; these are not price oracles.
const MIN_LOCAL_PER_USD = { wBRL: 2n, cNGN: 500n, IDRX: 5_000n, wCOP: 1_000n, wARS: 500n };

function corridorPayoutRaw(corridor: CorridorSymbol, usdtRaw: bigint, localPerUsd: bigint): bigint {
  const token = CORRIDOR_TOKENS[corridor];
  return usdtRaw * localPerUsd * 10n ** BigInt(token.decimals) / 10n ** BigInt(USDT_DECIMALS);
}

export function maxCorridorPayoutRaw(corridor: CorridorSymbol, usdtRaw: bigint): bigint {
  return corridorPayoutRaw(corridor, usdtRaw, MAX_LOCAL_PER_USD[corridor]);
}

export function minCorridorPayoutRaw(corridor: CorridorSymbol, usdtRaw: bigint): bigint {
  return corridorPayoutRaw(corridor, usdtRaw, MIN_LOCAL_PER_USD[corridor]);
}

export function isCorridorSymbol(value: string): value is CorridorSymbol {
  return Object.hasOwn(CORRIDOR_TOKENS, value);
}

export function isTransactionHash(value: string): value is Hex {
  return /^0x[a-fA-F0-9]{64}$/.test(value);
}

const RESERVED_SETTLEMENT_ADDRESSES = new Set([
  zeroAddress,
  ...Object.values(CELO_CONTRACTS),
  ...Object.values(CORRIDOR_TOKENS).map((token) => token.address),
].map((address) => address.toLowerCase()));

export function isReservedSettlementAddress(address: string): boolean {
  return RESERVED_SETTLEMENT_ADDRESSES.has(address.toLowerCase());
}

export function getExpectedRepoTag(): string {
  return codeFromRepo(REPO_SLUG);
}

export function getActiveAttributionTag(): string {
  const configured = process.env.CELO_ATTRIBUTION_TAG?.trim();
  return configured && /^[a-z0-9_]{1,32}$/.test(configured) ? configured : OFFICIAL_LOOPS_ATTRIBUTION_TAG;
}

export function buildRipioOffRampUrl(params: {
  corridor: CorridorSymbol;
  humanAmount: string;
  recipientAddress: Address;
}): string | null {
  const token = CORRIDOR_TOKENS[params.corridor];
  if (!token.ripioSupported || !token.ripioTokenParam) return null;
  const qs = new URLSearchParams({
    country: token.countryCode,
    chain: String(CELO_CHAIN_ID),
    token: token.ripioTokenParam,
    amount: params.humanAmount,
    address: params.recipientAddress,
  });
  return `https://ramp.ripio.com/?${qs.toString()}`;
}

export function buildCashOutUrl(params: {
  corridor: CorridorSymbol;
  humanAmount: string;
  recipientAddress: Address;
}): string | null {
  const cashOut = CORRIDOR_TOKENS[params.corridor].cashOut;
  if (cashOut.url) return cashOut.url;
  return cashOut.buildUrl?.({ humanAmount: params.humanAmount, recipientAddress: params.recipientAddress }) ?? null;
}

export function celoscanTxUrl(txHash: string): string {
  return `https://celoscan.io/tx/${txHash}`;
}

export function celoscanAddressUrl(address: string): string {
  return `https://celoscan.io/address/${address}`;
}
