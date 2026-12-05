import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionReference } from "convex/server";
import { numberToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { verifyWalletLink } from "../convex/celoDeposits";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../convex/_generated/server";
import { finishLink, getChallenge, requestChallenge } from "../convex/walletLinks";

const treasury = "0x8888888888888888888888888888888888888888";
const owner = "owner" as Id<"users">;
const other = "other" as Id<"users">;
const signer = privateKeyToAccount(`0x${"1".repeat(64)}`);

type Ref = FunctionReference<"query" | "mutation" | "action", "public" | "internal">;
type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Challenge = { nonce: string; expiresAt: number; message: string };

function setEnv(t: TestContext, key: string, value: string | undefined) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function configure(t: TestContext) {
  setEnv(t, "CLIENT_DEPOSIT_ADDRESS", treasury);
  setEnv(t, "ALTANA_WALLET_ADDRESS", "0x7777777777777777777777777777777777777777");
  setEnv(t, "FIREBASE_PROJECT_ID", "ledger-test");
  setEnv(t, "CELO_DEPOSIT_START_BLOCK", undefined);
}

function mockRpc(t: TestContext, head: bigint) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { id, method } = await new Request(input, init).json();
    const result = method === "eth_chainId" ? "0xa4ec" : method === "eth_blockNumber" ? numberToHex(head)
      : method === "eth_getBlockByNumber" ? { number: numberToHex(head), timestamp: "0x0" } : [];
    return Response.json({ jsonrpc: "2.0", id, result });
  });
}

function callHandler<Context, Args, Result>(definition: unknown, ctx: Context, args: Args) {
  const registered = definition as { _handler(context: Context, input: Args): Promise<Result> };
  return registered._handler(ctx, args);
}

function fixture() {
  const rows = new Map<string, Row[]>();
  let count = 0;
  let viewer = owner;
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    insert: (table: string, args: object, id = `${table}-${++count}`) => {
      rows.set(table, [...stored(table), { ...args, _id: id, _creationTime: Date.now() + count }]);
      return id;
    },
    patch: async (table: string, id: string, patch: object) => {
      rows.set(table, stored(table).map((entry) => entry._id === id ? { ...entry, ...patch } : entry));
    },
    delete: async (table: string, id: string) => rows.set(table, stored(table).filter((entry) => entry._id !== id)),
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
    auth: {
      getUserIdentity: async () => ({
        issuer: "https://securetoken.google.com/ledger-test",
        tokenIdentifier: viewer,
      }),
    },
  } as unknown as MutationCtx;
  const actionCtx = {
    runQuery: async (ref: Ref, input: unknown) => {
      if (getFunctionName(ref) === "walletLinks:getChallenge") {
        return callHandler<QueryCtx, unknown, unknown>(getChallenge, ctx, input);
      }
      throw new Error(`Unexpected query ${getFunctionName(ref)}`);
    },
    runMutation: async (ref: Ref, input: unknown) => {
      if (getFunctionName(ref) === "walletLinks:finishLink") {
        return callHandler<MutationCtx, unknown, unknown>(finishLink, ctx, input);
      }
      throw new Error(`Unexpected mutation ${getFunctionName(ref)}`);
    },
  } as unknown as ActionCtx;

  db.insert("users", { tokenIdentifier: owner }, owner);
  db.insert("users", { tokenIdentifier: other }, other);
  return {
    ctx, actionCtx, db,
    as: (user: Id<"users">) => { viewer = user; },
    all: (table: string) => stored(table),
  };
}

test("a wallet already linked elsewhere still gets a challenge and is rejected only after signing", async (t) => {
  configure(t);
  mockRpc(t, 100n);
  const f = fixture();

  const challenge = await callHandler<MutationCtx, { address: string }, Challenge>(
    requestChallenge, f.ctx, { address: signer.address },
  );
  const signature = await signer.signMessage({ message: challenge.message });
  const linked = await callHandler<ActionCtx, { nonce: string; signature: string }, { address: string }>(
    verifyWalletLink, f.actionCtx, { nonce: challenge.nonce, signature },
  );
  assert.deepEqual(linked, { address: signer.address.toLowerCase() });
  assert.equal(f.all("verifiedWallets").length, 1);

  f.as(other);
  const competing = await callHandler<MutationCtx, { address: string }, Challenge>(
    requestChallenge, f.ctx, { address: signer.address },
  );
  assert.ok(competing.nonce);
  assert.ok(competing.message.includes(signer.address.toLowerCase()));
  const competingSignature = await signer.signMessage({ message: competing.message });
  await assert.rejects(
    callHandler<ActionCtx, { nonce: string; signature: string }, { address: string }>(
      verifyWalletLink, f.actionCtx, { nonce: competing.nonce, signature: competingSignature },
    ),
    /already linked/,
  );
  assert.equal(f.all("verifiedWallets").length, 1);
});

test("challenge creation still rejects a different wallet for the caller's own linked account", async (t) => {
  configure(t);
  const f = fixture();
  f.db.insert("verifiedWallets", {
    ownerId: owner, address: signer.address.toLowerCase(), linkedAfterBlock: 50n,
  });

  await assert.rejects(
    callHandler<MutationCtx, { address: string }, Challenge>(
      requestChallenge, f.ctx, { address: "0x2222222222222222222222222222222222222222" },
    ),
    /already has a linked wallet/,
  );
});
