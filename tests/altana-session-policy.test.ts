import assert from "node:assert/strict";
import { test } from "node:test";
import { toFunctionSelector, type Address, type Hex } from "viem";
import { validateSettlementCallScope } from "../src/lib/altana-policy";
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

test("any other unknown wildcard permission is rejected", () => {
  assert.throws(
    () => scope(packedGrant([pack(CELO_CONTRACTS.USDT, anySelector)])),
    /onchain Altana call scope is outdated/,
  );
});
