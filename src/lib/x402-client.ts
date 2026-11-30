import type { IncomingMessage } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { formatUnits, isAddress, maxUint256 } from "viem";
import { z } from "zod";
import { CELO_CHAIN_ID, CELO_CONTRACTS, USDT_DECIMALS } from "./celo-config";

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

  if (!Object.values(USEBUY_ENDPOINTS).some((allowed) => allowed === endpoint)) {
    throw new Error("Unsupported usebuy.ai endpoint.");
  }
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
  });

  const checkedAt = new Date().toISOString();
  const prHeader = res.headers.get("payment-required");
  await res.body?.cancel();
  if (res.status !== 402 || !prHeader) {
    return {
      endpoint,
      httpStatus: res.status,
      description: "No payment-required header returned",
      celoUsdtAvailable: false,
      checkedAt,
    };
  }

  if (prHeader.length > 16_384) throw new Error("Invalid usebuy.ai payment quote.");
  const decoded = z.object({
    resource: z.object({ description: z.string().max(512).optional() }).optional(),
    accepts: z.array(z.object({
      network: z.string(),
      amount: z.string().optional(),
      asset: z.string(),
      payTo: z.string(),
    })).max(40),
  }).parse(JSON.parse(Buffer.from(prHeader, "base64").toString("utf8")));

  const celoUsdt = decoded.accepts.find(
    (a) => a.network === `eip155:${CELO_CHAIN_ID}` &&
      a.asset.toLowerCase() === CELO_CONTRACTS.USDT.toLowerCase() &&
      isAddress(a.payTo, { strict: false }) &&
      a.amount !== undefined && /^\d{1,78}$/.test(a.amount) &&
      BigInt(a.amount) > 0n && BigInt(a.amount) <= maxUint256,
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

let chainstackQuote: { expiresAt: number; result: Promise<X402QuoteSummary | null> } | undefined;

export function readChainstackX402Quote(): Promise<X402QuoteSummary | null> {
  if (!chainstackQuote || chainstackQuote.expiresAt <= Date.now()) {
    chainstackQuote = {
      expiresAt: Date.now() + 30_000,
      result: probeUsebuyX402Quote().catch(() => null),
    };
  }
  return chainstackQuote.result;
}

const CURRENCY_HINT_PATTERNS: Array<{ code: string; rx: RegExp }> = [
  { code: "BRL", rx: /\b(R\$|BRL|Pix|Real)\b/i },
  { code: "NGN", rx: /\b(₦|NGN|Naira|cNGN)\b/i },
  { code: "IDR", rx: /\b(Rp\.?|IDR|IDRX|Rupiah)\b/i },
  { code: "COP", rx: /\b(COP|wCOP|PSE)\b/i },
  { code: "ARS", rx: /\b(ARS|wARS|Mercado\s*Pago)\b/i },
  { code: "USD", rx: /\b(\$|USD|USDT|USD₮|USDC)\b/i },
];

export const MAX_BASELINE_URL_LENGTH = 2048;
const MAX_PAGE_BYTES = 65_536;
const MAX_PROBE_CONCURRENCY = 8;
let activeProbes = 0;

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

const nonPublic = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["168.63.129.16", 32], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) nonPublic.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) nonPublic.addSubnet(address, bits, "ipv6");

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, "ipv4");
  return family === 6 && globalIpv6.check(address, "ipv6") && !nonPublic.check(address, "ipv6");
}

export function parseBaselineUrl(value: string): URL {
  if (value.length > MAX_BASELINE_URL_LENGTH || !/^https?:\/\//i.test(value) ||
      /[\s\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error("Enter an HTTP or HTTPS URL of at most 2048 characters.");
  }
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.port || url.username || url.password) {
    throw new Error("SSRF policy permits HTTP or HTTPS on the default port without credentials.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host) ? !isPublicAddress(host) : !host.includes(".") || /\.(?:localhost|local|internal|home\.arpa)$/i.test(host)) {
    throw new Error("Private or local network targets are blocked by SSRF policy.");
  }
  url.hash = "";
  return url;
}

const probeHeaders = {
  "User-Agent": "CorridorQA-BaselineProbe/1.0 (+https://github.com/t1dem/corridorqa)",
  Accept: "text/html,application/xhtml+xml",
  "Accept-Encoding": "identity",
};

function shouldReadPage(httpStatus: number, contentType?: string | null, contentEncoding?: string | null) {
  return httpStatus >= 200 && httpStatus < 300
    && /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType ?? "")
    && (!contentEncoding || contentEncoding === "identity");
}

async function requestWorkerPage(url: URL, signal: AbortSignal) {
  // Deployed Workers enforce public routing via global_fetch_strictly_public in wrangler.jsonc.
  const response = await fetch(url, {
    redirect: "manual",
    signal,
    headers: probeHeaders,
  });
  const httpStatus = response.status;
  if (shouldReadPage(httpStatus, response.headers.get("content-type"), response.headers.get("content-encoding"))) {
    return { httpStatus, page: await readPagePrefix(response) };
  }
  await response.body?.cancel().catch(() => undefined);
  return { httpStatus, page: new Uint8Array() };
}

async function requestNodePage(url: URL, signal: AbortSignal) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(host);
  const { default: dns } = await import("node:dns/promises");
  signal.throwIfAborted();
  const addresses = family ? [{ address: host, family }] : await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("DNS resolved to a non-public address.");
  }

  // Pin the socket to a checked address while preserving the URL hostname for Host and TLS.
  const destination = addresses.find((address) => address.family === 4) ?? addresses[0];
  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [destination]);
    else callback(null, destination.address, destination.family);
  };
  const { default: transport } = url.protocol === "https:" ? await import("node:https") : await import("node:http");
  signal.throwIfAborted();
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = transport.request(url, {
      agent: false,
      family: destination.family,
      lookup,
      signal,
      headers: probeHeaders,
    }, resolve);
    request.once("error", reject);
    request.end();
  });

  const httpStatus = response.statusCode ?? null;
  if (httpStatus === null || !shouldReadPage(httpStatus, response.headers["content-type"], response.headers["content-encoding"])) {
    response.destroy();
    return { httpStatus, page: new Uint8Array() };
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    const part = chunk.subarray(0, MAX_PAGE_BYTES - size);
    chunks.push(part);
    size += part.byteLength;
    if (size === MAX_PAGE_BYTES) break;
  }
  return { httpStatus, page: Buffer.concat(chunks, size) };
}

async function readPagePrefix(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader({ mode: "byob" });
  let buffer = new ArrayBuffer(MAX_PAGE_BYTES);
  let size = 0;
  try {
    while (size < MAX_PAGE_BYTES) {
      const { done, value } = await reader.read(new Uint8Array(buffer, size, MAX_PAGE_BYTES - size));
      if (value) buffer = value.buffer as ArrayBuffer;
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
    }
    if (size === MAX_PAGE_BYTES) await reader.cancel().catch(() => undefined);
  } finally {
    reader.releaseLock();
  }
  return new Uint8Array(buffer, 0, size);
}

/** Runs a bounded HTTP check against a public page. Redirects are returned to the caller. */
export async function runDatacenterBaselineProbe(targetUrl: string): Promise<DatacenterBaselineProbe> {
  const started = Date.now();
  const result: DatacenterBaselineProbe = {
    targetUrl, reachable: false, httpStatus: null, latencyMs: 0, finalUrl: targetUrl,
    pageTitle: null, detectedCurrencyHints: [], contentLength: 0,
    probedFrom: "datacenter-baseline", probedAt: new Date(started).toISOString(),
  };
  let url: URL;
  try {
    url = parseBaselineUrl(targetUrl);
  } catch {
    return { ...result, error: "Invalid target or blocked by SSRF policy." };
  }
  if (activeProbes >= MAX_PROBE_CONCURRENCY) return { ...result, error: "Baseline probe is busy." };

  activeProbes++;
  const signal = AbortSignal.timeout(10_000);
  const request = globalThis.navigator?.userAgent === "Cloudflare-Workers"
    ? requestWorkerPage(url, signal)
    : requestNodePage(url, signal);
  const releaseProbe = () => { activeProbes--; };
  // A timed-out system DNS lookup can still be running after the response ends.
  void request.then(releaseProbe, releaseProbe);
  let onTimeout: (() => void) | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      onTimeout = () => reject(signal.reason);
      signal.addEventListener("abort", onTimeout, { once: true });
    });
    const { httpStatus, page } = await Promise.race([request, timeout]);
    const reachable = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
    const html = new TextDecoder().decode(page);
    const titleMatch = html.match(/<title(?:\s[^<>]{0,400})?>([^<]{1,140})<\/title>/i);
    return {
      ...result, reachable, httpStatus, finalUrl: url.href, latencyMs: Date.now() - started,
      pageTitle: titleMatch?.[1].trim() ?? null,
      detectedCurrencyHints: CURRENCY_HINT_PATTERNS.filter(({ rx }) => rx.test(html)).map(({ code }) => code),
      contentLength: page.byteLength,
    };
  } catch {
    return {
      ...result,
      latencyMs: Date.now() - started,
      error: signal.aborted ? "Baseline probe timed out." : "Baseline probe failed or was blocked by SSRF policy.",
    };
  } finally {
    if (onTimeout) signal.removeEventListener("abort", onTimeout);
  }
}
