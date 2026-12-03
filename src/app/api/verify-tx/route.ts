import { NextResponse } from "next/server";
import type { TxHash } from "@celo/attribution-tags";
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { verifyConfirmedAttributionTx } from "@/lib/attribution-verify";
import { CELO_RPC_OPTIONS, CELO_RPC_URL, celoscanTxUrl, getActiveAttributionTag, isTransactionHash } from "@/lib/celo-config";

export const dynamic = "force-dynamic";

const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
const pendingVerifications = new Map<string, ReturnType<typeof verifyConfirmedTag>>();
const MAX_VERIFICATION_CONCURRENCY = 8;
const FINAL_VERIFICATION_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";
const PENDING_VERIFICATION_CACHE_CONTROL = "public, s-maxage=5";

function verifyConfirmedTag(hash: TxHash) {
  return verifyConfirmedAttributionTx(client, hash);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const [hash, ...duplicates] = searchParams.getAll("hash");

  if (duplicates.length || !hash || !isTransactionHash(hash)) {
    return NextResponse.json(
      { error: "Provide a valid 66-character Celo Mainnet transaction hash (?hash=0x...)." },
      { status: 400 },
    );
  }

  const key = hash.toLowerCase();
  let verification = pendingVerifications.get(key);
  if (!verification) {
    if (pendingVerifications.size >= MAX_VERIFICATION_CONCURRENCY) {
      return NextResponse.json({ error: "Transaction verification is busy. Try again shortly." }, { status: 429 });
    }
    verification = verifyConfirmedTag(hash).finally(() => pendingVerifications.delete(key));
    pendingVerifications.set(key, verification);
  }

  try {
    const outcome = await verification;
    const result = outcome.status === "final" ? outcome.verification : null;
    const expectedTag = getActiveAttributionTag();
    const matchesOfficialTag = result?.codes.includes(expectedTag) ?? false;

    return NextResponse.json({
      hash,
      expectedTag,
      matchesOfficialTag,
      celoscanUrl: celoscanTxUrl(hash),
      verification: result,
      verifiedAt: new Date().toISOString(),
    }, {
      headers: {
        "Cache-Control": outcome.status === "final"
          ? FINAL_VERIFICATION_CACHE_CONTROL
          : PENDING_VERIFICATION_CACHE_CONTROL,
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Onchain transaction verification failed" },
      { status: 502 },
    );
  }
}
