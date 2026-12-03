import assert from "node:assert/strict";
import { test } from "node:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import {
  encodeAbiParameters, encodeEventTopics, encodeFunctionData, numberToHex, parseAbiItem, parseAbiParameters,
  TransactionReceiptNotFoundError,
  type Address, type TransactionReceipt,
} from "viem";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import { defaultWalletPolicy, WEEK_MS } from "../convex/lib/policy";
import { reconcile, settle } from "../convex/payoutSettlement";
import { checkPayoutOnChain, previewPayoutMinimumFailure, signedSettlementDeadlineMs } from "../src/lib/altana-policy";
import { CELO_CONTRACTS, CORRIDOR_TOKENS } from "../src/lib/celo-config";
import { verifySettlementReceipt } from "../src/lib/settlement";
import {
  assertTextileQuoteFresh, meetsPreviewPayoutMinimum, TEXTILE_MIN_EXECUTION_BUFFER_MS, TEXTILE_QUOTE_TOO_LOW,
  TEXTILE_REACTOR_ABI, TextileQuoteTooLowError, validateFirmQuote,
} from "../src/lib/textile-fx";
import {
  cancelFailed, expireAttempt, finishFailed, finishPaid, finishQuoteExpiredBeforeBroadcast, getForReconciliation,
  getForSettlement, listPaidProofs, markLegacyUnscheduled, markReconciledUnsent, MAX_SETTLEMENT_QUEUE_STEPS,
  reconcileRetryDelay, recordRelayResult, retry, SETTLEMENT_QUEUE_DELAY_MS, startAttempt, startSend,
} from "../convex/payouts";
import { reviewByOwner } from "../convex/submissions";

const now = Date.now();
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const payoutId = "payout" as Id<"payouts">;
const attempt = { payoutId, attempt: 1 };
const txHash = `0x${"a".repeat(64)}` as const;
const treasuryAddress = "0x1111111111111111111111111111111111111111" as Address;
const recipientAddress = "0x2222222222222222222222222222222222222222" as Address;
const makerAddress = "0x3333333333333333333333333333333333333333" as Address;
const relayAddress = "0x4444444444444444444444444444444444444444" as Address;
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const sendDetails = {
  firmBuyAmountRaw: "7500000000000000000",
  firmTakerPaysRaw: "1400000",
  textileOrderDeadlineMs: now + 60_000,
  sendBlockNumber: 100,
  sendTreasury: treasuryAddress,
};
const send = { ...attempt, ...sendDetails };

type JobArgs = { payoutId?: Id<"payouts">; attempt?: number; step?: number };

function transferLog(address: Address, from: Address, to: Address, value: bigint) {
  return {
    address,
    topics: encodeEventTopics({ abi: [transferEvent], eventName: "Transfer", args: { from, to } }),
    data: numberToHex(value, { size: 32 }),
  };
}

function successfulReceipt(logs: ReturnType<typeof transferLog>[], hash = txHash) {
  return { status: "success", transactionHash: hash, logs, blockNumber: 150n } as unknown as TransactionReceipt;
}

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
  const tasks = [task];
  const jobs: { delay: number; name: string; args: JobArgs }[] = [];
  type Range = {
    eq<Field extends keyof Doc<"payouts">>(field: Field, value: Doc<"payouts">[Field]): Range;
    gte(field: "updatedAt", value: number): Range;
    gt(field: "sendStartedAt" | "callsId" | "txHash", value: "" | undefined): Range;
  };
  const ctx = {
    auth: {
      getUserIdentity: async () => ({
        issuer: `https://securetoken.google.com/${process.env.FIREBASE_PROJECT_ID}`,
        tokenIdentifier: "owner-token",
      }),
    },
    db: {
      get: async (table: string, id?: string) => table === "payouts"
        ? payouts.find((payout) => payout._id === id) ?? row
        : table === "tasks" ? tasks.find((entry) => entry._id === id) : task,
      patch: async (table: string, id: string, patch: object) => {
        const target = table === "payouts"
          ? payouts.find((payout) => payout._id === id)
          : table === "clientBalances" ? balance : table === "tasks" ? tasks.find((entry) => entry._id === id) : task;
        if (target) Object.assign(target, patch);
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
            gt(field, value) {
              matching = matching.filter((payout) => payout[field] !== undefined && payout[field] !== value);
              return range;
            },
          };
          apply(range);
          return {
            collect: async () => matching,
            first: async () => matching[0] ?? null,
            order: (direction: "asc" | "desc") => {
              const ordered = [...matching].sort((a, b) =>
                direction === "desc" ? b.updatedAt - a.updatedAt : a.updatedAt - b.updatedAt,
              );
              return { take: async (limit: number) => ordered.slice(0, limit), collect: async () => ordered };
            },
          };
        },
      }),
    },
    scheduler: {
      runAfter: async (delay: number, ref: Parameters<typeof getFunctionName>[0], args: JobArgs) => {
        const name = getFunctionName(ref);
        if (name !== "telegramSender:send") jobs.push({ delay, name, args });
      },
    },
  } as unknown as MutationCtx;
  return { ctx, row, task, policy, payouts, tasks, jobs, balance };
}

function cancellationFixture(initial: Partial<Doc<"payouts">> = {}) {
  type Row = { _id: string; [key: string]: any };
  const claimId = "claim" as Id<"claims">;
  const testerId = "tester" as Id<"users">;
  const submissionId = "submission" as Id<"submissions">;
  const testerStats = { videosSent: 1, videosApproved: 1, totalEarnedUnits: 0, pendingUnits: 1_500_000 };
  const payout: Doc<"payouts"> = {
    _id: payoutId, _creationTime: now, taskId, ownerId, submissionId, testerId,
    recipientWallet: recipientAddress, corridor: "wBRL", rewardUsdt: 1.5, status: "failed", attempt: 1,
    failureReason: "The recipient wallet address is invalid.", createdAt: now, updatedAt: now,
    ...initial,
  };
  const submission = {
    _id: submissionId, taskId, claimId, testerId, verdictStatus: "needs_review",
    reviewDecision: "approved", reviewNote: "Looks good", automaticPayoutBlockedReason: undefined,
  };
  const task = {
    _id: taskId, ownerId, title: "Checkout", rewardUsdt: payout.rewardUsdt, status: "in_review", activeClaimId: claimId,
    rewardReserved: true, visibility: "private", linkSecret: "secret", expiresAt: now + 60_000, updatedAt: now,
  };
  const balance = { _id: "balance", ownerId, availableUnits: 0n, reservedUnits: 1_500_000n, spentUnits: 0n };
  const tester = { _id: testerId, tokenIdentifier: "tester-token", testerStats };
  const rows: Record<string, Row[]> = {
    payouts: [payout as unknown as Row],
    submissions: [submission as unknown as Row],
    tasks: [task as unknown as Row],
    users: [
      { _id: ownerId, tokenIdentifier: "owner-token" },
      tester as unknown as Row,
    ],
    clientBalances: [balance as unknown as Row],
    ledgerEntries: [],
  };
  const deleted: string[] = [];
  const tableRows = (table: string) => rows[table] ?? [];
  const ctx = {
    auth: {
      getUserIdentity: async () => ({
        issuer: `https://securetoken.google.com/${process.env.FIREBASE_PROJECT_ID}`,
        tokenIdentifier: "owner-token",
      }),
    },
    db: {
      get: async (table: string, id?: string) => tableRows(table).find((row) => row._id === id) ?? null,
      patch: async (table: string, id: string, patch: object) => {
        const target = tableRows(table).find((row) => row._id === id);
        if (target) Object.assign(target, patch);
      },
      delete: async (table: string, id: string) => {
        const rowsInTable = tableRows(table);
        const index = rowsInTable.findIndex((row) => row._id === id);
        if (index >= 0) {
          rowsInTable.splice(index, 1);
          deleted.push(id);
        }
      },
      insert: async (table: string, value: Row) => {
        tableRows(table).push(value);
        return value._id;
      },
      query: (table: string) => ({
        withIndex(_index: string, apply: (range: {
          eq(field: string, value: unknown): unknown;
          gte(field: string, value: number): unknown;
          gt(field: string, value: "" | undefined): unknown;
        }) => unknown) {
          let matching = tableRows(table).slice();
          const range = {
            eq(field: string, value: unknown) {
              matching = matching.filter((row) => row[field] === value);
              return range;
            },
            gte(field: string, value: number) {
              matching = matching.filter((row) => Number(row[field]) >= value);
              return range;
            },
            gt(field: string, value: "" | undefined) {
              matching = matching.filter((row) => row[field] !== undefined && row[field] !== value);
              return range;
            },
          };
          apply(range);
          return {
            unique: async () => matching[0] ?? null,
            collect: async () => matching,
          };
        },
      }),
    },
    scheduler: { runAfter: async () => undefined },
  } as unknown as MutationCtx;
  return { ctx, payout, submission, task, tester, balance, rows, deleted };
}

function useFirebaseProject(t: { after(callback: () => void): void }) {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "payout-test";
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
}

test("cancelFailed returns a failed pre-send payout to review without moving the reserve", async (t) => {
  useFirebaseProject(t);
  const { ctx, payout, submission, task, tester, balance, rows, deleted } = cancellationFixture();
  await callHandler(api.payouts.cancelFailed, cancelFailed, ctx, { payoutId });

  assert.deepEqual(deleted, [payoutId]);
  assert.equal(rows.payouts.length, 0);
  assert.equal(submission.reviewDecision, undefined);
  assert.equal(submission.reviewNote, undefined);
  assert.equal(submission.automaticPayoutBlockedReason, undefined);
  assert.equal(submission.claimId, task.activeClaimId);
  assert.equal(task.status, "in_review");
  assert.equal(tester.testerStats.videosApproved, 0);
  assert.equal(tester.testerStats.pendingUnits, 1_500_000);
  assert.equal(balance.reservedUnits, 1_500_000n);
  assert.equal(rows.ledgerEntries.length, 0);
  assert.equal(payout.status, "failed");

  await callHandler(api.submissions.reviewByOwner, reviewByOwner, ctx, {
    submissionId: submission._id, decision: "reject", reviewNote: "Not usable",
  });
  assert.equal(submission.reviewDecision, "rejected");
  assert.equal(task.status, "open");
  assert.equal(tester.testerStats.pendingUnits, 0);
});

test("cancelFailed refuses a payout that may have been sent", async (t) => {
  useFirebaseProject(t);
  const { ctx, submission, tester, rows, deleted } = cancellationFixture({ sendStartedAt: now - 1_000 });
  await assert.rejects(callHandler(api.payouts.cancelFailed, cancelFailed, ctx, { payoutId }), /Check it manually/);
  assert.equal(rows.payouts.length, 1);
  assert.equal(deleted.length, 0);
  assert.equal(submission.reviewDecision, "approved");
  assert.equal(tester.testerStats.videosApproved, 1);
});

test("cancelFailed refuses non-failed payouts and non-owners", async (t) => {
  useFirebaseProject(t);
  const settling = cancellationFixture({ status: "settling" });
  await assert.rejects(callHandler(api.payouts.cancelFailed, cancelFailed, settling.ctx, { payoutId }), /cannot be cancelled/);
  assert.equal(settling.rows.payouts.length, 1);

  const otherOwner = "other-owner" as Id<"users">;
  const foreign = cancellationFixture({ ownerId: otherOwner });
  await assert.rejects(callHandler(api.payouts.cancelFailed, cancelFailed, foreign.ctx, { payoutId }), /Payout not found/);
  assert.equal(foreign.rows.payouts.length, 1);
  assert.equal(foreign.submission.reviewDecision, "approved");
});

test("firm quotes keep enough execution time for relay inclusion", () => {
  assert.equal(TEXTILE_MIN_EXECUTION_BUFFER_MS, 10_000);
  const start = Date.now();
  const validUntil = new Date(start + TEXTILE_MIN_EXECUTION_BUFFER_MS + 1).toISOString();
  const quote = { expiresAt: validUntil, orderDeadline: validUntil };
  assert.doesNotThrow(() => assertTextileQuoteFresh(quote, start));
  assert.throws(
    () => assertTextileQuoteFresh(quote, start + 1),
    /too close to its deadline/,
  );
});

test("firm quotes enforce the corridor floor and limit preview slippage to the first attempt", () => {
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
  assert.equal(signedSettlementDeadlineMs(data), Number(deadline) * 1_000);
  assert.ok(signedSettlementDeadlineMs(data) > Date.parse(response.data.quote.expiresAt));
  const belowPreview = "7599999999999999999";
  assert.equal(meetsPreviewPayoutMinimum("wBRL", 8, "7600000000000000000"), true);
  assert.equal(meetsPreviewPayoutMinimum("wBRL", 8, belowPreview), false);
  assert.equal(
    previewPayoutMinimumFailure({ corridor: "wBRL", previewLocalAmount: 8, buyAmountRaw: belowPreview, attempt: 1 }),
    "The rate dropped below the amount shown to the tester. Retry to pay at the current rate.",
  );
  assert.equal(
    previewPayoutMinimumFailure({ corridor: "wBRL", previewLocalAmount: 8, buyAmountRaw: belowPreview, attempt: 2 }),
    undefined,
  );
});

test("receipt accounting includes the USDT relay fee that left the treasury", () => {
  const buyAmountRaw = 7_500_000_000_000_000_000n;
  const receipt = successfulReceipt([
    transferLog(CORRIDOR_TOKENS.wBRL.address, treasuryAddress, recipientAddress, buyAmountRaw),
    transferLog(CELO_CONTRACTS.USDT, treasuryAddress, makerAddress, 1_400_000n),
    transferLog(CELO_CONTRACTS.USDT, treasuryAddress, relayAddress, 200_000n),
    transferLog(CELO_CONTRACTS.USDT, makerAddress, relayAddress, 999_999n),
  ]);

  const result = verifySettlementReceipt({
    receipt,
    quote: { taker: treasuryAddress, buyAmountRaw: buyAmountRaw.toString(), takerPaysRaw: "1400000" },
    corridor: "wBRL",
    recipient: recipientAddress,
  });
  assert.equal(result.spentUsdt, "1.4");
  assert.equal(result.relayFeeUsdt, "0.2");
  assert.equal(result.relayFeeRaw, 200_000n);
});

test("only one invocation claims an attempt and crosses the send boundary", async () => {
  const { ctx, row, task, balance } = fixture();
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), true);
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), false);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), true);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), false);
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
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), false);

  const [proof] = await callHandler(api.payouts.listPaidProofs, listPaidProofs, ctx, {});
  assert.deepEqual(proof, {
    txHash, corridor: "wBRL", rewardUsdt: 1.5, spentUsdt: 1.5, relayFeeUsdt: 0.2, localAmount: 7.5,
    attributionTagVerified: true, settledAt: row.updatedAt,
  });
});

test("public payout proofs include all settlements in the last week even beyond the recent 50", async () => {
  const { ctx, row, payouts } = fixture({ status: "paid", txHash, updatedAt: now - WEEK_MS - 60_000 });
  for (let index = 0; index < 51; index++) {
    payouts.push({ ...row, txHash: numberToHex(index + 1, { size: 32 }), updatedAt: now - index });
  }

  const proofs = await callHandler(api.payouts.listPaidProofs, listPaidProofs, ctx, {});
  assert.equal(proofs.length, 51);
  assert.equal(proofs[0]?.settledAt, now);
  assert.equal(proofs.at(-1)?.settledAt, now - 50);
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
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), false);
});

test("an interrupted send fails closed with the known relay identifiers", async (t) => {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "payout-test";
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
  const { ctx, row, jobs } = fixture({ attemptStartedAt: now - 13 * 60_000 });
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), true);
  assert.equal(row.firmBuyAmountRaw, "7500000000000000000");
  assert.equal(row.textileOrderDeadlineMs, now + 60_000);
  assert.equal(row.sendBlockNumber, 100);
  await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, { ...attempt, callsId: "bundle", txHash });
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, attempt);
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /Check it manually/);
  assert.equal(row.callsId, "bundle");
  assert.equal(row.txHash, txHash);
  assert.deepEqual(jobs.map(({ delay, name, args }) => [delay, name, args.step]), [[30_000, "payoutSettlement:reconcile", 0]]);
  await callHandler(api.payouts.retry, retry, ctx, { payoutId });
  assert.equal(row.status, "failed");
  assert.equal(jobs.length, 2);
  assert.deepEqual([jobs[1].delay, jobs[1].name, jobs[1].args.step], [0, "payoutSettlement:reconcile", 0]);
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), false);
});

const fullPaymentLogs = [
  transferLog(CORRIDOR_TOKENS.wBRL.address, treasuryAddress, recipientAddress, BigInt(sendDetails.firmBuyAmountRaw)),
  transferLog(CELO_CONTRACTS.USDT, treasuryAddress, makerAddress, 1_400_000n),
  transferLog(CELO_CONTRACTS.USDT, treasuryAddress, relayAddress, 200_000n),
];
const chainCheck = {
  corridor: "wBRL" as const,
  recipient: recipientAddress,
  treasury: treasuryAddress,
  fromBlock: 100n,
  buyAmountRaw: sendDetails.firmBuyAmountRaw,
  takerPaysRaw: sendDetails.firmTakerPaysRaw,
  orderDeadlineMs: now - 180_000,
  now,
};
const revertedReceipt = { ...successfulReceipt([]), status: "reverted" } as const;

function chainReader(overrides: Partial<Parameters<typeof checkPayoutOnChain>[0]["chain"]> = {}) {
  return {
    getBlock: async () => ({ number: 200n, timestamp: BigInt(Math.floor(now / 1_000)) }),
    getLogs: async () => [],
    getTransactionReceipt: async () => revertedReceipt,
    ...overrides,
  } satisfies Parameters<typeof checkPayoutOnChain>[0]["chain"];
}

test("the relay receipt pays even when the transfer scan is unavailable", async () => {
  const result = await checkPayoutOnChain({
    ...chainCheck,
    chain: chainReader({
      getLogs: async () => assert.fail("The known receipt does not need a log scan."),
      getTransactionReceipt: async ({ hash }) => {
        assert.equal(hash, txHash);
        return successfulReceipt(fullPaymentLogs);
      },
    }),
    knownTxHash: txHash,
  });
  if (result.kind !== "paid") assert.fail(`expected paid, got ${result.kind}`);
  assert.equal(result.verification.relayFeeUsdt, "0.2");
});

test("finalization claims the hash once and requires a matching relay result on each attempt", async () => {
  const { ctx, row, task, payouts, tasks, balance } = fixture({
    ...sendDetails, status: "failed", sendStartedAt: now - 1_000,
  });
  const secondId = "payout-2" as Id<"payouts">;
  const secondTask = { ...task, _id: "task-2" as Id<"tasks"> };
  const second = { ...row, _id: secondId, taskId: secondTask._id };
  payouts.push(second);
  tasks.push(secondTask);
  balance.reservedUnits = 3_000_000n;
  const payment = { txHash, localAmount: 7.5, spentUsdt: 1.4, relayFeeUsdt: 0.2, fxRate: 5, attributionTagVerified: false };
  const result = { ...attempt, ...payment };
  assert.equal(await callHandler(internal.payouts.finishPaid, finishPaid, ctx, result), false);
  assert.equal(balance.spentUnits, 0n);
  await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, { ...attempt, callsId: "bundle", txHash });
  assert.equal(await callHandler(internal.payouts.finishPaid, finishPaid, ctx, result), true);
  assert.equal(await callHandler(internal.payouts.finishPaid, finishPaid, ctx, result), true);

  const secondAttempt = { payoutId: secondId, attempt: 1 };
  const upperCaseHash = `0x${txHash.slice(2).toUpperCase()}`;
  await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, {
    ...secondAttempt, callsId: "another-bundle", txHash: upperCaseHash,
  });
  assert.equal(await callHandler(internal.payouts.finishPaid, finishPaid, ctx, {
    ...secondAttempt, ...payment, txHash: upperCaseHash,
  }), false);
  assert.equal(row.status, "paid");
  assert.equal(row.relayFeeUsdt, 0.2);
  assert.equal(task.status, "paid");
  assert.equal(second.status, "failed");
  assert.equal(secondTask.status, "in_review");
  assert.equal(balance.spentUnits, 1_500_000n);
  assert.equal(balance.reservedUnits, 1_500_000n);
});

test("an expired payout can retry after a complete finalized scan, with its treasury kept in the audit trail", async (t) => {
  useFirebaseProject(t);
  const sendStartedAt = now - 240_000;
  const identifiers = { callsId: "bundle", txHash };
  const { ctx, row, jobs } = fixture({
    ...sendDetails, ...identifiers, textileOrderDeadlineMs: chainCheck.orderDeadlineMs,
    status: "failed", attemptStartedAt: sendStartedAt, sendStartedAt,
  });
  let scanned: { fromBlock: bigint; toBlock: bigint } | undefined;
  const result = await checkPayoutOnChain({
    ...chainCheck,
    chain: chainReader({
      getLogs: async ({ fromBlock, toBlock }) => {
        scanned = { fromBlock, toBlock };
        return [];
      },
    }),
    knownTxHash: txHash,
  });
  assert.equal(result.kind, "unsent");
  assert.deepEqual(scanned, { fromBlock: 100n, toBlock: 200n });

  assert.equal(await callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, { ...identifiers, payoutId, attempt: 0 }), false);
  assert.equal(await callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, attempt), false);
  assert.equal(row.txHash, txHash);
  assert.equal(await callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, { ...attempt, ...identifiers }), true);
  assert.equal(row.status, "failed");
  assert.equal(row.failureReason, "The payment was not sent. You can retry this payout.");
  assert.equal(row.sendStartedAt, undefined);
  assert.equal(row.sendTreasury, undefined);
  assert.equal(row.callsId, undefined);
  assert.equal(row.txHash, undefined);
  const [prior] = row.priorSends ?? [];
  assert.equal(prior?.sendStartedAt, sendStartedAt);
  assert.equal(prior?.sendTreasury, treasuryAddress);
  assert.equal(prior?.callsId, "bundle");
  assert.equal(prior?.txHash, txHash);

  await callHandler(api.payouts.retry, retry, ctx, { payoutId });
  assert.equal(row.status, "settling");
  assert.equal(row.attempt, 2);
  assert.deepEqual(jobs.map(({ name, args }) => [name, args.attempt]), [
    ["payoutSettlement:settle", 2], ["payouts:expireAttempt", 2],
  ]);
});

test("reconciliation waits for the finalized chain and keeps the block window bounded", async (t) => {
  const beforeDeadline = BigInt(Math.floor(chainCheck.orderDeadlineMs / 1_000));
  const getLogs = t.mock.fn(chainReader().getLogs);
  const finalizedBehind = await checkPayoutOnChain({
    ...chainCheck,
    chain: chainReader({
      getBlock: async () => ({ number: 200n, timestamp: beforeDeadline }),
      getLogs,
    }),
  });
  assert.equal(finalizedBehind.kind, "pending");
  assert.deepEqual(getLogs.mock.calls.map(({ arguments: args }) => args), []);

  const numberedBlocks: bigint[] = [];
  const exceedsWindow = await checkPayoutOnChain({
    ...chainCheck,
    chain: chainReader({
      getBlock: async (params) => {
        if ("blockTag" in params) return { number: 1_000_000n, timestamp: BigInt(Math.floor(now / 1_000)) };
        numberedBlocks.push(params.blockNumber);
        return { number: params.blockNumber, timestamp: beforeDeadline };
      },
      getLogs,
    }),
  });
  assert.equal(exceedsWindow.kind, "pending");
  assert.deepEqual(numberedBlocks, [7_300n]);
  assert.deepEqual(getLogs.mock.calls.map(({ arguments: args }) => args), []);
  assert.deepEqual([0, 1, 2, 3, 4].map(reconcileRetryDelay), [30_000, 120_000, 300_000, 900_000, undefined]);
});

test("a missing relay receipt allows retry only after a complete finalized scan without a matching transfer", async () => {
  const getTransactionReceipt = async () => { throw new TransactionReceiptNotFoundError({ hash: txHash }); };
  const params = { ...chainCheck, knownTxHash: txHash };
  const complete = await checkPayoutOnChain({ ...params, chain: chainReader({ getTransactionReceipt }) });
  assert.equal(complete.kind, "unsent");

  const matchingTransfer = await checkPayoutOnChain({
    ...params, chain: chainReader({
      getTransactionReceipt,
      getLogs: async () => [{ args: { value: BigInt(chainCheck.buyAmountRaw) } }],
    }),
  });
  assert.equal(matchingTransfer.kind, "pending");

  const incomplete = await checkPayoutOnChain({
    ...params, chain: chainReader({
      getTransactionReceipt,
      getLogs: async () => { throw new Error("RPC unavailable"); },
    }),
  });
  assert.equal(incomplete.kind, "pending");
});

test("a transfer scan cannot attribute a payment, and ambiguous evidence blocks a resend", async () => {
  const discovered = { transactionHash: `0x${"b".repeat(64)}`, args: { value: BigInt(chainCheck.buyAmountRaw) } };
  for (const knownTxHash of [undefined, txHash]) {
    const result = await checkPayoutOnChain({
      ...chainCheck, knownTxHash, chain: chainReader({ getLogs: async () => [discovered] }),
    });
    assert.equal(result.kind, "pending");
  }

  const successfulWithoutTransfer = await checkPayoutOnChain({
    ...chainCheck, knownTxHash: txHash, chain: chainReader({
      getTransactionReceipt: async () => successfulReceipt([]),
    }),
  });
  assert.equal(successfulWithoutTransfer.kind, "pending");

  const receiptUnavailable = await checkPayoutOnChain({
    ...chainCheck, knownTxHash: txHash, chain: chainReader({
      getTransactionReceipt: async () => { throw new Error("RPC unavailable"); },
    }),
  });
  assert.equal(receiptUnavailable.kind, "pending");

  const scanUnavailable = await checkPayoutOnChain({
    ...chainCheck, chain: chainReader({ getLogs: async () => { throw new Error("RPC unavailable"); } }),
  });
  assert.equal(scanUnavailable.kind, "pending");
});

test("retry requires manual review when historical send metadata is incomplete", async (t) => {
  useFirebaseProject(t);
  for (const evidence of [{ callsId: "old-bundle" }, { txHash }, {
    ...sendDetails, sendTreasury: undefined, sendStartedAt: now, txHash,
  }]) {
    const { ctx, row, jobs } = fixture({ status: "failed", ...evidence });
    await assert.rejects(callHandler(api.payouts.retry, retry, ctx, { payoutId }), /Check it manually/);
    assert.equal(await callHandler(internal.payouts.getForReconciliation, getForReconciliation, ctx, attempt), null);
    assert.equal(await callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, { ...attempt, ...evidence }), false);
    assert.equal(row.status, "failed");
    assert.equal(jobs.length, 0);
  }
});

test("reconciliation scans for the treasury stored before configuration changed", async (t) => {
  const { ctx, row, jobs } = fixture({
    ...sendDetails, status: "failed", sendStartedAt: now - 240_000, textileOrderDeadlineMs: chainCheck.orderDeadlineMs,
  });
  const previousTreasury = process.env.ALTANA_WALLET_ADDRESS;
  process.env.ALTANA_WALLET_ADDRESS = relayAddress;
  t.after(() => {
    if (previousTreasury === undefined) delete process.env.ALTANA_WALLET_ADDRESS;
    else process.env.ALTANA_WALLET_ADDRESS = previousTreasury;
  });

  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { method, id, params } = await new Request(url, init).json();
    requests.push(method);
    if (method === "eth_getBlockByNumber") {
      assert.equal(params[0], "finalized");
      return Response.json({ jsonrpc: "2.0", id, result: { number: "0xc8", timestamp: numberToHex(Math.floor(now / 1_000)) } });
    }
    assert.equal(method, "eth_getLogs");
    assert.equal(params[0].topics[1], encodeAbiParameters(parseAbiParameters("address"), [treasuryAddress]));
    return Response.json({ jsonrpc: "2.0", id, result: [] });
  });
  const actionCtx = {
    runQuery: () => callHandler(internal.payouts.getForReconciliation, getForReconciliation, ctx, attempt),
    runMutation: (ref: Parameters<typeof getFunctionName>[0], args: typeof attempt) => {
      assert.equal(getFunctionName(ref), "payouts:markReconciledUnsent");
      return callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, args);
    },
    scheduler: ctx.scheduler,
  } as unknown as ActionCtx;
  await callHandler(internal.payoutSettlement.reconcile, reconcile, actionCtx, attempt);
  assert.deepEqual(requests, ["eth_getBlockByNumber", "eth_getLogs"]);
  assert.equal(row.sendStartedAt, undefined);
  assert.equal(jobs.length, 0);
});

test("reconciliation schedules a fresh check if a concurrent run records the hash at the last step", async (t) => {
  const callsId = "bundle";
  const { ctx, row, jobs } = fixture({
    ...sendDetails, status: "failed", callsId, sendStartedAt: now - 240_000,
    textileOrderDeadlineMs: chainCheck.orderDeadlineMs,
  });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { method, id } = await new Request(url, init).json();
    const result = method === "wallet_getCallsStatus" ? { status: 100 } :
      method === "eth_getBlockByNumber" ? { number: "0xc8", timestamp: numberToHex(Math.floor(now / 1_000)) } : [];
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const actionCtx = {
    runQuery: () => callHandler(internal.payouts.getForReconciliation, getForReconciliation, ctx, attempt),
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: FunctionArgs<typeof internal.payouts.markReconciledUnsent>) => {
      assert.equal(getFunctionName(ref), "payouts:markReconciledUnsent");
      await callHandler(internal.payouts.recordRelayResult, recordRelayResult, ctx, { ...attempt, callsId, txHash });
      return callHandler(internal.payouts.markReconciledUnsent, markReconciledUnsent, ctx, args);
    },
    scheduler: ctx.scheduler,
  } as unknown as ActionCtx;
  await callHandler(internal.payoutSettlement.reconcile, reconcile, actionCtx, { ...attempt, step: 4 });
  assert.equal(row.txHash, txHash);
  assert.deepEqual(jobs, [{ delay: 0, name: "payoutSettlement:reconcile", args: { ...attempt, step: 0 } }]);
});

test("a quote that expires before execute clears the marker only before a relay response", async (t) => {
  useFirebaseProject(t);
  const { ctx, row, jobs } = fixture({ attemptStartedAt: now });
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), true);
  await callHandler(internal.payouts.finishQuoteExpiredBeforeBroadcast, finishQuoteExpiredBeforeBroadcast, ctx, { ...attempt, attempt: 0 });
  assert.equal(row.sendTreasury, treasuryAddress);
  await callHandler(internal.payouts.finishQuoteExpiredBeforeBroadcast, finishQuoteExpiredBeforeBroadcast, ctx, attempt);
  assert.match(row.failureReason ?? "", /expired before submission/);
  assert.equal(row.sendTreasury, undefined);
  assert.equal(row.sendStartedAt, undefined);
  assert.equal(jobs.length, 0);
  await callHandler(api.payouts.retry, retry, ctx, { payoutId });
  assert.equal(row.attempt, 2);

  const accepted = fixture({ ...sendDetails, sendStartedAt: now, callsId: "bundle" });
  await callHandler(internal.payouts.finishQuoteExpiredBeforeBroadcast, finishQuoteExpiredBeforeBroadcast, accepted.ctx, attempt);
  assert.equal(accepted.row.sendStartedAt, now);
  assert.equal(accepted.row.callsId, "bundle");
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
    { ...row, _id: "settling" as Id<"payouts">, status: "settling", updatedAt: now - 2 * WEEK_MS, rewardUsdt: 1.25 },
    { ...row, _id: "paid" as Id<"payouts">, status: "paid", rewardUsdt: 1.5 },
    { ...row, _id: "failed" as Id<"payouts">, status: "failed", rewardUsdt: 2 },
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

test("a lost relay response after the send marker requires review and schedules reconciliation", async () => {
  const { ctx, row, jobs } = fixture({ attemptStartedAt: now - 13 * 60_000 });
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), true);
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, attempt);
  assert.equal(row.status, "failed");
  assert.match(row.failureReason ?? "", /Check it manually/);
  assert.equal(row.callsId, undefined);
  assert.equal(await callHandler(internal.payouts.startSend, startSend, ctx, send), false);
  assert.deepEqual(jobs.map(({ delay, name, args }) => [delay, name, args.step]), [[30_000, "payoutSettlement:reconcile", 0]]);
});

test("a second payout waits while another settlement is active, then starts", async () => {
  const { ctx, row, payouts, jobs } = fixture();
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, attempt), true);
  const secondId = "payout-2" as Id<"payouts">;
  const second: Doc<"payouts"> = { ...row, _id: secondId, attemptStartedAt: undefined };
  payouts.push(second);
  const secondAttempt = { payoutId: secondId, attempt: 1 };

  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, secondAttempt), false);
  assert.equal(second.settlementQueueSteps, 1);
  assert.equal(second.attemptStartedAt, undefined);

  const actionCtx = {
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: typeof secondAttempt & { reason: string }) => {
      switch (getFunctionName(ref)) {
        case "payouts:startAttempt": return callHandler(internal.payouts.startAttempt, startAttempt, ctx, args);
        case "payouts:finishFailed": return callHandler(internal.payouts.finishFailed, finishFailed, ctx, args);
        default: assert.fail("No settlement network write is expected while queued.");
      }
    },
    runQuery: async () => callHandler(internal.payouts.getForSettlement, getForSettlement, ctx, secondAttempt),
    scheduler: ctx.scheduler,
  } as unknown as ActionCtx;
  await callHandler(internal.payoutSettlement.settle, settle, actionCtx, secondAttempt);
  assert.deepEqual(jobs.map(({ delay, name, args }) => [delay, name, args.payoutId]), [
    [SETTLEMENT_QUEUE_DELAY_MS, "payoutSettlement:settle", secondId],
  ]);

  row.status = "paid";
  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, secondAttempt), true);
  assert.ok(second.attemptStartedAt);
  assert.equal(second.settlementQueueSteps, undefined);
  assert.equal(second.settlementQueuedAt, undefined);
});

test("a queued payout is not expired while waiting and the requeue loop is bounded", async () => {
  const { ctx, row, payouts, jobs } = fixture();
  row.attemptStartedAt = now;
  const secondId = "payout-2" as Id<"payouts">;
  const second: Doc<"payouts"> = { ...row, _id: secondId, attemptStartedAt: undefined };
  payouts.push(second);
  const secondAttempt = { payoutId: secondId, attempt: 1 };

  assert.equal(await callHandler(internal.payouts.startAttempt, startAttempt, ctx, secondAttempt), false);
  await callHandler(internal.payouts.expireAttempt, expireAttempt, ctx, secondAttempt);
  assert.equal(second.status, "settling");
  assert.deepEqual(jobs.map(({ delay, name, args }) => [delay, name, args.payoutId]), [
    [SETTLEMENT_QUEUE_DELAY_MS, "payouts:expireAttempt", secondId],
  ]);

  jobs.length = 0;
  second.settlementQueueSteps = MAX_SETTLEMENT_QUEUE_STEPS - 1;
  const actionCtx = {
    runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: typeof secondAttempt & { reason: string }) => {
      switch (getFunctionName(ref)) {
        case "payouts:startAttempt": return callHandler(internal.payouts.startAttempt, startAttempt, ctx, args);
        case "payouts:finishFailed": return callHandler(internal.payouts.finishFailed, finishFailed, ctx, args);
        default: assert.fail("No settlement network write is expected while queued.");
      }
    },
    runQuery: async () => callHandler(internal.payouts.getForSettlement, getForSettlement, ctx, secondAttempt),
    scheduler: ctx.scheduler,
  } as unknown as ActionCtx;
  await callHandler(internal.payoutSettlement.settle, settle, actionCtx, secondAttempt);
  assert.equal(second.status, "failed");
  assert.match(second.failureReason ?? "", /Another payout is still settling/);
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
