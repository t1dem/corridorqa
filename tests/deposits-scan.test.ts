import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { numberToHex } from "viem";
import { checkMyDeposit } from "../convex/celoDeposits";
import type { ActionCtx } from "../convex/_generated/server";

const treasury = "0x8888888888888888888888888888888888888888";

type Ref = FunctionReference<"query" | "mutation" | "action", "public" | "internal">;
type ScanResult = { scannedThroughBlock: number | null; caughtUp: boolean; blocksBehind: number };

function configure(t: TestContext) {
  const previous = process.env.ALTANA_WALLET_ADDRESS;
  process.env.ALTANA_WALLET_ADDRESS = treasury;
  t.after(() => {
    if (previous === undefined) delete process.env.ALTANA_WALLET_ADDRESS;
    else process.env.ALTANA_WALLET_ADDRESS = previous;
  });
}

function mockRpc(t: TestContext, head: bigint) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { id, method } = await new Request(input, init).json();
    const result = method === "eth_chainId" ? "0xa4ec" : method === "eth_blockNumber" ? numberToHex(head) : [];
    return Response.json({ jsonrpc: "2.0", id, result });
  });
}

function scanContext(cursor: { nextBlock: bigint }) {
  return {
    runMutation: async (ref: Ref, input: unknown) => {
      const args = input as { fromBlock: bigint; toBlock: bigint };
      switch (getFunctionName(ref)) {
        case "clientLedger:allowDepositCheck":
          return undefined;
        case "clientLedger:getNextBlock":
          return cursor.nextBlock;
        case "clientLedger:recordTransfers":
          return undefined;
        case "clientLedger:advanceCursor":
          if (cursor.nextBlock === args.fromBlock) cursor.nextBlock = args.toBlock + 1n;
          return cursor.nextBlock - 1n;
        default:
          throw new Error(`Unexpected mutation ${getFunctionName(ref)}`);
      }
    },
  } as unknown as ActionCtx;
}

function callAction<Args, Result>(definition: unknown, ctx: ActionCtx, args: Args) {
  const registered = definition as { _handler(context: ActionCtx, input: Args): Promise<Result> };
  return registered._handler(ctx, args);
}

test("checkMyDeposit reports when a bounded scan is still catching up", async (t) => {
  configure(t);
  mockRpc(t, 3_000n);
  const cursor = { nextBlock: 50n };

  const result = await callAction<Record<string, never>, ScanResult>(checkMyDeposit, scanContext(cursor), {});

  assert.deepEqual(result, { scannedThroughBlock: 1049, caughtUp: false, blocksBehind: 1927 });
  assert.equal(cursor.nextBlock, 1050n);
});

test("checkMyDeposit reports when the scan has caught up", async (t) => {
  configure(t);
  mockRpc(t, 3_000n);
  const cursor = { nextBlock: 2977n };

  const result = await callAction<Record<string, never>, ScanResult>(checkMyDeposit, scanContext(cursor), {});

  assert.deepEqual(result, { scannedThroughBlock: 2976, caughtUp: true, blocksBehind: 0 });
  assert.equal(cursor.nextBlock, 2977n);
});
