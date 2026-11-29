import assert from "node:assert/strict";
import { test } from "node:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import {
  encodeAbiParameters, encodeEventTopics, encodeFunctionData, numberToHex, parseAbiItem, parseAbiParameters,
  type Address, type TransactionReceipt,
} from "viem";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import { defaultWalletPolicy, WEEK_MS } from "../convex/lib/policy";
import { settle } from "../convex/payoutSettlement";
import { CELO_CONTRACTS, CORRIDOR_TOKENS } from "../src/lib/celo-config";
import { verifySettlementReceipt } from "../src/lib/settlement";
import {
  meetsPreviewPayoutMinimum, TEXTILE_QUOTE_TOO_LOW, TEXTILE_REACTOR_ABI, TextileQuoteTooLowError, validateFirmQuote,
} from "../src/lib/textile-fx";
import {
  expireAttempt, finishFailed, finishPaid, getForSettlement, listPaidProofs, markLegacyUnscheduled, recordRelayResult, retry, startAttempt, startSend,
} from "../convex/payouts";

const now = Date.now();
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const payoutId = "payout" as Id<"payouts">;
const attempt = { payoutId, attempt: 1 };
const txHash = `0x${"a".repeat(64)}`;

function callHandler<Ref extends FunctionReference<"query" | "mutation" | "action", "public" | "internal">>(
  _reference: Ref, definition: unknown, ctx: MutationCtx | ActionCtx, args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  const registered = definition as {
    _handler(context: typeof ctx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
  };
  return registered._handler(ctx, args);
}

function fixture(initial: Partial<Doc<"payouts">> = {}) {
  const row: Doc<"payouts"> = {
    _id: payoutId, _creationTime: now, taskId, ownerId, submissionId: "submission" as Id<"submissions">,
    recipientWallet: "0x2222222222222222222222222222222222222222",
    corridor: "wBRL", rewardUsdt: 1.5, status: "settling", attempt: 1, createdAt: now, updatedAt: now,
    ...initial,
  };
  const task = {
    _id: taskId, ownerId, title: "Checkout", rewardUsdt: row.rewardUsdt,
    status: "in_review", updatedAt: now, rewardReserved: true,
  } satisfies Partial<Doc<"tasks">>;
  const balance: Doc<"clientBalances"> = {
    _id: "balance" as Id<"clientBalances">, _creationTime: now,
    ownerId, availableUnits: 0n, reservedUnits: 1_500_000n, spentUnits: 0n,
  };
  const policy: Doc<"walletPolicies"> = {
    ...defaultWalletPolicy(ownerId, now), weeklyCapUsdt: 4,
    _id: "policy" as Id<"walletPolicies">, _creationTime: now,
  };
  const payouts = [row];
  const jobs: { delay: number; name: string; args: typeof attempt }[] = [];
  type Range = {
    eq<Field extends keyof Doc<"payouts">>(field: Field, value: Doc<"payouts">[Field]): Range;
    gte(field: "updatedAt", value: number): Range;
  };
  const ctx = {
    auth: {
      getUserIdentity: async () => ({
        issuer: `https://securetoken.google.com/${process.env.FIREBASE_PROJECT_ID}`,
        tokenIdentifier: "owner-token",
      }),
    },
    db: {
      get: async (table: string) => table === "payouts" ? row : task,
      patch: async (table: string, _id: string, patch: object) => {
        Object.assign(table === "payouts" ? row : table === "clientBalances" ? balance : task, patch);
      },
      insert: async (table: string) => assert.equal(table, "ledgerEntries"),
      query: (table: string) => ({
        withIndex(_index: string, apply: (range: Range) => unknown) {
          if (table === "clientBalances") return { unique: async () => balance };
          if (table !== "payouts") return { unique: async () => table === "walletPolicies" ? policy : { _id: ownerId } };
          let matching = payouts;
          const range: Range = {
            eq(field, value) {
              matching = matching.filter((payout) => payout[field] === value);
              return range;
            },
            gte(field, value) {
              matching = matching.filter((payout) => payout[field] >= value);
              return range;
            },
          };
          apply(range);
          return {
            collect: async () => matching,
            order: () => ({ take: async (limit: number) => matching.slice(0, limit) }),
          };
        },
      }),
    },
    scheduler: {
      runAfter: async (delay: number, ref: Parameters<typeof getFunctionName>[0], args: typeof attempt) => {
        const name = getFunctionName(ref);
        if (name !== "telegramSender:send") jobs.push({ delay, name, args });
      },
    },
  } as unknown as MutationCtx;
  return { ctx, row, task, policy, payouts, jobs, balance };
}

test("firm quotes cannot fall below the corridor floor or the preview shown to the tester", () => {
  const treasury = "0x1111111111111111111111111111111111111111" as Address;
  const maker = "0x3333333333333333333333333333333333333333" as Address;
  const orderAbi = parseAbiParameters(
    "((address reactor, address swapper, uint256 nonce, uint256 deadline, address validationContract, bytes validationData) info, (address token, uint256 amount, uint256 maxAmount) input, (address token, uint256 amount, address recipient)[] outputs) order",
  );
  const validatorAbi = parseAbiParameters("address[] fillers, uint256 exclusiveUntil");
  const now = Date.now();
  const deadline = BigInt(Math.floor(now / 1_000) + 60);
  const info = {
    reactor: CELO_CONTRACTS.TEXTILE_REACTOR,
    swapper: maker,
    nonce: 1n,
    deadline,
    validationContract: CELO_CONTRACTS.TEXTILE_PREFERRED_FILLER,
    validationData: encodeAbiParameters(validatorAbi, [[treasury], deadline]),
  };
  const input = { token: CORRIDOR_TOKENS.IDRX.address, amount: 1n, maxAmount: 1n };
  const encodedOrder = encodeAbiParameters(orderAbi, [{
    info,
    input,
    outputs: [{ token: CELO_CONTRACTS.USDT, amount: 1_199_761n, recipient: maker }],
  }]);
  const data = encodeFunctionData({
    abi: TEXTILE_REACTOR_ABI,
    functionName: "executeBatch",
    args: [[{ order: encodedOrder, sig: "0x1234" }]],
  });
  const response = {
    data: {
      status: "quoted",
      rfqId: "rfq_dust",
      quote: {
        taker: treasury,
        reactor: CELO_CONTRACTS.TEXTILE_REACTOR,
        sellAmount: "1200000",
        takerPays: "1200000",
        buyAmount: "1",
        feeAmount: "239",
        expiresAt: new Date(now + 30_000).toISOString(),
        orderDeadline: new Date(Number(deadline) * 1_000).toISOString(),
      },
      transactions: { swap: { chainId: 42220, data, to: CELO_CONTRACTS.TEXTILE_REACTOR, value: "0" } },
    },
  };

  assert.throws(
    () => validateFirmQuote(response, { corridor: "IDRX", sellAmountRaw: 1_200_000n, taker: treasury, maxTakerPaysRaw: 1_200_000n }),
    (error: unknown) => error instanceof TextileQuoteTooLowError && error.message === TEXTILE_QUOTE_TOO_LOW,
  );
  assert.equal(meetsPreviewPayoutMinimum("wBRL", 8, "7600000000000000000"), true);
  assert.equal(meetsPreviewPayoutMinimum("wBRL", 8, "7599999999999999999"), false);
});

test("receipt accounting includes the USDT relay fee that left the treasury", () => {
  const treasury = "0x1111111111111111111111111111111111111111" as Address;
  const recipient = "0x2222222222222222222222222222222222222222" as Address;
  const maker = "0x3333333333333333333333333333333333333333" as Address;
  const relay = "0x4444444444444444444444444444444444444444" as Address;
  const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const transferLog = (address: Address, from: Address, to: Address, value: bigint) => ({
    address,
    topics: encodeEventTopics({ abi: [transferEvent], eventName: "Transfer", args: { from, to } }),
    data: numberToHex(value, { size: 32 }),
  });
  const buyAmountRaw = 7_500_000_000_000_000_000n;
  const receipt = {
    status: "success",
    transactionHash: txHash,
    logs: [
      transferLog(CORRIDOR_TOKENS.wBRL.address, treasury, recipient, buyAmountRaw),
      transferLog(CELO_CONTRACTS.USDT, treasury, maker, 1_400_000n),
      transferLog(CELO_CONTRACTS.USDT, treasury, relay, 200_000n),
      transferLog(CELO_CONTRACTS.USDT, maker, relay, 999_999n),
    ],
  } as unknown as TransactionReceipt;

  const result = verifySettlementReceipt({
    receipt,
    quote: { taker: treasury, buyAmountRaw: buyAmountRaw.toString(), takerPaysRaw: "1400000" },
    corridor: "wBRL",
    recipient,
  });
  assert.equal(result.spentUsdt, "1.4");
  assert.equal(result.relayFeeUsdt, "0.2");
  assert.equal(result.relayFeeRaw, 200_000n);
});

test("only one invocation claims an attempt and crosses the send boundary", async () => {
  const { ctx, row, task, balance } = fixture();
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), true);
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), false);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), true);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), false);
  assert.ok(row.sendStartedAt);
  await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, { ...attempt, callsId: "bundle", txHash });
  await callHandler(internal.payouts.finishPaid, finishPaid, ctx, {
    ...attempt, txHash, localAmount: 7.5, spentUsdt: 1.5, relayFeeUsdt: 0.2, fxRate: 5, attributionTagVerified: true,
  });
  assert.equal(row.status, "paid");
  assert.equal(row.txHash, txHash);
  assert.equal(task.status, "paid");
  assert.equal(balance.reservedUnits, 0n);
  assert.equal(balance.spentUnits, 1_500_000n);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), false);

  const [proof] = await callHandler(api.payouts.listPaidProofs, listPaidProofs, ctx, {});
  assert.deepEqual(proof, {
    txHash, corridor: "wBRL", rewardUsdt: 1.5, spentUsdt: 1.5, relayFeeUsdt: 0.2, localAmount: 7.5,
    attributionTagVerified: true, settledAt: row.updatedAt,
  });
});

test("a missing treasury configuration fails before send and the owner can retry", async (t) => {
  const previousProject = process.env.FIREBASE_PROJECT_ID;
  const previousTreasury = process.env.ALTANA_WALLET_ADDRESS;
  process.env.FIREBASE_PROJECT_ID = "payout-test";
  delete process.env.ALTANA_WALLET_ADDRESS;
  t.after(() => {
    if (previousProject === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previousProject;
    if (previousTreasury !== undefined) process.env.ALTANA_WALLET_ADDRESS = previousTreasury;
  });

  const { ctx, row, jobs } = fixture();
  const actionCtx = {
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: typeof attempt & { reason: string }) => {
      switch (getFunctionName(ref)) {
        case "payouts:startAttempt": return callHandler(internal.payouts.startAttempt, startAttempt, ctx, args);
        case "payouts:finishFailed": return callHandler(internal.payouts.finishFailed, finishFailed, ctx, args);
        default: assert.fail("No send or relay write is expected.");
      }
    },
    runQuery: () => callHandler(internal.payouts.getForSettlement, getForSettlement, ctx, attempt),
  } as unknown as ActionCtx;
  await callHandler(internal.payoutSettlement.settle, settle, actionCtx, attempt);
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /treasury wallet is missing/);
  assert.equal(row.sendStartedAt, undefined);

  await callHandler(api.payouts.retry, retry, ctx, { payoutId });
  assert.equal(row.status, "settling");
  assert.equal(row.failureReason, undefined);
  assert.deepEqual(jobs.map(({ name, args }) => [name, args.attempt]), [
    ["payoutSettlement:settle", 2], ["payouts:expireAttempt", 2],
  ]);
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, attempt);
  assert.equal(row.status, "settling");
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), false);
});

test("an interrupted send fails closed with the known relay identifiers", async (t) => {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "payout-test";
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
  const { ctx, row, jobs } = fixture({ attemptStartedAt: now - 13 * 60_000 });
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), true);
  await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, { ...attempt, callsId: "bundle", txHash });
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, attempt);
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /Check it manually/);
  assert.equal(row.callsId, "bundle");
  assert.equal(row.txHash, txHash);
  await assert.rejects(callHandler(api.payouts.retry, retry, ctx, { payoutId }), /Check it manually/);
  assert.equal(jobs.length, 0);
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), false);
});

test("retry checks current policy and weekly cap, counting settling and recent paid rows", async (t) => {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "payout-test";
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
  const { ctx, row, policy, payouts, jobs } = fixture({ status: "failed" });
  payouts.push(
    { ...row, status: "settling", updatedAt: now - 2 * WEEK_MS, rewardUsdt: 1.25 },
    { ...row, status: "paid", rewardUsdt: 1.5 },
    { ...row, status: "failed", rewardUsdt: 2 },
  );
  await assert.rejects(callHandler(api.payouts.retry, retry, ctx, { payoutId }), /weekly cap/);
  assert.equal(row.status, "failed");
  assert.equal(jobs.length, 0);

  policy.weeklyCapUsdt = 4.25;
  policy.paused = true;
  await assert.rejects(callHandler(api.payouts.retry, retry, ctx, { payoutId }), /spending is paused/);
  policy.paused = false;
  await callHandler(api.payouts.retry, retry, ctx, { payoutId });
  assert.equal(row.status, "settling");
  assert.equal(jobs.length, 2);
});

test("a lost relay response after the send marker still requires manual review", async () => {
  const { ctx, row, jobs } = fixture({ attemptStartedAt: now - 13 * 60_000 });
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), true);
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, attempt);
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /Check it manually/);
  assert.equal(row.callsId, undefined);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, attempt), false);
  assert.equal(jobs.length, 0);
});

test("the legacy migration releases an unscheduled payout without sending funds", async () => {
  const { ctx, row, jobs } = fixture({ attempt: undefined });
  await callHandler(internal.payouts.markLegacyUnscheduled, markLegacyUnscheduled, ctx, { payoutId });
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /created before automatic settlement/);
  assert.equal(row.sendStartedAt, undefined);
  assert.equal(jobs.length, 0);
});
