import assert from "node:assert/strict";
import { test } from "node:test";
import { toFunctionSelector, type Address, type Hex } from "viem";
import type { Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { committedPayoutUnits } from "../convex/lib/policy";
import {
  buildCorridorSessionPermissions,
  currentWeekSpentAmount,
  DEFAULT_SESSION_EXPIRY_DAYS,
  DEFAULT_WEEKLY_CAP_USDT,
  evaluatePolicyPreFlight,
  validateSettlementCallScope,
} from "../src/lib/altana-policy";
import { ACTIVE_CORRIDORS, CELO_CONTRACTS, CORRIDOR_TOKENS, maxCorridorPayoutRaw } from "../src/lib/celo-config";

const orchestrator = "0x9999999999999999999999999999999999999999" as Address;
const anySelector = "0x32323232" as Hex;
const weeklyCapUsdtRaw = 10_000_000n;

function pack(target: Address, selector: Hex) {
  return `${target.toLowerCase()}${"0".repeat(16)}${selector.slice(2)}`;
}

function packedGrant(extra: string[] = []) {
  return [
    pack(CELO_CONTRACTS.USDT, toFunctionSelector("approve(address,uint256)")),
    pack(CELO_CONTRACTS.TEXTILE_REACTOR, toFunctionSelector("execute((bytes,bytes))")),
    pack(CELO_CONTRACTS.TEXTILE_REACTOR, toFunctionSelector("executeBatch((bytes,bytes)[])")),
    ...ACTIVE_CORRIDORS.map((corridor) => pack(CORRIDOR_TOKENS[corridor].address, toFunctionSelector("transfer(address,uint256)"))),
    pack(orchestrator, anySelector),
    ...extra,
  ];
}

function scope(packedCalls: string[]) {
  return validateSettlementCallScope({
    packedCalls,
    orchestrator,
    spend: ACTIVE_CORRIDORS.map((corridor) => ({
      token: CORRIDOR_TOKENS[corridor].address,
      period: 3,
      limit: maxCorridorPayoutRaw(corridor, weeklyCapUsdtRaw),
    })),
    weeklyCapUsdtRaw,
  });
}

test("the mandatory orchestrator wildcard is accepted in the settlement call scope", () => {
  assert.deepEqual(scope(packedGrant()), ACTIVE_CORRIDORS);
});

test("a grant without the orchestrator entry is still accepted", () => {
  const withoutOrchestrator = packedGrant().filter((entry) => entry !== pack(orchestrator, anySelector));
  assert.deepEqual(scope(withoutOrchestrator), ACTIVE_CORRIDORS);
});

test("any other unknown wildcard permission is rejected", () => {
  assert.throws(
    () => scope(packedGrant([pack(CELO_CONTRACTS.USDT, anySelector)])),
    /onchain Altana call scope is outdated/,
  );
});

test("weekly cap failure names the shared payout budget and its reset", () => {
  const result = evaluatePolicyPreFlight({
    amountUsdtRaw: 1_500_000n,
    recipient: "0x2222222222222222222222222222222222222222",
    corridor: "wBRL",
    policy: {
      maxPerMissionUsdtRaw: 2_000_000n,
      weeklyCapUsdtRaw,
      spentThisWeekUsdtRaw: 9_000_000n,
      allowedCorridors: ["wBRL"],
      treasuryAddress: "0x1111111111111111111111111111111111111111",
      revoked: false,
    },
  });
  assert.equal(result.allowed, false);
  assert.equal(result.code, "EXCEEDS_WEEKLY_CAP");
  assert.equal(
    result.reason,
    "The shared weekly payout budget is used up; it resets Monday 00:00 UTC. You can retry this payout after the reset.",
  );
});

test("a payout greater than the weekly cap gets no reset guidance", () => {
  const result = evaluatePolicyPreFlight({
    amountUsdtRaw: 1_500_000n,
    recipient: "0x2222222222222222222222222222222222222222",
    corridor: "wBRL",
    policy: {
      maxPerMissionUsdtRaw: 2_000_000n, weeklyCapUsdtRaw: 1_000_000n, spentThisWeekUsdtRaw: 0n,
      allowedCorridors: ["wBRL"], treasuryAddress: "0x1111111111111111111111111111111111111111", revoked: false,
    },
  });
  assert.equal(result.code, "EXCEEDS_WEEKLY_CAP");
  assert.equal(result.reason, "The shared weekly payout cap is below this payout amount.");
});

test("stale account spend is zero after the Monday UTC boundary", () => {
  const nowMs = Date.UTC(2026, 11, 2, 12);
  const weekStart = BigInt(Math.floor(Date.UTC(2026, 10, 30) / 1_000));
  const lastWeekStart = weekStart - 7n * 24n * 60n * 60n;
  assert.equal(currentWeekSpentAmount({ current: weekStart, currentSpent: 9n }, nowMs), 9n);
  assert.equal(currentWeekSpentAmount({ current: lastWeekStart, currentSpent: 9n }, nowMs), 0n);
});

type TestPayout = {
  _id: string;
  ownerId: string;
  status: "settling" | "paid" | "failed";
  updatedAt: number;
  rewardUsdt: number;
  sendStartedAt?: number;
  callsId?: string;
  txHash?: string;
};

type Range = {
  eq(field: string, value: unknown): Range;
  gte(field: string, value: number): Range;
  gt(field: "sendStartedAt" | "callsId" | "txHash", value: "" | undefined): Range;
};

function payoutDb(payouts: TestPayout[]) {
  return {
    query: () => ({
      withIndex(index: string, apply: (range: Range) => unknown) {
        let matching = payouts;
        const range: Range = {
          eq(field, value) {
            matching = matching.filter((payout) => payout[field as keyof TestPayout] === value);
            return range;
          },
          gte(field, value) {
            matching = matching.filter((payout) => Number(payout[field as keyof TestPayout]) >= value);
            return range;
          },
          gt(field, value) {
            assert.equal(index, `by_owner_status_${field}`);
            matching = matching.filter((payout) => payout[field] !== undefined && payout[field] !== value);
            return range;
          },
        };
        apply(range);
        return {
          collect: async () => {
            assert.ok(matching.every((payout) => payout.status !== "failed" || payout.sendStartedAt !== undefined || payout.callsId || payout.txHash));
            return matching;
          },
        };
      },
    }),
  } as unknown as QueryCtx["db"];
}

test("weekly committed payouts use the current Monday UTC calendar week", async () => {
  const ownerId = "owner" as Id<"users">;
  const now = Date.UTC(2026, 11, 2, 12);
  const monday = Date.UTC(2026, 10, 30);
  const db = payoutDb([
    { _id: "paid", ownerId, status: "paid", updatedAt: monday, rewardUsdt: 1.25 },
    { _id: "paid-last-week", ownerId, status: "paid", updatedAt: monday - 1, rewardUsdt: 2 },
    { _id: "settling", ownerId, status: "settling", updatedAt: monday - 7 * 24 * 60 * 60 * 1000, rewardUsdt: 1.5 },
  ]);
  assert.equal(await committedPayoutUnits({ db }, ownerId, now), 2_750_000);
});

test("failed payouts with send evidence stay committed like settling payouts", async () => {
  const ownerId = "owner" as Id<"users">;
  const now = Date.UTC(2026, 11, 2, 12);
  const lastMonth = Date.UTC(2026, 10, 2);
  const db = payoutDb([
    { _id: "started", ownerId, status: "failed", updatedAt: lastMonth, sendStartedAt: lastMonth, callsId: "bundle", rewardUsdt: 0.5 },
    { _id: "calls-only", ownerId, status: "failed", updatedAt: lastMonth, callsId: "fake-calls", rewardUsdt: 0.75 },
    { _id: "hash-only", ownerId, status: "failed", updatedAt: lastMonth, txHash: `0x${"b".repeat(64)}`, rewardUsdt: 0.25 },
    { _id: "unsent", ownerId, status: "failed", updatedAt: now, rewardUsdt: 2 },
  ]);
  assert.equal(await committedPayoutUnits({ db }, ownerId, now), 1_500_000);
});

test("buildCorridorSessionPermissions allows exactly the settlement calls", () => {
  const permissions = buildCorridorSessionPermissions({ weeklyCapUsdtRaw });
  const corridors = ["wBRL", "cNGN", "IDRX", "wCOP", "wARS"] as const;

  assert.deepEqual(permissions.calls, [
    { to: CELO_CONTRACTS.USDT, signature: "approve(address,uint256)" },
    { to: CELO_CONTRACTS.TEXTILE_REACTOR, signature: "execute((bytes,bytes))" },
    { to: CELO_CONTRACTS.TEXTILE_REACTOR, signature: "executeBatch((bytes,bytes)[])" },
    ...corridors.map((corridor) => ({
      to: CORRIDOR_TOKENS[corridor].address,
      signature: "transfer(address,uint256)",
    })),
  ]);
});

test("buildCorridorSessionPermissions sets the weekly USD₮ spend limit", () => {
  const permissions = buildCorridorSessionPermissions({ weeklyCapUsdtRaw });

  assert.ok(permissions.spend);
  assert.deepEqual(
    permissions.spend.filter(({ token }) => token === CELO_CONTRACTS.USDT),
    [{ token: CELO_CONTRACTS.USDT, limit: 10_000_000n, period: "week" }],
  );
});

test("session defaults are exported and a zero weekly cap is rejected", () => {
  assert.equal(DEFAULT_SESSION_EXPIRY_DAYS, 14);
  assert.equal(DEFAULT_WEEKLY_CAP_USDT, 10);
  assert.throws(
    () => buildCorridorSessionPermissions({ weeklyCapUsdtRaw: 0n }),
    /positive uint256/,
  );
});
