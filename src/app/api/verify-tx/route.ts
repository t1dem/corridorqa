import { NextResponse } from "next/server";
import { verifyTx } from "@celo/attribution-tags";
import { TransactionReceiptNotFoundError, createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { CELO_RPC_OPTIONS, CELO_RPC_URL, celoscanTxUrl, getActiveAttributionTag, isTransactionHash } from "@/lib/celo-config";

export const dynamic = "force-dynamic";

const client = createPublicClient({ chain: celo, transport: http(CELO_RPC_URL, CELO_RPC_OPTIONS) });
const pendingVerifications = new Map<string, ReturnType<typeof verifyTx>>();
const MAX_VERIFICATION_CONCURRENCY = 8;

async function verifyConfirmedTag(hash: Parameters<typeof verifyTx>[0]["hash"]) {
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  });
  return receipt?.status === "success" ? verifyTx({ client, hash }) : null;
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
    const result = await verification;
    const expectedTag = getActiveAttributionTag();
    const matchesOfficialTag = result?.codes.includes(expectedTag) ?? false;

    return NextResponse.json({
      hash,
      expectedTag,
      matchesOfficialTag,
      celoscanUrl: celoscanTxUrl(hash),
      verification: result,
      verifiedAt: new Date().toISOString(),
    }, result ? { headers: { "Cache-Control": "public, s-maxage=60" } } : undefined);
  } catch {
    return NextResponse.json(
      { error: "Onchain transaction verification failed" },
      { status: 502 },
    );
  }
}
