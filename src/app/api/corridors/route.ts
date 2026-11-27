import { NextResponse } from "next/server";
import { CORRIDOR_TOKENS } from "@/lib/celo-config";
import { scanAllCorridors } from "@/lib/textile-fx";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const amount = searchParams.get("amount") || "1.20";

  try {
    const quotes = await scanAllCorridors(amount);
    const enriched = quotes.map((q) => ({
      ...q,
      meta: CORRIDOR_TOKENS[q.corridor],
    }));
    return NextResponse.json({ amountUsdt: amount, corridors: enriched });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to fetch live corridors" },
      { status: 500 },
    );
  }
}
