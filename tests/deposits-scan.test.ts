import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { encodeEventTopics, numberToHex, parseAbiItem } from "viem";
import { checkMyDeposit, scanCron } from "../convex/celoDeposits";
import { recordDepositBatch } from "../convex/clientLedger";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import { CELO_CONTRACTS } from "../src/lib/celo-config";

const treasury = "0x8888888888888888888888888888888888888888";
const verifyRpcUrl = "https://verify-rpc.example";

type Ref = FunctionReference<"query" | "mutation" | "action", "public" | "internal">;
type ScanResult = { scannedThroughBlock: number | null; caughtUp: boolean; blocksBehind: number };

function setEnv(t: TestContext, key: string, value: string | undefined) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function configure(t: TestContext, verifyRpcUrl?: string) {
  setEnv(t, "CLIENT_DEPOSIT_ADDRESS", treasury);
  setEnv(t, "ALTANA_WALLET_ADDRESS", "0x7777777777777777777777777777777777777777");
  setEnv(t, "CELO_RPC_VERIFY_URL", verifyRpcUrl);
}

function mockRpc(
  t: TestContext, head: bigint,
  fetchLogs: (params: unknown[], url: string) => unknown[] | Promise<unknown[]> = () => [],
  safe = head,
) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { id, method, params = [] } = await request.json();
    const result = method === "eth_chainId" ? "0xa4ec" : method === "eth_blockNumber" ? numberToHex(head)
      : method === "eth_getBlockByNumber" ? { number: numberToHex(safe), timestamp: "0x0" }
      : method === "eth_getLogs" ? await fetchLogs(params, request.url) : [];
    return Response.json({ jsonrpc: "2.0", id, result });
  });
}

function scanContext(cursor: { nextBlock: bigint }) {
  return {
    runMutation: async (ref: Ref, input: unknown) => {
      const args = input as { fromBlock: bigint; advanceToBlock?: bigint };
      switch (getFunctionName(ref)) {
        case "clientLedger:allowDepositCheck":
          return undefined;
        case "clientLedger:getNextBlock":
          return cursor.nextBlock;
        case "clientLedger:recordDepositBatch":
          if (cursor.nextBlock === args.fromBlock && args.advanceToBlock !== undefined) {
            cursor.nextBlock = args.advanceToBlock + 1n;
          }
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

test("the deposit scan stops at Celo's safe block, not at the unsafe head", async (t) => {
  configure(t);
  mockRpc(t, 3_000n, () => [], 2_900n);
  const cursor = { nextBlock: 2_500n };

  const result = await callAction<Record<string, never>, ScanResult>(scanCron, scanContext(cursor), {});

  assert.deepEqual(result, { scannedThroughBlock: 2900, caughtUp: true, blocksBehind: 0 });
  assert.equal(cursor.nextBlock, 2_901n);
});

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

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Filter = (row: Row) => boolean;

function depositStore() {
  const rows = new Map<string, Row[]>();
  let count = 0;
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    insert: (table: string, args: object, id = `${table}-${++count}`) => {
      rows.set(table, [...stored(table), { ...args, _id: id, _creationTime: Date.now() + count }]);
      return id;
    },
    patch: async (table: string, id: string, patch: object) => {
      rows.set(table, stored(table).map((entry) => entry._id === id ? { ...entry, ...patch } : entry));
    },
    query(table: string) {
      const filters: Filter[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((entry) => entry[field] === value); return range; },
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        unique: async () => {
          const result = stored(table).filter((entry) => filters.every((filter) => filter(entry)));
          assert.ok(result.length <= 1, `Duplicate result in ${table}`);
          return result[0] ?? null;
        },
      };
      return query;
    },
  };
  const ctx = {
    db,
    scheduler: { runAfter: async () => undefined },
  } as unknown as MutationCtx;
  return { ctx, db, all: (table: string) => stored(table) };
}

function callMutation<Args, Result>(definition: unknown, ctx: MutationCtx, args: Args) {
  const registered = definition as { _handler(context: MutationCtx, input: Args): Promise<Result> };
  return registered._handler(ctx, args);
}

function overlappingScanContext(mutationCtx: MutationCtx) {
  let cursorReads = 0;
  let mutations = 0;
  let releaseReads!: () => void;
  let releaseFirstMutation!: () => void;
  const bothRead = new Promise<void>((resolve) => { releaseReads = resolve; });
  const firstMutationDone = new Promise<void>((resolve) => { releaseFirstMutation = resolve; });
  const ctx = {
    runMutation: async (ref: Ref, input: unknown) => {
      switch (getFunctionName(ref)) {
        case "clientLedger:getNextBlock":
          cursorReads++;
          if (cursorReads === 2) releaseReads();
          await bothRead;
          return 50n;
        case "clientLedger:recordDepositBatch": {
          const result = await callMutation(recordDepositBatch, mutationCtx, input);
          mutations++;
          if (mutations === 1) releaseFirstMutation();
          return result;
        }
        default:
          throw new Error(`Unexpected mutation ${getFunctionName(ref)}`);
      }
    },
  } as unknown as ActionCtx;
  return { ctx, firstMutationDone };
}

function recordingScanContext(mutationCtx: MutationCtx) {
  return {
    runMutation: async (ref: Ref, input: unknown) => {
      switch (getFunctionName(ref)) {
        case "clientLedger:getNextBlock":
          return 50n;
        case "clientLedger:recordDepositBatch":
          return callMutation(recordDepositBatch, mutationCtx, input);
        default:
          throw new Error(`Unexpected mutation ${getFunctionName(ref)}`);
      }
    },
  } as unknown as ActionCtx;
}

const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const sender = "0x1111111111111111111111111111111111111111" as const;

function transferLog(txHash: `0x${string}`, logIndex: number, blockNumber: number, amountUnits = 1_200_000) {
  return {
    address: CELO_CONTRACTS.USDT,
    topics: encodeEventTopics({ abi: [transferEvent], eventName: "Transfer", args: { from: sender, to: treasury } }),
    data: numberToHex(amountUnits, { size: 32 }),
    logIndex: numberToHex(logIndex),
    blockNumber: numberToHex(blockNumber),
    transactionIndex: "0x0",
    transactionHash: txHash,
    blockHash: txHash,
    removed: false,
  };
}

test("interleaved scans keep unique transfers idempotently and advance the cursor once", async (t) => {
  configure(t);
  const store = depositStore();
  store.db.insert("depositCursors", { treasury, nextBlock: 50n }, "cursor");
  const overlap = overlappingScanContext(store.ctx);
  const firstHash = `0x${"a".repeat(64)}` as `0x${string}`;
  const secondHash = `0x${"b".repeat(64)}` as `0x${string}`;
  const firstLog = transferLog(firstHash, 0, 60);
  const secondLog = transferLog(secondHash, 1, 61);
  let logCalls = 0;
  mockRpc(t, 123n, async () => {
    logCalls++;
    if (logCalls === 1) return [firstLog];
    await overlap.firstMutationDone;
    return [firstLog, secondLog];
  });

  const [first, second] = await Promise.all([
    callAction<Record<string, never>, ScanResult>(scanCron, overlap.ctx, {}),
    callAction<Record<string, never>, ScanResult>(scanCron, overlap.ctx, {}),
  ]);

  assert.deepEqual(first, { scannedThroughBlock: 99, caughtUp: true, blocksBehind: 0 });
  assert.deepEqual(second, { scannedThroughBlock: 99, caughtUp: true, blocksBehind: 0 });
  assert.equal(store.all("depositCursors")[0].nextBlock, 100n);
  const keys = store.all("treasuryTransfers").map((row) => `${String(row.txHash)}:${String(row.logIndex)}`).sort();
  assert.deepEqual(keys, [`${firstHash}:0`, `${secondHash}:1`].sort());
});

test("zero and dust transfers are ignored without blocking cursor advancement", async (t) => {
  configure(t);
  const store = depositStore();
  store.db.insert("depositCursors", { treasury, nextBlock: 50n }, "cursor");
  const zeroHash = `0x${"c".repeat(64)}` as `0x${string}`;
  const dustHash = `0x${"d".repeat(64)}` as `0x${string}`;
  const minimumHash = `0x${"e".repeat(64)}` as `0x${string}`;
  const depositHash = `0x${"f".repeat(64)}` as `0x${string}`;
  mockRpc(t, 123n, () => [
    transferLog(zeroHash, 0, 60, 0),
    transferLog(dustHash, 1, 61, 9_999),
    transferLog(minimumHash, 2, 62, 10_000),
    transferLog(depositHash, 3, 63, 1_200_000),
  ]);

  const result = await callAction<Record<string, never>, ScanResult>(scanCron, recordingScanContext(store.ctx), {});

  assert.deepEqual(result, { scannedThroughBlock: 99, caughtUp: true, blocksBehind: 0 });
  assert.equal(store.all("depositCursors")[0].nextBlock, 100n);
  const keys = store.all("treasuryTransfers").map((row) => `${String(row.txHash)}:${String(row.logIndex)}`).sort();
  assert.deepEqual(keys, [`${minimumHash}:2`, `${depositHash}:3`].sort());
});

test("a matching verification RPC allows deposit ingestion", async (t) => {
  configure(t, verifyRpcUrl);
  const store = depositStore();
  store.db.insert("depositCursors", { treasury, nextBlock: 50n }, "cursor");
  const firstHash = `0x${"1".repeat(64)}` as `0x${string}`;
  const secondHash = `0x${"2".repeat(64)}` as `0x${string}`;
  const firstLog = transferLog(firstHash, 0, 60);
  const secondLog = transferLog(secondHash, 1, 61);
  mockRpc(t, 123n, (_params, url) => url.includes("verify-rpc.example")
    ? [secondLog, firstLog]
    : [firstLog, secondLog]);

  const result = await callAction<Record<string, never>, ScanResult>(scanCron, recordingScanContext(store.ctx), {});

  assert.deepEqual(result, { scannedThroughBlock: 99, caughtUp: true, blocksBehind: 0 });
  assert.equal(store.all("depositCursors")[0].nextBlock, 100n);
  const keys = store.all("treasuryTransfers").map((row) => `${String(row.txHash)}:${String(row.logIndex)}`).sort();
  assert.deepEqual(keys, [`${firstHash}:0`, `${secondHash}:1`].sort());
});

test("a mismatched verification RPC records nothing and leaves the cursor unchanged", async (t) => {
  configure(t, verifyRpcUrl);
  const store = depositStore();
  store.db.insert("depositCursors", { treasury, nextBlock: 50n }, "cursor");
  const firstHash = `0x${"3".repeat(64)}` as `0x${string}`;
  const firstLog = transferLog(firstHash, 0, 60);
  mockRpc(t, 123n, (_params, url) => url.includes("verify-rpc.example") ? [] : [firstLog]);

  await assert.rejects(
    callAction<Record<string, never>, ScanResult>(scanCron, recordingScanContext(store.ctx), {}),
    /inconsistent logs/,
  );

  assert.equal(store.all("treasuryTransfers").length, 0);
  assert.equal(store.all("depositCursors")[0].nextBlock, 50n);
});

test("a verification RPC error records nothing and leaves the cursor unchanged", async (t) => {
  configure(t, verifyRpcUrl);
  const store = depositStore();
  store.db.insert("depositCursors", { treasury, nextBlock: 50n }, "cursor");
  const firstHash = `0x${"4".repeat(64)}` as `0x${string}`;
  const firstLog = transferLog(firstHash, 0, 60);
  mockRpc(t, 123n, (_params, url) => {
    if (url.includes("verify-rpc.example")) throw new Error("verification endpoint unavailable");
    return [firstLog];
  });

  await assert.rejects(
    callAction<Record<string, never>, ScanResult>(scanCron, recordingScanContext(store.ctx), {}),
    /verification endpoint unavailable|fetch failed/,
  );

  assert.equal(store.all("treasuryTransfers").length, 0);
  assert.equal(store.all("depositCursors")[0].nextBlock, 50n);
});
