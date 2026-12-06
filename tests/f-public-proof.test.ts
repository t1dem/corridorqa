import assert from "node:assert/strict";
import test from "node:test";
import type { Hex } from "viem";
import { readCommittedMainnetLedger } from "../src/lib/mainnet-ledger-static";
import type { MainnetSettlementProof } from "../src/lib/mainnet-ledger-core";
import { mergeSettlementProofs, readProductPayoutProofs } from "../src/lib/public-proof";

function hashOf(char: string): Hex {
  return `0x${char.repeat(64)}` as Hex;
}

function scriptSettlement(txHash: Hex, settledAt: string): MainnetSettlementProof {
  return {
    id: `script-${txHash}`,
    missionId: "mission-1",
    missionTitle: "Script-recorded mobile checkout check",
    testerHandle: "@tester",
    recipientAddress: "0x2222222222222222222222222222222222222222",
    corridor: "wBRL",
    usdtSpent: "1.2",
    localAmountPaid: "6.45 wBRL",
    txHash,
    rfqId: "rfq-1",
    attributionTagVerified: true,
    attributionCodes: ["celo_15daba53aafd"],
    settledAt,
  };
}

test("committed mainnet ledger is bundled as valid static data", () => {
  const ledger = readCommittedMainnetLedger();
  assert.equal(ledger.schemaVersion, 1);
  assert.equal(ledger.chainId, 42220);
  assert.equal(ledger.altanaWalletAddress, "0x62bfeAD13858189E62BFE427b0f0b387eEb25450");
  assert.ok(ledger.settlements.every((settlement) => settlement.attributionCodes.includes(ledger.attributionTag)));
});

test("public proof merges product payouts and keeps the richer script record for a duplicate tx", () => {
  const duplicateHash = hashOf("a");
  const productHash = hashOf("b");
  const merged = mergeSettlementProofs(
    [scriptSettlement(duplicateHash, "2026-11-20T12:00:00.000Z")],
    [
      {
        txHash: duplicateHash,
        corridor: "wBRL",
        rewardUsdt: 1.2,
        spentUsdt: 1.1,
        localAmount: 6.45,
        attributionTagVerified: true,
        settledAt: Date.parse("2026-11-22T12:00:00.000Z"),
      },
      {
        txHash: productHash,
        corridor: "cNGN",
        rewardUsdt: 1.2,
        spentUsdt: 1.15,
        localAmount: 1712.5,
        attributionTagVerified: true,
        settledAt: Date.parse("2026-11-23T12:00:00.000Z"),
      },
      {
        txHash: "not-a-transaction-hash",
        corridor: "wBRL",
        rewardUsdt: 1.2,
        settledAt: Date.parse("2026-11-24T12:00:00.000Z"),
      },
    ],
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].txHash, productHash);
  assert.equal(merged[0].source, "product");
  assert.equal(merged[0].missionTitle, undefined);
  assert.equal(merged[0].usdtSpent, "1.15");
  assert.equal(merged[0].localAmountPaid, "1712.5 cNGN");
  assert.equal(merged[1].txHash, duplicateHash);
  assert.equal(merged[1].source, "script");
  assert.equal(merged[1].missionTitle, "Script-recorded mobile checkout check");
});

test("product payout loader reports failure instead of acting like there are no payouts", async (t) => {
  const previousUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://corridorqa-test.convex.cloud";
  t.after(() => {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = previousUrl;
  });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Convex unavailable");
  });

  const result = await readProductPayoutProofs();
  assert.deepEqual(result, { payouts: [], error: "Product payouts could not be loaded." });
});
