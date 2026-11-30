import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { hashAccessToken } from "../convex/lib/auth";
import { submitForClaim } from "../convex/submissions";
import { signTesterVerification } from "../src/lib/tester-verification";

const secret = "test-verification-key";
const now = Date.now();
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const claimId = "claim" as Id<"claims">;
const guestToken = "a".repeat(64);
const testerWallet = "0x2222222222222222222222222222222222222222";

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type SubmitArgs = FunctionArgs<typeof api.submissions.submitForClaim>;
type SubmitResult = FunctionReturnType<typeof api.submissions.submitForClaim>;

function fixture(t: TestContext) {
  const previous = process.env.TESTER_VERIFICATION_SECRET;
  process.env.TESTER_VERIFICATION_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.TESTER_VERIFICATION_SECRET;
    else process.env.TESTER_VERIFICATION_SECRET = previous;
  });

  const rows = new Map<string, Row[]>();
  let count = 0;
  const stored = (table: string) => rows.get(table) ?? [];
  const insert = (table: string, data: object, id = `${table}-${++count}`) => {
    rows.set(table, [...stored(table), { ...data, _id: id, _creationTime: now + count }]);
    return id;
  };
  const db = {
    get: async (table: string, id: string) => stored(table).find((row) => row._id === id) ?? null,
    system: { get: async (_table: string, id: string) => stored("_storage").find((row) => row._id === id) ?? null },
    insert,
    patch: async (table: string, id: string, patch: object) => {
      rows.set(table, stored(table).map((row) => row._id === id ? { ...row, ...patch } : row));
    },
    query(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((row) => row[field] === value); return range; },
      };
      const builder = {
        field: (name: string) => name,
        eq: (field: string, value: unknown): ((row: Row) => boolean) => (row) => row[field] === value,
        and: (...predicates: ((row: Row) => boolean)[]): ((row: Row) => boolean) =>
          (row) => predicates.every((predicate) => predicate(row)),
        or: (...predicates: ((row: Row) => boolean)[]): ((row: Row) => boolean) =>
          (row) => predicates.some((predicate) => predicate(row)),
      };
      const matches = () => stored(table).filter((row) => filters.every((filter) => filter(row)));
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        filter(apply: (input: typeof builder) => (row: Row) => boolean) { filters.push(apply(builder)); return query; },
        first: async () => matches()[0] ?? null,
        unique: async () => matches()[0] ?? null,
        async *[Symbol.asyncIterator]() { yield* matches(); },
      };
      return query;
    },
  };
  const ctx = {
    db,
    auth: { getUserIdentity: async () => null },
    scheduler: { runAfter: async () => {}, runAt: async () => {} },
  } as unknown as MutationCtx;

  return {
    ctx,
    insert,
    all: (table: string) => stored(table),
  };
}

function callSubmit(ctx: MutationCtx, args: SubmitArgs): Promise<SubmitResult> {
  const registered = submitForClaim as unknown as {
    _handler(context: MutationCtx, input: SubmitArgs): Promise<SubmitResult>;
  };
  return registered._handler(ctx, args);
}

async function assertSubmitRepeat(t: TestContext, replayed: boolean) {
  const f = fixture(t);
  const task: Doc<"tasks"> = {
    _id: taskId, _creationTime: now, title: "Check checkout", targetUrl: "https://example.test/",
    ownerId, targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Confirm the price",
    rewardUsdt: 1, visibility: "link_only", linkSecret: "b".repeat(64), payoutMode: "manual",
    proofRequirement: "video_required", status: "claimed", activeClaimId: claimId,
    expiresAt: now + 600_000, createdAt: now, updatedAt: now,
  };
  const claim: Doc<"claims"> = {
    _id: claimId, _creationTime: now, taskId, nonce: "CQ-TEST-2345", status: "held",
    expiresAt: now + 600_000, createdAt: now, guestAccessHash: await hashAccessToken(guestToken),
  };
  f.insert("tasks", task, taskId);
  f.insert("claims", claim, claimId);

  const videoSha256 = "c".repeat(64);
  if (replayed) f.insert("submissions", { videoSha256, reviewDecision: "approved" });
  const videoMimeType = "video/mp4";
  const videoSizeBytes = 4;
  const videoStorageId = f.insert("_storage", {
    sha256: videoSha256, size: videoSizeBytes, contentType: videoMimeType,
  }) as Id<"_storage">;
  const args = {
    claimId,
    claimAccessToken: guestToken,
    testerHandle: "Tester",
    testerWallet,
    testerNotes: "Checked the checkout.",
    videoStorageId,
    videoMimeType,
    videoSizeBytes,
    videoDurationSec: 8,
    videoSha256,
    verdictStatus: "needs_review" as const,
    verdictChecks: [{ id: "duplicate_hash", label: "Unique", passed: true, severity: "hard" as const, detail: "New video." }],
    stepResults: [{ step: 0, passed: true, atSec: 2 }],
  };
  const verificationToken = await signTesterVerification(secret, {
    ...args,
    missionNonce: claim.nonce,
    missionExpiresAt: claim.expiresAt,
    expectedCountryCode: task.targetCountryCode,
    targetUrl: task.targetUrl,
    checklistPrompt: task.checklistPrompt,
    corridor: task.corridor,
    rewardUsdt: task.rewardUsdt,
  });
  const submitArgs = { ...args, verificationToken };

  const first = await callSubmit(f.ctx, submitArgs);
  assert.equal(first.verdictStatus, replayed ? "rejected_fraud" : "needs_review");
  const repeat = await callSubmit(f.ctx, submitArgs);
  assert.deepEqual(repeat, first);
  assert.equal(f.all("submissions").filter((entry) => entry.claimId === claimId).length, 1);

  const differentHashStorageId = f.insert("_storage", {
    sha256: "d".repeat(64), size: videoSizeBytes, contentType: videoMimeType,
  }) as Id<"_storage">;
  await assert.rejects(callSubmit(f.ctx, {
    ...submitArgs, videoStorageId: differentHashStorageId, videoSha256: "d".repeat(64),
  }), /This claim is no longer active/);
  await assert.rejects(callSubmit(f.ctx, {
    ...submitArgs, testerWallet: "0x3333333333333333333333333333333333333333",
  }), /This claim is no longer active/);
  await assert.rejects(callSubmit(f.ctx, {
    ...submitArgs, stepResults: [{ step: 0, passed: false, atSec: 2 }],
  }), /This claim is no longer active/);
}

test("an exact submit retry recovers the submission without accepting a changed artifact or wallet", (t) =>
  assertSubmitRepeat(t, false));

test("an exact submit retry recovers a replay rejection written at commit", (t) =>
  assertSubmitRepeat(t, true));
