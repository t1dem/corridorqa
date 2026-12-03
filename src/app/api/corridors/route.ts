import { NextResponse } from "next/server";
import { CORRIDOR_TOKENS, USDT_DECIMALS } from "@/lib/celo-config";
import { scanAllCorridors, usdtToRaw } from "@/lib/textile-fx";
import { formatUnits } from "viem";

export const dynamic = "force-dynamic";

const quotesInFlight = new Map<string, ReturnType<typeof scanAllCorridors>>();
const MAX_QUOTE_CONCURRENCY = 4;
// $10 is the product weekly payout ceiling; larger quotes only multiply cache keys.
const MAX_CORRIDOR_QUOTE_USDT_RAW = 10_000_000n;
const CORRIDOR_CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=30";

export async function GET(request: Request) {
  const amounts = new URL(request.url).searchParams.getAll("amount");
  const amount = amounts[0] ?? "1.20";
  let raw: string;
  try {
    if (amounts.length > 1) throw new Error();
    raw = usdtToRaw(amount);
    if (BigInt(raw) > MAX_CORRIDOR_QUOTE_USDT_RAW) throw new Error();
  } catch {
    return NextResponse.json({ error: "Enter one positive USD₮ amount up to 10 with up to six decimal places." }, { status: 400 });
  }

  let quotes = quotesInFlight.get(raw);
  if (!quotes) {
    if (quotesInFlight.size >= MAX_QUOTE_CONCURRENCY) {
      return NextResponse.json({ error: "Corridor quotes are busy. Try again shortly." }, { status: 429 });
    }
    quotes = scanAllCorridors(formatUnits(BigInt(raw), USDT_DECIMALS)).finally(() => quotesInFlight.delete(raw));
    quotesInFlight.set(raw, quotes);
  }

  try {
    const enriched = (await quotes).map((quote) => ({
      ...quote,
      sellAmountUsdt: quote.status === "preview" ? amount : undefined,
      meta: CORRIDOR_TOKENS[quote.corridor],
    }));
    return NextResponse.json({ amountUsdt: amount, corridors: enriched }, {
      headers: { "Cache-Control": CORRIDOR_CACHE_CONTROL },
    });
  } catch {
    return NextResponse.json({ error: "Could not fetch live corridor quotes." }, { status: 502 });
  }
}
