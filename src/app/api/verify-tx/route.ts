import { NextResponse } from "next/server";
import { verifyTx } from "@celo/attribution-tags";
import { createPublicClient, http, isHex, type Hex } from "viem";
import { celo } from "viem/chains";
import { CELO_RPC_URL, celoscanTxUrl, getActiveAttributionTag } from "@/lib/celo-config";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const hash = searchParams.get("hash")?.trim();

  if (!hash || !isHex(hash) || hash.length !== 66) {
    return NextResponse.json(
      { error: "Provide a valid 66-character Celo Mainnet transaction hash (?hash=0x...)." },
      { status: 400 },
    );
  }

  try {
    const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL) });
    const result = await verifyTx({ client, hash: hash as Hex });
    const expectedTag = getActiveAttributionTag();
    const rawJson = JSON.stringify(result);
    const matchesOfficialTag = rawJson.includes(expectedTag);

    return NextResponse.json({
      hash,
      expectedTag,
      matchesOfficialTag,
      celoscanUrl: celoscanTxUrl(hash),
      verification: result,
      verifiedAt: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Onchain verifyTx failed" },
      { status: 500 },
    );
  }
}
