import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { encodeEventTopics, keccak256, numberToHex, parseAbiItem, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { api, internal } from "../convex/_generated/api";
import type { Doc, Id, TableNames } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import { claimTask, expireClaim, releaseClaim } from "../convex/claims";
import { checkMyDeposit, scanCron, verifyWalletLink } from "../convex/celoDeposits";
import {
  allowDepositCheck, balance, cancelWithdrawal, checkConsistency, creditLiveTestClient, getNextBlock, history, recordOperatorFunding,
  markWithdrawalPaid, recordDepositBatch, requestWithdrawal,
} from "../convex/clientLedger";
import http from "../convex/http";
import { hashAccessToken } from "../convex/lib/auth";
import { recordEntry } from "../convex/lib/ledger";
import { defaultWalletPolicy } from "../convex/lib/policy";
import { finishFailed, finishPaid, recordRelayResult, retry, startAttempt, startSend } from "../convex/payouts";
import { reviewByOwner, submitForClaim } from "../convex/submissions";
import { cancel, countMatchingTesters, create, expireTask, getMineById, listCheckReports, reopen } from "../convex/tasks";
import { getEarnings, getProfile, getPublicTaskById, listPublicOpen, updateProfile as updateTesterProfile } from "../convex/tester";
import { recomputeTesterStats, touchTester } from "../convex/users";
import {
  createLink, notifyTaskOpened, recipient, setPreferences, startChat, status, stopChat, unlink, unlinkBlockedChat,
} from "../convex/telegram";
import { send } from "../convex/telegramSender";
import { finishLink, getChallenge, requestChallenge } from "../convex/walletLinks";
import { updateMine } from "../convex/walletPolicies";
import { createPreviewBackend } from "../src/app/app/_client/data/preview/client";
import { createPreviewTesterBackend } from "../src/app/app/_client/data/preview/tester";
import { createStore, previewBalance, previewHistory } from "../src/app/app/_client/data/preview/store";
import { CELO_CONTRACTS } from "../src/lib/celo-config";
import { signClaimNetwork } from "../src/lib/claim-network";
import { ACTIVE_TESTER_MS, HOLD_LIMIT } from "../src/lib/tester-product";
import { signTesterVerification } from "../src/lib/tester-verification";

const treasury = "0x8888888888888888888888888888888888888888";
const owner = "owner" as Id<"users">;
const other = "other" as Id<"users">;
const signer = privateKeyToAccount(`0x${"1".repeat(64)}`);
const stranger = privateKeyToAccount(`0x${"2".repeat(64)}`);
const txHash = `0x${"a".repeat(64)}` as const;
const testSecret = "test-verification-key";
const now = Date.now();
const payoutSend = {
  firmBuyAmountRaw: "7000000000000000000", firmTakerPaysRaw: "1500000",
  textileOrderDeadlineMs: now + 30_000, sendBlockNumber: 100, sendTreasury: treasury,
};

type Ref = FunctionReference<"query" | "mutation" | "action", "public" | "internal">;

const handlers = {
  "walletLinks:getChallenge": getChallenge,
  "walletLinks:finishLink": finishLink,
  "clientLedger:recordDepositBatch": recordDepositBatch,
  "clientLedger:allowDepositCheck": allowDepositCheck,
  "clientLedger:getNextBlock": getNextBlock,
  "telegram:startChat": startChat,
  "telegram:stopChat": stopChat,
  "telegram:recipient": recipient,
  "telegram:unlinkBlockedChat": unlinkBlockedChat,
  "telegramSender:send": send,
};

function configure(t: TestContext) {
  for (const [key, value] of Object.entries({
    CLIENT_DEPOSIT_ADDRESS: treasury,
    OPERATOR_TELEGRAM_CHAT_ID: "100",
    ALTANA_WALLET_ADDRESS: "0x7777777777777777777777777777777777777777",
    FIREBASE_PROJECT_ID: "ledger-test",
    CELO_DEPOSIT_START_BLOCK: "50",
    TESTER_VERIFICATION_SECRET: testSecret,
    TELEGRAM_BOT_USERNAME: "CorridorQAbot",
    TELEGRAM_WEBHOOK_SECRET: "fake-webhook-secret",
    TELEGRAM_BOT_TOKEN: "fake-test-token",
    APP_URL: "https://corridor.example",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function fixture(t: TestContext) {
  configure(t);
  type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
  type Filter = (row: Row) => boolean;
  const jobs: { name: string; args: unknown; time?: number; delay?: number }[] = [];
  let rows = new Map<string, Row[]>();
  let count = 0;
  let viewer: Id<"users"> | undefined = owner;
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    get: async (table: string, id: string) => stored(table).find((entry) => entry._id === id) ?? null,
    system: { get: async (_table: string, id: string) => stored("_storage").find((entry) => entry._id === id) ?? null },
    insert: (table: string, args: object, id = `${table}-${++count}`) => {
      rows.set(table, [...stored(table), { ...args, _id: id, _creationTime: Date.now() + count }]);
      return id;
    },
    patch: async (table: string, id: string, patch: object) => {
      assert.ok(stored(table).some((entry) => entry._id === id), `Missing ${id}`);
      rows.set(table, stored(table).map((entry) => entry._id === id ? { ...entry, ...patch } : entry));
    },
    delete: async (table: string, id: string) => rows.set(table, stored(table).filter((entry) => entry._id !== id)),
    query(table: string) {
      const filters: Filter[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((entry) => entry[field] === value); return range; },
        gte(field: string, value: number) { filters.push((entry) => Number(entry[field]) >= value); return range; },
        gt(field: string, value: number | "" | undefined) {
          filters.push((entry) => typeof value === "number"
            ? Number(entry[field]) > value
            : entry[field] !== undefined && entry[field] !== value);
          return range;
        },
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        filter(apply: (input: typeof builder) => Filter) { filters.push(apply(builder)); return query; },
        order(direction: string) { if (direction === "desc") ascending = false; return query; },
        collect: async () => matches(),
        take: async (limit: number) => matches().slice(0, limit),
        paginate: async ({ cursor, numItems }: { cursor: string | null; numItems: number }) => {
          const offset = Number(cursor);
          const end = offset + numItems;
          const matching = matches();
          return { page: matching.slice(offset, end), continueCursor: String(end), isDone: matching.length <= end };
        },
        first: async () => matches()[0] ?? null,
        unique: async () => {
          const result = matches();
          assert.ok(result.length <= 1, `Duplicate result in ${table}`);
          return result[0] ?? null;
        },
        async *[Symbol.asyncIterator]() { yield* matches(); },
      };
      const builder = {
        field: (name: string) => name,
        eq: (field: string, value: unknown): Filter => (entry) => entry[field] === value,
        and: (...predicates: Filter[]): Filter => (entry) => predicates.every((filter) => filter(entry)),
        or: (...predicates: Filter[]): Filter => (entry) => predicates.some((filter) => filter(entry)),
      };
      let ascending = true;
      const matches = () => {
        const matching = stored(table).filter((entry) => filters.every((filter) => filter(entry)));
        return ascending ? matching : matching.reverse();
      };
      return query;
    },
  };
  const ctx = {
    db,
    storage: { getUrl: async (id: Id<"_storage">) => `https://storage.example/${id}` },
    auth: {
      getUserIdentity: async () => viewer ? {
        issuer: "https://securetoken.google.com/ledger-test", tokenIdentifier: viewer,
      } : null,
    },
    scheduler: {
      runAt: async (time: number, ref: Ref, args: unknown) => jobs.push({ name: getFunctionName(ref), args, time }),
      runAfter: async (delay: number, ref: Ref, args: unknown) => jobs.push({ name: getFunctionName(ref), args, delay }),
    },
  } as unknown as MutationCtx;

  async function call<T extends Ref>(ref: T, definition: unknown, args: FunctionArgs<T>): Promise<FunctionReturnType<T>> {
    const registered = definition as {
      _handler(context: MutationCtx | ActionCtx, input: FunctionArgs<T>): Promise<FunctionReturnType<T>>;
    };
    const name = getFunctionName(ref);
    if (name.startsWith("celoDeposits:") || name === "telegramSender:send") {
      return registered._handler(actionCtx, args);
    }
    const previous = structuredClone(rows);
    const jobCount = jobs.length;
    try {
      return await registered._handler(ctx, args);
    } catch (error) {
      rows = previous;
      jobs.length = jobCount;
      throw error;
    }
  }

  const handleActionCall = (ref: Ref, args: FunctionArgs<Ref>) => {
    const name = getFunctionName(ref) as keyof typeof handlers;
    assert.ok(handlers[name], `No handler for ${name}`);
    return call(ref, handlers[name], args);
  };
  const actionCtx = {
    runQuery: handleActionCall, runMutation: handleActionCall, runAction: handleActionCall,
  } as unknown as ActionCtx;

  for (const user of [owner, other]) {
    db.insert("users", { tokenIdentifier: user }, user);
    db.insert("walletPolicies", defaultWalletPolicy(user, now));
  }

  return {
    call, ctx, jobs,
    async claim(args: FunctionArgs<typeof api.claims.claimTask>, country: string | null = "BR") {
      const networkToken = viewer ? await signClaimNetwork(testSecret, viewer, country, false) : undefined;
      return call(api.claims.claimTask, claimTask, { ...args, networkToken });
    },
    as: (user?: Id<"users">) => { viewer = user; },
    webhook(update: object, secret?: string) {
      const route = http.lookup("/telegram/webhook", "POST");
      assert.ok(route);
      const handler = route[0] as unknown as { _handler(ctx: ActionCtx, request: Request): Promise<Response> };
      const headers = new Headers({ "Content-Type": "application/json" });
      if (secret !== undefined) headers.set("X-Telegram-Bot-Api-Secret-Token", secret);
      return handler._handler(actionCtx, new Request("https://corridor.convex.site/telegram/webhook", {
        method: "POST", headers, body: JSON.stringify(update),
      }));
    },
    put<T extends TableNames>(table: T, data: Omit<Doc<T>, "_id" | "_creationTime">) {
      return db.insert(table, data) as Id<T>;
    },
    storageFile: (data: object) => db.insert("_storage", data) as Id<"_storage">,
    patch: db.patch,
    all<T extends TableNames>(table: T) { return stored(table) as unknown as Doc<T>[]; },
  };
}

type Fixture = ReturnType<typeof fixture>;

function mockRpc(t: TestContext, head: bigint, fetchLogs: (params: unknown[]) => unknown[] = () => []) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { id, method, params = [] } = await new Request(input, init).json();
    const result = method === "eth_chainId" ? "0xa4ec" : method === "eth_blockNumber" ? numberToHex(head)
      : method === "eth_getBlockByNumber" ? { number: numberToHex(head), timestamp: "0x0" } : fetchLogs(params);
    return Response.json({ jsonrpc: "2.0", id, result });
  });
}

function assertBalance(expected: [number, number, number], actual: FunctionReturnType<typeof api.clientLedger.balance>) {
  assert.deepEqual([actual.availableUsdt, actual.reservedUsdt, actual.spentUsdt], expected);
}

function credit(f: Fixture, amountUnits: bigint, sender = signer.address) {
  f.put("verifiedWallets", { ownerId: owner, address: signer.address.toLowerCase(), linkedAfterBlock: 49n });
  f.put("depositCursors", { treasury, nextBlock: 50n });
  return f.call(internal.clientLedger.recordDepositBatch, recordDepositBatch, {
    treasury, fromBlock: 50n, transfers: [{ txHash, logIndex: 0, blockNumber: 50n, sender, amountUnits }],
  });
}

test("wallet linking verifies the exact signed challenge, rejects replay and enforces unique address ownership", async (t) => {
  const f = fixture(t);
  mockRpc(t, 100n);
  const challenge = await f.call(api.walletLinks.requestChallenge, requestChallenge, { address: signer.address });
  assert.match(challenge.message, /Account: owner/);
  assert.ok(challenge.expiresAt > Date.now());
  const wrongSignature = await stranger.signMessage({ message: challenge.message });
  await assert.rejects(f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, {
    nonce: challenge.nonce, signature: wrongSignature,
  }), /does not match/);
  assert.equal(f.all("verifiedWallets").length, 0);

  f.as(other);
  const competing = await f.call(api.walletLinks.requestChallenge, requestChallenge, { address: signer.address });
  const competingSignature = await signer.signMessage({ message: competing.message });
  f.as(owner);
  await assert.rejects(f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, {
    nonce: challenge.nonce, signature: competingSignature,
  }), /does not match/);
  const signature = await signer.signMessage({ message: challenge.message });
  assert.deepEqual(await f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, {
    nonce: challenge.nonce, signature,
  }), { address: signer.address.toLowerCase() });
  await assert.rejects(f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, {
    nonce: challenge.nonce, signature,
  }), /expired/);
  assert.equal(f.all("verifiedWallets")[0]?.linkedAfterBlock, 100n);

  f.as(other);
  await assert.rejects(f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, {
    nonce: competing.nonce, signature: competingSignature,
  }), /already linked/);
  assert.equal((await f.call(api.clientLedger.balance, balance, {})).linkedWalletAddress, null);
});

test("deposit scanning applies bounded confirmed ranges and permanently records unassigned transfers", async (t) => {
  const f = fixture(t);
  const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const log = (index: number, block: number, from: `0x${string}`) => ({
    address: CELO_CONTRACTS.USDT,
    topics: encodeEventTopics({ abi: [transferEvent], eventName: "Transfer", args: { from, to: treasury } }),
    data: numberToHex(1_200_001, { size: 32 }),
    logIndex: numberToHex(index),
    blockNumber: numberToHex(block),
    transactionIndex: "0x0", transactionHash: txHash, blockHash: txHash, removed: false,
  });
  const logs = [log(0, 100, signer.address), log(1, 101, signer.address), log(2, 102, stranger.address), log(3, 2999, signer.address)];
  const ranges: unknown[][] = [];
  mockRpc(t, 3_000n, (params) => {
    const [range] = params as [{ fromBlock: string; toBlock: string }];
    ranges.push([BigInt(range.fromBlock), BigInt(range.toBlock)]);
    return logs.filter((entry) => BigInt(entry.blockNumber) >= BigInt(range.fromBlock) &&
      BigInt(entry.blockNumber) <= BigInt(range.toBlock));
  });
  f.put("verifiedWallets", { ownerId: owner, address: signer.address.toLowerCase(), linkedAfterBlock: 100n });
  f.as(other);
  await f.call(api.walletPolicies.updateMine, updateMine, { linkedWalletAddress: stranger.address });
  await assert.rejects(f.call(api.celoDeposits.checkMyDeposit, checkMyDeposit, {}), /Link a wallet/);
  f.as(owner);

  const transfers = logs.slice(0, 3).map(({ logIndex, blockNumber }, index) => ({
    txHash, logIndex: Number(logIndex), blockNumber: BigInt(blockNumber),
    sender: index === 2 ? stranger.address : signer.address, amountUnits: 1_200_001n,
  }));
  // Replay a committed batch whose action stopped before advancing the cursor.
  f.put("depositCursors", { treasury, nextBlock: 50n });
  const batch = { treasury, fromBlock: 50n, transfers };
  await f.call(internal.clientLedger.recordDepositBatch, recordDepositBatch, batch);
  assert.equal(f.all("depositCursors")[0].nextBlock, 50n);
  assert.equal((await f.call(api.celoDeposits.checkMyDeposit, checkMyDeposit, {})).scannedThroughBlock, 1049);
  await assert.rejects(f.call(api.celoDeposits.checkMyDeposit, checkMyDeposit, {}), /Wait a minute/);
  await f.call(internal.celoDeposits.scanCron, scanCron, {});
  await f.call(internal.celoDeposits.scanCron, scanCron, {});
  assert.deepEqual(ranges, [[50n, 1049n], [1050n, 2049n], [2050n, 2976n]]);
  assert.deepEqual(f.all("treasuryTransfers").map(({ ownerId }) => ownerId), [undefined, owner, undefined]);
  assertBalance([1.200001, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.equal((await f.call(api.clientLedger.history, history, {}))[0]?.txHash, txHash);
  f.as(other);
  await linkAsStranger(f);
  await f.call(internal.clientLedger.recordDepositBatch, recordDepositBatch, {
    ...batch, fromBlock: 2977n, transfers: [transfers[2]],
  });
  assertBalance([0, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.deepEqual(await f.call(api.clientLedger.history, history, {}), []);
  await f.call(internal.clientLedger.recordDepositBatch, recordDepositBatch, {
    ...batch, fromBlock: 2977n, transfers: [{ ...transfers[2], blockNumber: 3_001n, logIndex: 4 }],
  });
  assertBalance([1.200001, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
});

async function linkAsStranger(f: Fixture) {
  const challenge = await f.call(api.walletLinks.requestChallenge, requestChallenge, { address: stranger.address });
  const signature = await stranger.signMessage({ message: challenge.message });
  return f.call(api.celoDeposits.verifyWalletLink, verifyWalletLink, { nonce: challenge.nonce, signature });
}

const taskArgs = {
  title: "Test checkout", targetUrl: "https://example.test", targetCountryCode: "BR",
  corridor: "wBRL", checklistPrompt: "Open checkout", rewardUsdt: 1.5,
  visibility: "public", payoutMode: "manual",
} as const satisfies FunctionArgs<typeof api.tasks.create>;

test("publish and reopen reserve funds, while cancel, task expiry, and claim expiry release them once", async (t) => {
  const f = fixture(t);
  await credit(f, 3_000_001n);
  const getBalance = () => f.call(api.clientLedger.balance, balance, {});
  const a = await f.call(api.tasks.create, create, taskArgs);
  const b = await f.call(api.tasks.create, create, taskArgs);
  assertBalance([0.000001, 3, 0], await getBalance());
  await assert.rejects(f.call(api.tasks.create, create, taskArgs), /Add funds/);
  assert.equal(f.all("tasks").length, 2);
  f.as(other);
  assertBalance([0, 0, 0], await getBalance());
  await assert.rejects(f.call(api.tasks.create, create, taskArgs), /Add funds/);

  f.as(owner);
  await f.call(api.tasks.cancel, cancel, { taskId: a });
  await f.call(api.tasks.cancel, cancel, { taskId: a });
  assertBalance([1.500001, 1.5, 0], await getBalance());
  const c = await f.call(api.tasks.create, create, taskArgs);
  await assert.rejects(f.call(api.tasks.reopen, reopen, { taskId: a }), /Add funds/);
  const expiredAt = now - 1;
  await f.patch("tasks", c, { expiresAt: expiredAt });
  await f.call(internal.tasks.expireTask, expireTask, { taskId: c, expiresAt: expiredAt });
  await f.call(internal.tasks.expireTask, expireTask, { taskId: c, expiresAt: expiredAt });
  await f.call(api.tasks.reopen, reopen, { taskId: a });
  assertBalance([0.000001, 3, 0], await getBalance());

  f.as(other);
  const firstHold = await f.claim({ taskId: b });
  await f.call(api.claims.releaseClaim, releaseClaim, { claimId: firstHold.claimId });
  const secondHold = await f.claim({ taskId: b });
  await f.patch("claims", secondHold.claimId, { expiresAt: expiredAt });
  await f.call(internal.claims.expireClaim, expireClaim, { claimId: secondHold.claimId });
  const thirdHold = await f.claim({ taskId: b });
  await f.patch("tasks", b, { expiresAt: expiredAt });
  await f.patch("claims", thirdHold.claimId, { expiresAt: expiredAt });
  await f.call(internal.claims.expireClaim, expireClaim, { claimId: thirdHold.claimId });
  await f.call(internal.tasks.expireTask, expireTask, { taskId: b, expiresAt: expiredAt });

  f.as(owner);
  assertBalance([1.500001, 1.5, 0], await getBalance());
  const activity = await f.call(api.clientLedger.history, history, {});
  assert.deepEqual(activity.map(({ kind, taskId }) => [kind, taskId]), [
    ["return", b], ["return", c], ["return", a], ["deposit", undefined],
  ]);
  assert.equal((await f.call(internal.clientLedger.checkConsistency, checkConsistency, { ownerId: owner })).consistent, true);
});

test("task expiry waits for submission grace before releasing the reserve", async (t) => {
  const f = fixture(t);
  await credit(f, 3_000_000n);
  const taskId = await f.call(api.tasks.create, create, taskArgs);
  f.as(other);
  const hold = await f.claim({ taskId });
  f.as(owner);

  const expiredAt = now - 1;
  const graceExpiresAt = Date.now() + 60_000;
  await f.patch("tasks", taskId, { expiresAt: expiredAt });
  await f.patch("claims", hold.claimId, { expiresAt: expiredAt, submissionGraceExpiresAt: graceExpiresAt });
  const jobCount = f.jobs.length;

  await f.call(internal.tasks.expireTask, expireTask, { taskId, expiresAt: expiredAt });
  assert.equal(f.all("tasks")[0]?.status, "claimed");
  assert.equal(f.all("tasks")[0]?.activeClaimId, hold.claimId);
  assert.equal(f.all("claims")[0]?.status, "held");
  assertBalance([1.5, 1.5, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.deepEqual(f.jobs.slice(jobCount), [{
    name: "tasks:expireTask", args: { taskId, expiresAt: expiredAt }, time: graceExpiresAt,
  }]);

  await f.patch("claims", hold.claimId, { submissionGraceExpiresAt: Date.now() - 1 });
  await f.call(internal.tasks.expireTask, expireTask, { taskId, expiresAt: expiredAt });
  assert.equal(f.all("tasks")[0]?.status, "expired");
  assert.equal(f.all("tasks")[0]?.activeClaimId, undefined);
  assert.equal(f.all("claims")[0]?.status, "expired");
  assertBalance([3, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
});

type SubmissionEvidence = Pick<FunctionArgs<typeof api.submissions.submitForClaim>, "stepResults" | "recordingFacts">;

async function submit(
  f: Fixture, taskId: Id<"tasks">, verdictStatus: "approved" | "needs_review" | "rejected_fraud",
  evidence?: { signed: SubmissionEvidence; forged: SubmissionEvidence },
) {
  f.as(other);
  const task = f.all("tasks").find(({ _id }) => _id === taskId);
  assert.ok(task);
  const claim = await f.claim({
    taskId, linkSecret: task.visibility === "link_only" ? task.linkSecret : undefined,
  });
  const videoSha256 = f.all("claims").length.toString(16).padStart(64, "0");
  const videoMimeType = "video/mp4";
  const videoSizeBytes = 4;
  const args = {
    claimId: claim.claimId,
    testerHandle: "Tester",
    testerWallet: stranger.address,
    testerNotes: "Checked the checkout.",
    videoStorageId: f.storageFile({ sha256: videoSha256, size: videoSizeBytes, contentType: videoMimeType }),
    videoSha256, videoMimeType, videoSizeBytes, verdictStatus, verdictChecks: [], ...evidence?.signed,
  };
  const verificationToken = await signTesterVerification(testSecret, {
    ...args,
    missionNonce: claim.nonce,
    missionExpiresAt: claim.expiresAt,
    expectedCountryCode: task.targetCountryCode,
    targetUrl: task.targetUrl,
    checklistPrompt: task.checklistPrompt,
    corridor: task.corridor,
    rewardUsdt: task.rewardUsdt,
  });
  if (evidence) {
    await assert.rejects(f.call(api.submissions.submitForClaim, submitForClaim, {
      ...args, ...evidence.forged, verificationToken,
    }), /Verify this video for the active claim/);
    assert.equal(f.all("claims").find(({ _id }) => _id === claim.claimId)?.status, "held");
  }
  const result = await f.call(api.submissions.submitForClaim, submitForClaim, { ...args, verificationToken });
  f.as(task.ownerId);
  return result;
}

async function settle(f: Fixture, payoutId: Id<"payouts">, attempt: number) {
  assert.equal(await f.call(internal.payouts.startAttempt, startAttempt, { payoutId, attempt }), true);
  assert.equal(await f.call(internal.payouts.startSend, startSend, { ...payoutSend, payoutId, attempt }), true);
  const payoutHash = keccak256(stringToHex(payoutId));
  await f.call(internal.payouts.recordRelayResult, recordRelayResult, { payoutId, attempt, callsId: "relay-bundle", txHash: payoutHash });
  const result = { payoutId, attempt, txHash: payoutHash, localAmount: 7, spentUsdt: 1.51, fxRate: 5, attributionTagVerified: false };
  await f.call(internal.payouts.finishPaid, finishPaid, result);
  await f.call(internal.payouts.finishPaid, finishPaid, result);
  return payoutHash;
}

test("cancel waits for an active hold or owner review", async (t) => {
  const f = fixture(t);
  await credit(f, 4_500_000n);
  const heldTask = await f.call(api.tasks.create, create, taskArgs);
  f.as(other);
  const hold = await f.claim({ taskId: heldTask });
  f.as(owner);
  await assert.rejects(f.call(api.tasks.cancel, cancel, { taskId: heldTask }), /after the hold ends/);
  await f.patch("claims", hold.claimId, { expiresAt: Date.now() - 1 });
  await f.call(api.tasks.cancel, cancel, { taskId: heldTask });
  assert.equal(f.all("tasks").find(({ _id }) => _id === heldTask)?.status, "cancelled");

  const reviewTask = await f.call(api.tasks.create, create, taskArgs);
  await submit(f, reviewTask, "needs_review");
  await assert.rejects(f.call(api.tasks.cancel, cancel, { taskId: reviewTask }), /waiting for your review/);
});

test("rejection keeps an open task funded, final rejection returns funds, and only a paid payout consumes its reserve", async (t) => {
  const f = fixture(t);
  await credit(f, 5_000_000n);
  const a = await f.call(api.tasks.create, create, taskArgs);
  const b = await f.call(api.tasks.create, create, { ...taskArgs, payoutMode: "auto" });
  const getBalance = () => f.call(api.clientLedger.balance, balance, {});
  assertBalance([2, 3, 0], await getBalance());

  const fraud = await submit(f, a, "rejected_fraud");
  assert.equal(fraud.taskStatus, "open");
  assertBalance([2, 3, 0], await getBalance());

  const first = await submit(f, a, "needs_review");
  await assert.rejects(f.call(api.submissions.reviewByOwner, reviewByOwner, {
    submissionId: first.submissionId, decision: "reject", reviewNote: "  ",
  }), /why/);
  await f.call(api.submissions.reviewByOwner, reviewByOwner, { submissionId: first.submissionId, decision: "reject", reviewNote: "No code on screen." });
  assertBalance([2, 3, 0], await getBalance());
  const final = await submit(f, a, "needs_review");
  await f.patch("tasks", a, { expiresAt: now - 1 });
  await f.call(api.submissions.reviewByOwner, reviewByOwner, { submissionId: final.submissionId, decision: "reject", reviewNote: "No code on screen." });
  assertBalance([3.5, 1.5, 0], await getBalance());

  const approved = await submit(f, b, "approved");
  const payoutId = approved.payoutId;
  assert.ok(payoutId);
  assertBalance([3.5, 1.5, 0], await getBalance());
  await f.call(internal.payouts.finishFailed, finishFailed, { payoutId, attempt: 1, reason: "Relay unavailable" });
  assertBalance([3.5, 1.5, 0], await getBalance());
  await f.call(api.payouts.retry, retry, { payoutId });
  assertBalance([3.5, 1.5, 0], await getBalance());

  await settle(f, payoutId, 2);
  assertBalance([3.5, 0, 1.5], await getBalance());
  assert.equal(f.all("payouts")[0].spentUsdt, 1.51);
  assert.equal(f.all("tasks").find(({ _id }) => _id === b)?.status, "paid");
  const entries = await f.call(api.clientLedger.history, history, {});
  assert.deepEqual(entries.map(({ kind, amountUsdt }) => [kind, amountUsdt]), [
    ["payout", 1.5], ["return", 1.5], ["deposit", 5],
  ]);
  assert.equal(entries[0].taskTitle, taskArgs.title);
  const audit = await f.call(internal.clientLedger.checkConsistency, checkConsistency, { ownerId: owner });
  assert.equal(audit.consistent, true);
  assert.equal(audit.netFundingUnits, 5_000_000n);
  assert.deepEqual(audit.computed, { availableUnits: 3_500_000n, reservedUnits: 0n, spentUnits: 1_500_000n });
});

function legacyTask(f: Fixture, settings: Partial<Doc<"tasks">> = {}) {
  return f.put("tasks", {
    ...taskArgs, createdAt: now, updatedAt: now, expiresAt: now + 60_000,
    ownerId: owner, linkSecret: `secret-${f.all("tasks").length}`, proofRequirement: "video_required",
    status: "open", ...settings,
  });
}

test("legacy tasks reserve at approval if funded, and an unfunded auto approval remains reviewable", async (t) => {
  const f = fixture(t);
  const old = legacyTask(f, { payoutMode: "auto" });
  const oldReview = await submit(f, old, "approved");
  assert.equal(oldReview.payoutId, null);
  assert.equal(oldReview.taskStatus, "in_review");
  assert.match(f.all("submissions")[0].automaticPayoutBlockedReason ?? "", /Add funds/);
  await assert.rejects(f.call(api.submissions.reviewByOwner, reviewByOwner, {
    submissionId: oldReview.submissionId, decision: "approve",
  }), /Add funds/);
  assert.equal(f.all("payouts").length, 0);
  assert.equal(f.all("submissions")[0].reviewDecision, undefined);

  await credit(f, 1_500_000n);
  const payoutId = await f.call(api.submissions.reviewByOwner, reviewByOwner, {
    submissionId: oldReview.submissionId, decision: "approve",
  });
  assert.ok(payoutId);
  assert.equal(f.all("submissions")[0].automaticPayoutBlockedReason, undefined);
  assertBalance([0, 1.5, 0], await f.call(api.clientLedger.balance, balance, {}));
  await settle(f, payoutId, 1);
  assertBalance([0, 0, 1.5], await f.call(api.clientLedger.balance, balance, {}));
});

test("pre-ledger payout attempts cannot send or retry without funds and an already-sent payment can finish", async (t) => {
  const f = fixture(t);
  const taskId = legacyTask(f, { status: "in_review" });
  const createLegacyPayout = (patch: Partial<Doc<"payouts">>) => f.put("payouts", {
    taskId, ownerId: owner, submissionId: "legacy-submission" as Id<"submissions">,
    recipientWallet: stranger.address, corridor: "wBRL", rewardUsdt: 1.5,
    status: "settling", attempt: 1, createdAt: now, updatedAt: now, ...patch,
  });
  const scheduled = createLegacyPayout({});
  const started = createLegacyPayout({ taskId: legacyTask(f, { status: "in_review" }), attemptStartedAt: now });
  assert.equal(await f.call(internal.payouts.startAttempt, startAttempt, { payoutId: scheduled, attempt: 1 }), false);
  assert.equal(await f.call(internal.payouts.startSend, startSend, { ...payoutSend, payoutId: started, attempt: 1 }), false);
  for (const payout of f.all("payouts")) {
    assert.equal(payout.status, "failed");
    assert.match(payout.failureReason ?? "", /Add funds/);
    assert.equal(payout.sendStartedAt, undefined);
  }
  await assert.rejects(f.call(api.payouts.retry, retry, { payoutId: started }), /Add funds/);
  await credit(f, 1_500_000n);
  await f.call(api.payouts.retry, retry, { payoutId: scheduled });
  assertBalance([0, 1.5, 0], await f.call(api.clientLedger.balance, balance, {}));
  await settle(f, scheduled, 2);
  assertBalance([0, 0, 1.5], await f.call(api.clientLedger.balance, balance, {}));

  const legacyTxHash = `0x${"b".repeat(64)}`;
  const sent = createLegacyPayout({ taskId: legacyTask(f, { status: "in_review" }), sendStartedAt: now, txHash: legacyTxHash });
  await f.call(internal.payouts.finishPaid, finishPaid, {
    payoutId: sent, attempt: 1, txHash: legacyTxHash, localAmount: 7, spentUsdt: 1.5, fxRate: 5, attributionTagVerified: false,
  });
  assert.equal(f.all("payouts").find(({ _id }) => _id === sent)?.status, "paid");
  assertBalance([0, 0, 1.5], await f.call(api.clientLedger.balance, balance, {}));
});

test("the consistency query includes signed adjustments and detects a stale balance row", async (t) => {
  const f = fixture(t);
  await credit(f, 3_000_000n);
  await recordEntry(f.ctx, owner, { kind: "adjustment", amountUnits: -400_001n });
  await f.call(api.tasks.create, create, taskArgs);
  const audit = () => f.call(internal.clientLedger.checkConsistency, checkConsistency, { ownerId: owner });
  assert.equal((await audit()).netFundingUnits, 2_599_999n);
  assert.equal((await audit()).consistent, true);
  await f.patch("clientBalances", f.all("clientBalances")[0]._id, { reservedUnits: 1n });
  assert.equal((await audit()).consistent, false);
});

test("a withdrawal takes the available balance, leaves reserves, and a cancel puts it back", async (t) => {
  const f = fixture(t);
  await credit(f, 3_000_000n);
  await f.call(api.tasks.create, create, taskArgs);
  const audit = async () => (await f.call(internal.clientLedger.checkConsistency, checkConsistency, { ownerId: owner })).consistent;
  const withdraw = () => f.call(api.clientLedger.requestWithdrawal, requestWithdrawal, {});

  await withdraw();
  const after = await f.call(api.clientLedger.balance, balance, {});
  assertBalance([0, 1.5, 0], after);
  assert.deepEqual(after.pendingWithdrawal, { amountUsdt: 1.5, toAddress: signer.address.toLowerCase() });
  assert.equal(await audit(), true);
  await assert.rejects(withdraw(), /still being sent/);

  const [first] = f.all("withdrawals");
  await f.call(internal.clientLedger.cancelWithdrawal, cancelWithdrawal, { withdrawalId: first._id });
  assertBalance([1.5, 1.5, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.equal(await audit(), true);
  assert.equal((await f.call(api.clientLedger.history, history, {}))
    .find((entry) => entry.kind === "withdrawal")?.withdrawalStatus, "cancelled");

  await withdraw();
  const second = f.all("withdrawals").find(({ status }) => status === "requested")!;
  await f.call(internal.clientLedger.markWithdrawalPaid, markWithdrawalPaid, { withdrawalId: second._id, txHash });
  await assert.rejects(f.call(internal.clientLedger.cancelWithdrawal, cancelWithdrawal, { withdrawalId: second._id }), /not waiting/);
  assert.equal((await f.call(api.clientLedger.balance, balance, {})).pendingWithdrawal, null);
  assert.equal(await audit(), true);
  await assert.rejects(withdraw(), /from \$1/);
});

test("a deposit address equal to the payout wallet is treated as missing", async (t) => {
  const f = fixture(t);
  process.env.CLIENT_DEPOSIT_ADDRESS = process.env.ALTANA_WALLET_ADDRESS;
  assert.equal((await f.call(api.clientLedger.balance, balance, {})).treasuryAddress, null);
});

test("operator funding credits a client once per transaction and keeps the books consistent", async (t) => {
  const f = fixture(t);
  const fund = (ownerId: typeof owner) =>
    f.call(internal.clientLedger.recordOperatorFunding, recordOperatorFunding, { ownerId, txHash, amountUnits: 4_000_000n });
  await fund(owner);
  await assert.rejects(fund(owner), /already on the books/);
  await assert.rejects(fund(other), /already on the books/);
  assertBalance([4, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.equal((await f.call(internal.clientLedger.checkConsistency, checkConsistency, { ownerId: owner })).consistent, true);
  assert.equal((await f.call(api.clientLedger.history, history, {}))[0].kind, "deposit");
});

test("live test credit is gated, restricted to test accounts and applied only once", async (t) => {
  const f = fixture(t);
  const previousFlag = process.env.ENABLE_LIVE_TEST_CREDIT;
  t.after(() => {
    if (previousFlag === undefined) delete process.env.ENABLE_LIVE_TEST_CREDIT;
    else process.env.ENABLE_LIVE_TEST_CREDIT = previousFlag;
  });
  const adjust = () => f.call(internal.clientLedger.creditLiveTestClient, creditLiveTestClient, { ownerId: owner });
  process.env.ENABLE_LIVE_TEST_CREDIT = "true";
  await assert.rejects(adjust, /disabled for this account/);
  await f.patch("users", owner, { email: "cqa-client-test+ledger@example.com" });
  delete process.env.ENABLE_LIVE_TEST_CREDIT;
  await assert.rejects(adjust, /disabled for this account/);
  process.env.ENABLE_LIVE_TEST_CREDIT = "true";
  await adjust();
  await adjust();
  assertBalance([5, 0, 0], await f.call(api.clientLedger.balance, balance, {}));
  assert.equal(f.all("ledgerEntries").length, 1);
  assert.equal(f.all("ledgerEntries")[0].kind, "adjustment");
});

function mockPreviewStorage(t: TestContext) {
  const storage = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) } },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
}

test("preview funding, reserving, and returns work with local data", async (t) => {
  mockPreviewStorage(t);
  const store = createStore();
  const demo = createPreviewBackend(store, () => {});
  const initial = previewBalance(store.get());
  assert.equal(initial.treasuryAddress, null);
  const proof = await demo.requestWalletLink(signer.address);
  await demo.linkWallet({ nonce: proof.nonce, signature: "preview" });
  await demo.checkDeposit();
  await assert.rejects(demo.checkDeposit(), /Wait a minute/);
  const funded = previewBalance(store.get());
  assert.equal(funded.linkedWalletAddress, signer.address.toLowerCase());
  assert.ok(funded.availableUsdt > initial.availableUsdt);

  const foreign = store.get().tasks.find((task) => task.ownerId !== store.get().me._id);
  assert.ok(foreign);
  await assert.rejects(demo.cancelTask(foreign._id), /Task not found/);
  await assert.rejects(demo.reopenTask(foreign._id), /Task not found/);

  const taskId = await demo.createTask(taskArgs);
  assertBalance([funded.availableUsdt - 1.5, funded.reservedUsdt + 1.5, funded.spentUsdt], previewBalance(store.get()));
  await demo.cancelTask(taskId);
  assert.deepEqual(previewBalance(store.get()), funded);
  assert.ok(previewHistory(store.get()).some((entry) => entry.kind === "return" && entry.taskId === taskId));
  store.reload();
  assert.deepEqual(previewBalance(store.get()), funded);
});

test("preview settlement resumes after the settling timer is lost", (t) => {
  mockPreviewStorage(t);
  const store = createStore();
  const original = store.get().payouts[0];
  assert.ok(original);
  const staleAt = Date.now() - 3_000;
  store.set((state) => ({
    ...state,
    tasks: state.tasks.map((task) => task._id === original.taskId ? { ...task, status: "in_review" as const } : task),
    payouts: state.payouts.map((payout) => payout._id === original._id
      ? { ...payout, status: "settling" as const, updatedAt: staleAt }
      : payout),
  }));
  createPreviewBackend(store, () => {});
  assert.equal(store.get().payouts.find(({ _id }) => _id === original._id)?.status, "paid");
  assert.equal(store.get().tasks.find(({ _id }) => _id === original.taskId)?.status, "paid");
});

test("preview clients and testers share the simulated Telegram link and preferences", async (t) => {
  mockPreviewStorage(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = createStore();
  const client = createPreviewBackend(store, () => {});
  const tester = createPreviewTesterBackend(store);

  await client.createTelegramLink();
  assert.equal(store.get().telegram.linked, false);
  await tester.unlinkTelegram();
  t.mock.timers.tick(1_000);
  assert.equal(store.get().telegram.linked, false);

  await tester.createTelegramLink();
  t.mock.timers.tick(1_000);
  assert.equal(store.get().telegram.linked, true);
  await client.setTelegramPreferences({ clientEnabled: false });
  await tester.setTelegramPreferences({ testerEnabled: false });
  store.reload();
  assert.deepEqual(store.get().telegram, {
    linked: true, clientEnabled: false, testerEnabled: false, botUsername: "CorridorQAbot",
  });
});

function telegramUpdate(text: string, id = 101, type = "private") {
  return { message: { text, chat: { id, type } } };
}

function linkCode({ url }: { url: string }) {
  const link = new URL(url);
  assert.equal(link.origin + link.pathname, "https://t.me/CorridorQAbot");
  const code = link.searchParams.get("start");
  assert.ok(code);
  assert.match(code, /^[a-f0-9]{64}$/);
  return code;
}

test("the Telegram webhook rejects missing and wrong secrets and ignores non-private messages and other updates", async (t) => {
  const f = fixture(t);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected Telegram send."));
  const code = linkCode(await f.call(api.telegram.createLink, createLink, {}));

  const start = telegramUpdate(`/start ${code}`);
  assert.equal((await f.webhook(start)).status, 401);
  assert.equal((await f.webhook(start, "fake-webhook-secreu")).status, 401);
  assert.equal((await f.webhook(telegramUpdate(`/start ${code}`, 101, "group"), "fake-webhook-secret")).status, 200);
  assert.equal((await f.webhook({ edited_message: start.message }, "fake-webhook-secret")).status, 200);
  assert.equal((await f.webhook(telegramUpdate("/other"), "fake-webhook-secret")).status, 200);
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  assert.equal((await f.webhook(start, "fake-webhook-secret")).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(f.all("telegramLinks").length, 0);
  assert.equal(f.all("telegramLinkCodes").length, 1);
});

test("Telegram codes are hashed, expire after 15 minutes and link a private chat once", async (t) => {
  const f = fixture(t);
  const sent: { chat_id: string; text: string; parse_mode?: string }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(request.url, "https://api.telegram.org/botfake-test-token/sendMessage");
    sent.push(await request.json());
    return Response.json({ ok: true });
  });

  const currentStatus = () => f.call(api.telegram.status, status, {});
  const webhook = (message: object) => f.webhook(message, "fake-webhook-secret");
  assert.deepEqual(await currentStatus(), {
    linked: false, botUsername: "CorridorQAbot", testerEnabled: true, clientEnabled: true,
  });
  await f.call(api.telegram.setPreferences, setPreferences, { clientEnabled: false });

  const before = Date.now();
  const link = await f.call(api.telegram.createLink, createLink, {});
  const code = linkCode(link);
  assert.ok(link.expiresAt >= before + 15 * 60_000 && link.expiresAt <= Date.now() + 15 * 60_000);
  assert.deepEqual(f.all("telegramLinkCodes").map(({ userId, codeHash, expiresAt }) => ({ userId, codeHash, expiresAt })), [
    { userId: owner, codeHash: await hashAccessToken(code), expiresAt: link.expiresAt },
  ]);
  assert.equal(JSON.stringify(f.all("telegramLinkCodes")).includes(code), false);
  assert.equal((await webhook(telegramUpdate(`/start ${code}`))).status, 200);
  const [bound] = f.all("telegramLinks");
  assert.equal(bound.chatId, "101");
  assert.equal(bound.userId, owner);
  assert.equal(f.all("telegramLinkCodes").length, 0);
  assert.match(sent[0].text, /is linked/);
  assert.equal(sent[0].parse_mode, undefined);
  assert.deepEqual(await currentStatus(), {
    linked: true, botUsername: "CorridorQAbot", testerEnabled: true, clientEnabled: false,
  });

  await webhook(telegramUpdate(`/start ${code}`, 102));
  assert.match(sent[1].text, /already been used/);
  assert.deepEqual(f.all("telegramLinks"), [bound]);

  const expired = linkCode(await f.call(api.telegram.createLink, createLink, {}));
  await f.patch("telegramLinkCodes", f.all("telegramLinkCodes")[0]._id, { expiresAt: Date.now() - 1 });
  await webhook(telegramUpdate(`/start ${expired}`, 102));
  assert.deepEqual(f.all("telegramLinks"), [bound]);

  const pending = linkCode(await f.call(api.telegram.createLink, createLink, {}));
  const replacement = linkCode(await f.call(api.telegram.createLink, createLink, {}));
  await webhook(telegramUpdate(`/start ${pending}`, 103));
  assert.deepEqual(f.all("telegramLinks"), [bound]);
  await webhook(telegramUpdate(`/start ${replacement}`, 103));
  assert.equal(f.all("telegramLinks").length, 1);
  assert.equal(f.all("telegramLinks")[0].chatId, "103");
  assert.equal((await currentStatus())?.clientEnabled, false);

  const revoked = linkCode(await f.call(api.telegram.createLink, createLink, {}));
  await webhook(telegramUpdate("/stop", 101));
  assert.equal((await currentStatus())?.linked, true);
  assert.equal((await webhook(telegramUpdate("/stop", 103))).status, 200);
  assert.match(sent.at(-1)?.text ?? "", /is unlinked/);
  await webhook(telegramUpdate(`/start ${revoked}`, 104));
  assert.equal((await currentStatus())?.linked, false);

  const relink = linkCode(await f.call(api.telegram.createLink, createLink, {}));
  await webhook(telegramUpdate(`/start ${relink}`));
  await f.call(api.telegram.unlink, unlink, {});
  assert.equal((await currentStatus())?.linked, false);
  assert.equal((await currentStatus())?.clientEnabled, false);
});

test("Telegram delivery honors the role switch and a 403 unlinks only the connection used by the send", async (t) => {
  const f = fixture(t);
  const bind = async (chatId: string) => {
    const code = linkCode(await f.call(api.telegram.createLink, createLink, {}));
    return f.call(internal.telegram.startChat, startChat, { chatId, code });
  };
  await bind("101");

  const attempts: { chat_id: string; text: string; parse_mode?: string }[] = [];
  let resultStatus = 429;
  let relinkDuringFetch = false;
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    attempts.push(JSON.parse(String(init?.body)));
    if (relinkDuringFetch) await bind("102");
    return new Response(null, { status: resultStatus });
  });

  const notification = { userId: owner, role: "tester", text: "Payment sent: 7.00 BRL.", txHash, path: "/app/tester/work" } as const;
  const deliver = () => f.call(internal.telegramSender.send, send, { notification });
  await f.call(api.telegram.setPreferences, setPreferences, { testerEnabled: false });
  await deliver();
  assert.equal(attempts.length, 0);
  await f.call(api.telegram.setPreferences, setPreferences, { testerEnabled: true });

  await deliver();
  assert.equal(f.all("telegramLinks").length, 1);
  assert.equal(attempts[0].parse_mode, undefined);
  assert.deepEqual(attempts[0].text.split("\n"), [
    "Payment sent: 7.00 BRL.", `https://celoscan.io/tx/${txHash}`, "https://corridor.example/app/tester/work",
  ]);
  resultStatus = 403;
  relinkDuringFetch = true;
  await deliver();
  assert.equal(attempts[1].chat_id, "101");
  assert.equal(f.all("telegramLinks")[0].chatId, "102");
  relinkDuringFetch = false;
  await deliver();
  assert.equal(attempts[2].chat_id, "102");
  assert.equal(f.all("telegramLinks").length, 0);
});

type TelegramNotice = Extract<FunctionArgs<typeof internal.telegramSender.send>, { notification: object }>["notification"];

function telegramJobs(f: Fixture) {
  return f.jobs.filter(({ name }) => name === "telegramSender:send")
    .map(({ args }) => (args as { notification: TelegramNotice }).notification);
}

test("a public task alerts linked testers in its country in batches and skips active holds and disabled switches", async (t) => {
  const f = fixture(t);
  await credit(f, 5_000_000n);
  const taskId = await f.call(api.tasks.create, create, {
    ...taskArgs, title: "Check <b>checkout</b>\nhttps://outside.example @outside /stop", visibility: "public",
  });
  const createJob = f.jobs.find(({ name }) => name === "telegram:notifyTaskOpened");
  assert.ok(createJob);

  function signup(name: string, countryCode: "BR" | "NG", testerEnabled?: boolean) {
    return f.put("users", {
      tokenIdentifier: name, name, email: "", authProvider: "password", activeRole: "tester",
      countryCode, telegramTesterEnabled: testerEnabled, createdAt: now, updatedAt: now,
    });
  }
  function connect(userId: Id<"users">) {
    f.put("telegramLinks", { userId, chatId: userId });
  }
  await f.patch("users", owner, { countryCode: "BR" });
  connect(owner);
  const busy = signup("busy", "BR");
  connect(busy);
  f.put("claims", { taskId, testerId: busy, status: "held", nonce: "hold", expiresAt: Date.now() + 60_000, createdAt: now });
  connect(signup("wrong country", "NG"));
  connect(signup("muted", "BR", false));
  for (let i = 0; i < 25; i++) signup(`unlinked-${i}`, "BR");
  const ready = signup("ready", "BR");
  connect(ready);
  f.put("claims", { taskId, testerId: ready, status: "held", nonce: "past", expiresAt: now - 1, createdAt: now });

  const args = createJob.args as FunctionArgs<typeof internal.telegram.notifyTaskOpened>;
  await f.call(internal.telegram.notifyTaskOpened, notifyTaskOpened, args);
  const continuation = f.jobs.filter(({ name }) => name === "telegram:notifyTaskOpened").at(-1);
  assert.ok(continuation && continuation !== createJob);
  assert.equal(telegramJobs(f).length, 1); // Deposit only.
  await f.call(internal.telegram.notifyTaskOpened, notifyTaskOpened, continuation.args as typeof args);
  assert.deepEqual(telegramJobs(f).slice(1), [{
    userId: ready, role: "tester", path: `/app/tester/tasks/${taskId}`,
    text: "New check in your country: Check <b>checkout</b> https∶//outside․example ＠outside ／stop",
  }]);

  await f.call(api.tasks.cancel, cancel, { taskId });
  await f.call(api.tasks.reopen, reopen, { taskId });
  const reopenJob = f.jobs.filter(({ name }) => name === "telegram:notifyTaskOpened").at(-1);
  assert.deepEqual(reopenJob?.args, { taskId, openedAt: f.all("tasks")[0].reopenedAt, cursor: null });
});

test("ledger, expiry, video decisions and payout transitions schedule the correct Telegram notifications", async (t) => {
  const f = fixture(t);
  await credit(f, 10_000_000n);
  const linkOnly = { ...taskArgs, visibility: "link_only" } as const;
  const empty = await f.call(api.tasks.create, create, linkOnly);
  const manual = await f.call(api.tasks.create, create, linkOnly);
  const auto = await f.call(api.tasks.create, create, { ...linkOnly, payoutMode: "auto" });
  assert.ok(f.jobs.every(({ name }) => name !== "telegram:notifyTaskOpened"));

  const expiresAt = now - 1;
  await f.patch("tasks", empty, { expiresAt });
  await f.call(internal.tasks.expireTask, expireTask, { taskId: empty, expiresAt });
  await f.call(internal.tasks.expireTask, expireTask, { taskId: empty, expiresAt });

  await submit(f, manual, "rejected_fraud");
  const review = await submit(f, manual, "needs_review");
  await f.patch("tasks", manual, { expiresAt });
  const rejection = { submissionId: review.submissionId, decision: "reject", reviewNote: "The code is hidden. Check again." } as const;
  await f.call(api.submissions.reviewByOwner, reviewByOwner, rejection);
  await f.call(api.submissions.reviewByOwner, reviewByOwner, rejection);

  const { payoutId } = await submit(f, auto, "approved");
  assert.ok(payoutId);
  const failure = { payoutId, attempt: 1, reason: "Relay unavailable." };
  await f.call(internal.payouts.finishFailed, finishFailed, failure);
  await f.call(internal.payouts.finishFailed, finishFailed, failure);
  await f.call(api.payouts.retry, retry, { payoutId });
  const payoutHash = await settle(f, payoutId, 2);

  const tasks = f.all("tasks");
  const invite = `/t/${tasks.find(({ _id }) => _id === manual)?.linkSecret}`;
  assert.deepEqual(telegramJobs(f), [
    { userId: owner, role: "client", text: "Deposit credited: 10 USDT.", path: "/app/wallet" },
    { userId: owner, role: "client", text: `Your check expired without a tester: ${taskArgs.title}`, path: `/app/tasks/${empty}` },
    { userId: other, role: "tester", text: "Video rejected. The video did not pass verification. You can try again while the check is open.", path: invite },
    { userId: owner, role: "client", text: `A video is ready for your review: ${taskArgs.title}`, path: `/app/tasks/${manual}` },
    { userId: other, role: "tester", text: "Video rejected. The code is hidden. The check has expired.", path: invite },
    { userId: owner, role: "client", text: "Payout failed: Relay unavailable.", path: `/app/tasks/${auto}` },
    { userId: other, role: "tester", text: "Payment sent: 7.00 BRL.", path: "/app/tester/work", txHash: payoutHash },
  ]);
});

const androidTester = {
  os: "android", deviceModel: "Pixel 8", carrier: "Vivo", paymentMethods: ["Pix"], languages: ["Portuguese"],
} as const;

async function setAndroidProfile(f: Fixture) {
  await f.call(api.tester.updateProfile, updateTesterProfile, {
    ...androidTester, countryCode: "BR", paymentMethods: ["Pix"], languages: ["Portuguese"],
  });
}

test("claim checks the attested country, OS, payment methods, and reward in that order", async (t) => {
  const f = fixture(t);
  await credit(f, 3_000_000n);
  const taskId = await f.call(api.tasks.create, create, {
    ...taskArgs, kind: "payment", estMinutes: 10, rewardUsdt: 2, requirements: { os: "ios", paymentMethods: ["Nubank"] },
  });
  f.as(other);
  await setAndroidProfile(f);
  await assert.rejects(
    f.call(api.claims.claimTask, claimTask, { taskId, networkToken: await signClaimNetwork(testSecret, owner, "BR", false) }),
    /Check your network/,
  );
  await assert.rejects(f.claim({ taskId }, "NG"), /Needs a network in its country/);
  await assert.rejects(f.claim({ taskId }), /Needs iPhone/);
  await f.patch("tasks", taskId, { requirements: { os: "android", paymentMethods: ["Nubank"] } });
  await assert.rejects(f.claim({ taskId }), /Needs Nubank/);
  let [item] = await f.call(api.tester.listPublicOpen, listPublicOpen, { countryCode: "BR" });
  assert.deepEqual([item.kind, item.estMinutes, item.forYou, item.reason], ["payment", 10, false, "Needs Nubank"]);
  await f.patch("tasks", taskId, { requirements: { os: "android", paymentMethods: ["Pix"] } });
  await assert.rejects(f.claim({ taskId }), /Unlocks after 3 approved videos/);
  [item] = await f.call(api.tester.listPublicOpen, listPublicOpen, { countryCode: "BR" });
  assert.equal(item.reason, "Unlocks after 3 approved videos");
  assert.equal(f.all("claims").length, 0);
});

test("New can hold one task, Trusted can hold three, and expired holds do not block claims", async (t) => {
  const f = fixture(t);
  await credit(f, 6_000_000n);
  const tasks = [];
  for (let n = 0; n < 4; n++) tasks.push(await f.call(api.tasks.create, create, taskArgs));
  f.as(other);
  const first = await f.claim({ taskId: tasks[0] });
  await assert.rejects(f.claim({ taskId: tasks[1] }), { message: HOLD_LIMIT });
  await f.patch("users", other, {
    testerStats: { videosSent: 3, videosApproved: 3, totalEarnedUnits: 0, pendingUnits: 0 },
  });
  await f.claim({ taskId: tasks[1] });
  await f.claim({ taskId: tasks[2] });
  await assert.rejects(f.claim({ taskId: tasks[3] }), { message: HOLD_LIMIT });
  await f.patch("claims", first.claimId, { expiresAt: Date.now() - 1 });
  assert.equal((await f.claim({ taskId: tasks[3] })).taskId, tasks[3]);
});

test("guest invitations work for empty requirements and require sign-in for either kind of requirement", async (t) => {
  const f = fixture(t);
  await credit(f, 4_500_000n);
  const invite = { ...taskArgs, visibility: "link_only" } as const;
  const open = await f.call(api.tasks.create, create, { ...invite, requirements: { paymentMethods: [] } });
  const ios = await f.call(api.tasks.create, create, { ...invite, requirements: { os: "ios" } });
  const pix = await f.call(api.tasks.create, create, { ...invite, requirements: { paymentMethods: ["Pix"] } });
  const link = (taskId: Id<"tasks">) => f.all("tasks").find(({ _id }) => _id === taskId)?.linkSecret;
  f.as(undefined);
  await assert.rejects(f.claim({ linkSecret: link(ios) }), /Sign in with a tester profile/);
  await assert.rejects(f.claim({ linkSecret: link(pix) }), /Sign in with a tester profile/);
  const result = await f.claim({ linkSecret: link(open) });
  assert.match(result.claimAccessToken ?? "", /^[a-f0-9]{64}$/);
  assert.equal(f.all("claims")[0]?.testerId, undefined);
});

test("reputation, earnings, and the owner card stay in sync with reviews and paid retries", async (t) => {
  const f = fixture(t);
  await credit(f, 7_500_000n);
  f.as(other);
  await setAndroidProfile(f);
  f.as(owner);
  const profile = async () => {
    f.as(other);
    const result = await f.call(api.tester.getProfile, getProfile, {});
    f.as(owner);
    return result?.reputation;
  };
  const earnings = async () => {
    f.as(other);
    const result = await f.call(api.tester.getEarnings, getEarnings, {});
    f.as(owner);
    return result;
  };
  const taskId = await f.call(api.tasks.create, create, taskArgs);
  const first = await submit(f, taskId, "needs_review");
  assert.equal((await earnings())?.pendingUsd, 1.5);
  await f.call(api.submissions.reviewByOwner, reviewByOwner, { submissionId: first.submissionId, decision: "reject", reviewNote: "No code on screen." });
  assert.equal((await earnings())?.pendingUsd, 0);
  const approvals: Id<"submissions">[] = [];
  for (let n = 1; n <= 4; n++) {
    const id = n === 1 ? taskId : await f.call(api.tasks.create, create, taskArgs);
    const submission = await submit(f, id, "approved");
    approvals.push(submission.submissionId);
    const args = { submissionId: submission.submissionId, decision: "approve" } as const;
    const payoutId = await f.call(api.submissions.reviewByOwner, reviewByOwner, args);
    assert.ok(payoutId);
    assert.equal(await f.call(api.submissions.reviewByOwner, reviewByOwner, args), payoutId);
    await settle(f, payoutId, 1);
    assert.deepEqual(await profile(), {
      videosSent: n + 1, videosApproved: n, approvalRate: n / (n + 1), totalEarnedUsd: n * 1.5,
      level: n === 4 ? "trusted" : "new",
    });
  }
  assert.deepEqual(await earnings(), {
    corridor: "wBRL", weekUsd: 6, allTimeUsd: 6, pendingUsd: 0, weekLocal: 28, allTimeLocal: 28,
  });
  const reports = await f.call(api.tasks.listCheckReports, listCheckReports, {});
  assert.equal(reports.length, 5);
  assert.deepEqual(reports.find(({ submissionId }) => submissionId === approvals[0])?.tester, {
    handle: "Tester", level: "trusted", approvalRate: 0.8, videosApproved: 4,
  });
  await f.patch("users", other, { testerStats: undefined });
  const [legacyPayout] = f.all("payouts");
  await f.patch("payouts", legacyPayout._id, { testerId: undefined });
  assert.deepEqual(await earnings(), {
    corridor: "wBRL", weekUsd: 6, allTimeUsd: 6, pendingUsd: 0, weekLocal: 28, allTimeLocal: 28,
  });
  const stats = await f.call(internal.users.recomputeTesterStats, recomputeTesterStats, { testerId: other });
  assert.deepEqual(stats, { videosSent: 5, videosApproved: 4, totalEarnedUnits: 6_000_000, pendingUnits: 0 });
  assert.ok(f.all("payouts").every(({ testerId }) => testerId === other));
  f.as(other);
  assert.deepEqual(await f.call(api.tasks.listCheckReports, listCheckReports, {}), []);
});

test("match counts aggregate only active profiles with all requirements and touch is rate limited", async (t) => {
  const f = fixture(t);
  const activeAt = Date.now() - 2 * 60 * 60 * 1000;
  const setup = { ...androidTester, paymentMethods: ["Pix"], languages: ["Portuguese"] };
  function add(name: string, patch: Partial<Doc<"users">> = {}) {
    return f.put("users", {
      tokenIdentifier: name, email: `${name}@example.test`, name, activeRole: "tester", authProvider: "google",
      countryCode: "BR", lastSeenAt: activeAt, testerProfile: setup, createdAt: now, updatedAt: now, ...patch,
    });
  }
  add("match");
  add("ios", { testerProfile: { ...setup, os: "ios" } });
  add("no-pix", { testerProfile: { ...setup, paymentMethods: [] } });
  add("inactive", { lastSeenAt: Date.now() - ACTIVE_TESTER_MS - 100 });
  add("wrong-country", { countryCode: "AR" });
  add("no-profile", { testerProfile: undefined });
  const count = (requirements: FunctionArgs<typeof api.tasks.countMatchingTesters>["requirements"]) =>
    f.call(api.tasks.countMatchingTesters, countMatchingTesters, { countryCode: "BR", requirements });
  assert.equal(await count({}), 3);
  assert.equal(await count({ paymentMethods: ["Pix"] }), 2);
  assert.equal(await count({ os: "android", paymentMethods: ["Pix"] }), 1);
  assert.equal(await count({ os: "ios", paymentMethods: ["Nubank"] }), 0);
  await assert.rejects(count({ paymentMethods: ["GoPay"] }), /available in the task country/);

  const stale = add("now-active", { lastSeenAt: undefined });
  await f.patch("users", stale, { tokenIdentifier: stale });
  f.as(stale);
  await f.call(api.users.touchTester, touchTester, {});
  const touched = f.all("users").find(({ _id }) => _id === stale)?.lastSeenAt;
  assert.ok(touched && touched > activeAt);
  await f.patch("users", stale, { lastSeenAt: touched - 10 });
  await f.call(api.users.touchTester, touchTester, {});
  assert.equal(f.all("users").find(({ _id }) => _id === stale)?.lastSeenAt, touched - 10);
  assert.equal(await count({ os: "android", paymentMethods: ["Pix"] }), 2);
  f.as(undefined);
  await assert.rejects(count({}), /Sign in/);
});

test("task creation requires the payout corridor for the target country", async (t) => {
  const f = fixture(t);
  await credit(f, 1_500_000n);
  await assert.rejects(f.call(api.tasks.create, create, {
    ...taskArgs, targetCountryCode: "BR", corridor: "cNGN",
  }), /payout token for the task country/);
  assert.equal(f.all("tasks").length, 0);
  const taskId = await f.call(api.tasks.create, create, { ...taskArgs, targetCountryCode: "NG", corridor: "cNGN" });
  assert.equal(f.all("tasks").find(({ _id }) => _id === taskId)?.corridor, "cNGN");
});

test("task creation bounds checklist steps for the verifier budget", async (t) => {
  const f = fixture(t);
  await credit(f, 1_500_000n);
  const steps = (count: number) => Array.from({ length: count }, (_, index) => `Step ${index + 1}`).join("\n");
  await assert.rejects(f.call(api.tasks.create, create, { ...taskArgs, checklistPrompt: steps(11) }), /at most 10 steps/);
  await assert.rejects(f.call(api.tasks.create, create, { ...taskArgs, checklistPrompt: "x".repeat(241) }), /240 characters each/);
  const taskId = await f.call(api.tasks.create, create, { ...taskArgs, checklistPrompt: `${steps(9)}\n${"x".repeat(240)}` });
  assert.equal(f.all("tasks").find(({ _id }) => _id === taskId)?.checklistPrompt.split("\n").length, 10);
});

test("task creation validates country payment methods and older task reads supply defaults", async (t) => {
  const f = fixture(t);
  await credit(f, 1_500_000n);
  await assert.rejects(f.call(api.tasks.create, create, {
    ...taskArgs, requirements: { paymentMethods: ["GoPay"] },
  }), /available in the task country/);
  const taskId = await f.call(api.tasks.create, create, taskArgs);
  await f.patch("tasks", taskId, { kind: undefined, estMinutes: undefined, requirements: undefined });
  const detail = await f.call(api.tasks.getMineById, getMineById, { taskId });
  assert.deepEqual([detail.kind, detail.estMinutes, detail.requirements], ["other", 5, {}]);
  f.as(other);
  const task = await f.call(api.tester.getPublicTaskById, getPublicTaskById, { taskId });
  assert.deepEqual([task?.kind, task?.estMinutes, task?.requirements], ["other", 5, {}]);
});

test("submission writes only signed step results and returns them to the owner and submitting tester", async (t) => {
  const f = fixture(t);
  await credit(f, 1_500_000n);
  const taskId = await f.call(api.tasks.create, create, taskArgs);
  const signed = {
    stepResults: [{ step: 0, passed: null, note: "Checkout was unclear." }],
    recordingFacts: { city: "São Paulo", timeZone: "America/Sao_Paulo" },
  };
  const { submissionId } = await submit(f, taskId, "needs_review", {
    signed, forged: { stepResults: [{ step: 0, passed: true }] },
  });
  const [report] = await f.call(api.tasks.listCheckReports, listCheckReports, {});
  assert.deepEqual([report.submissionId, report.steps, report.recording], [submissionId, signed.stepResults, signed.recordingFacts]);
  assert.equal((await f.call(api.tester.getPublicTaskById, getPublicTaskById, { taskId }))?.submission, null);
  f.as(other);
  const view = await f.call(api.tester.getPublicTaskById, getPublicTaskById, { taskId });
  assert.deepEqual(view?.submission?.stepResults, signed.stepResults);
});

test("Telegram skips profiled testers who do not meet task requirements or level", async (t) => {
  const f = fixture(t);
  await credit(f, 2_000_000n);
  const taskId = await f.call(api.tasks.create, create, {
    ...taskArgs, rewardUsdt: 2, requirements: { os: "android", paymentMethods: ["Pix"] },
  });
  const trusted = { videosSent: 3, videosApproved: 3, totalEarnedUnits: 0, pendingUnits: 0 };
  function linkedProfile(name: string, testerStats?: Doc<"users">["testerStats"], os: "android" | "ios" = "android") {
    const userId = f.put("users", {
      tokenIdentifier: name, email: "", name, activeRole: "tester", authProvider: "google",
      countryCode: "BR", testerStats, createdAt: now, updatedAt: now,
      testerProfile: { ...androidTester, os, paymentMethods: ["Pix"], languages: ["Portuguese"] },
    });
    f.put("telegramLinks", { userId, chatId: userId });
    return userId;
  }
  const match = linkedProfile("match", trusted);
  linkedProfile("wrong level");
  linkedProfile("wrong OS", trusted, "ios");
  const [task] = f.all("tasks");
  await f.call(internal.telegram.notifyTaskOpened, notifyTaskOpened, { taskId, openedAt: task.createdAt, cursor: null });
  const taskMessages = telegramJobs(f).filter(({ path }) => path === `/app/tester/tasks/${taskId}`);
  assert.deepEqual(taskMessages.map(({ userId }) => userId), [match]);
});
