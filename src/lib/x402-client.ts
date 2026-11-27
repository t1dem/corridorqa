import { formatUnits } from "viem";
import { CELO_CONTRACTS, USDT_DECIMALS } from "./celo-config";

export const USEBUY_ENDPOINTS = {
  CHAINSTACK_CELO: "https://gateway.usebuy.ai/chainstack/celo",
  X_SEARCH: "https://gateway.usebuy.ai/v1/social/x/posts/search",
  CENCORI_LLM: "https://gateway.usebuy.ai/cencori/v1/chat/completions",
} as const;

export interface X402QuoteSummary {
  endpoint: string;
  httpStatus: number;
  description: string;
  celoUsdtAvailable: boolean;
  amountUsdtRaw?: string;
  amountUsdtHuman?: string;
  payTo?: string;
  checkedAt: string;
}

export interface DatacenterBaselineProbe {
  targetUrl: string;
  reachable: boolean;
  httpStatus: number | null;
  latencyMs: number;
  finalUrl: string;
  pageTitle: string | null;
  detectedCurrencyHints: string[];
  contentLength: number;
  probedFrom: "datacenter-baseline";
  probedAt: string;
  error?: string;
}

/**
 * Queries a usebuy.ai endpoint without payment to read its live HTTP 402 price on Celo Mainnet ($0 spent).
 */
export async function probeUsebuyX402Quote(params?: {
  endpoint?: string;
  body?: Record<string, unknown>;
}): Promise<X402QuoteSummary> {
  const endpoint = params?.endpoint ?? USEBUY_ENDPOINTS.CHAINSTACK_CELO;
  const payload =
    params?.body ??
    (endpoint === USEBUY_ENDPOINTS.CHAINSTACK_CELO
      ? { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }
      : { query: "celo" });

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
  });

  const checkedAt = new Date().toISOString();
  const prHeader = res.headers.get("payment-required");
  if (!prHeader) {
    return {
      endpoint,
      httpStatus: res.status,
      description: "No payment-required header returned",
      celoUsdtAvailable: false,
      checkedAt,
    };
  }

  const decoded = JSON.parse(Buffer.from(prHeader, "base64").toString("utf8")) as {
    resource?: { description?: string };
    accepts?: Array<{ network?: string; amount?: string; asset?: string; payTo?: string }>;
  };

  const celoUsdt = (decoded.accepts ?? []).find(
    (a) =>
      a.network === "eip155:42220" &&
      a.asset?.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase(),
  );

  return {
    endpoint,
    httpStatus: res.status,
    description: decoded.resource?.description ?? "usebuy.ai x402 service",
    celoUsdtAvailable: Boolean(celoUsdt),
    amountUsdtRaw: celoUsdt?.amount,
    amountUsdtHuman: celoUsdt?.amount
      ? formatUnits(BigInt(celoUsdt.amount), USDT_DECIMALS)
      : undefined,
    payTo: celoUsdt?.payTo,
    checkedAt,
  };
}

const CURRENCY_HINT_PATTERNS: Array<{ code: string; rx: RegExp }> = [
  { code: "BRL", rx: /\b(R\$|BRL|Pix|Real)\b/i },
  { code: "NGN", rx: /\b(₦|NGN|Naira|cNGN)\b/i },
  { code: "IDR", rx: /\b(Rp\.?|IDR|IDRX|Rupiah)\b/i },
  { code: "COP", rx: /\b(COP|wCOP|PSE)\b/i },
  { code: "ARS", rx: /\b(ARS|wARS|Mercado\s*Pago)\b/i },
  { code: "USD", rx: /\b(\$|USD|USDT|USD₮|USDC)\b/i },
];

/**
 * Runs a baseline datacenter HTTP check on a builder's target URL so CorridorQA
 * can compare what a datacenter sees vs what a real human sees on a live mobile device in BR/NG/ID.
 */
export async function runDatacenterBaselineProbe(targetUrl: string): Promise<DatacenterBaselineProbe> {
  const started = Date.now();
  const probedAt = new Date().toISOString();

  // Basic SSRF protection: only allow public http(s) URLs
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return {
      targetUrl,
      reachable: false,
      httpStatus: null,
      latencyMs: 0,
      finalUrl: targetUrl,
      pageTitle: null,
      detectedCurrencyHints: [],
      contentLength: 0,
      probedFrom: "datacenter-baseline",
      probedAt,
      error: "Invalid URL format",
    };
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return {
      targetUrl,
      reachable: false,
      httpStatus: null,
      latencyMs: 0,
      finalUrl: targetUrl,
      pageTitle: null,
      detectedCurrencyHints: [],
      contentLength: 0,
      probedFrom: "datacenter-baseline",
      probedAt,
      error: "Only http/https URLs are permitted",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return {
      targetUrl,
      reachable: false,
      httpStatus: null,
      latencyMs: 0,
      finalUrl: targetUrl,
      pageTitle: null,
      detectedCurrencyHints: [],
      contentLength: 0,
      probedFrom: "datacenter-baseline",
      probedAt,
      error: "Private/local network targets are blocked by SSRF policy",
    };
  }

  try {
    const res = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "CorridorQA-BaselineProbe/1.0 (+https://github.com/t1dem/corridorqa)",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(10_000),
    });

    const html = (await res.text()).slice(0, 65_536);
    const titleMatch = html.match(/<title[^>]*>([^<]{1,140})<\/title>/i);
    const detectedCurrencyHints = CURRENCY_HINT_PATTERNS.filter((p) => p.rx.test(html)).map(
      (p) => p.code,
    );

    return {
      targetUrl,
      reachable: res.ok,
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      finalUrl: res.url,
      pageTitle: titleMatch ? titleMatch[1].trim() : null,
      detectedCurrencyHints,
      contentLength: html.length,
      probedFrom: "datacenter-baseline",
      probedAt,
    };
  } catch (err) {
    return {
      targetUrl,
      reachable: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      finalUrl: targetUrl,
      pageTitle: null,
      detectedCurrencyHints: [],
      contentLength: 0,
      probedFrom: "datacenter-baseline",
      probedAt,
      error: err instanceof Error ? err.message : "Probe failed",
    };
  }
}
