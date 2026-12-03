import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { expireClaim } from "../convex/claims";
import { hashAccessToken } from "../convex/lib/auth";
import { hasReachedClaimLimit, SUBMISSION_GRACE_MS } from "../convex/lib/claims";
import { generateUploadUrlForClaim, submitForClaim } from "../convex/submissions";
import { beginVerificationUpload, releaseVerification, reserveVerification } from "../convex/tester";
import { CORRIDOR_TOKENS, CELO_CONTRACTS } from "../src/lib/celo-config";
import { signTesterVerification } from "../src/lib/tester-verification";
import { signVerificationRelease } from "../src/lib/verification-release";

const now = Date.now();
const secret = "test-verification-key";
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
  let currentTime = now;
  const realNow = Date.now;
  Date.now = () => currentTime;
  t.after(() => { Date.now = realNow; });

  const rows = new Map<string, Row[]>();
  let count = 0;
  const stored = (table: string) => rows.get(table) ?? [];
  const insert = (table: string, data: object, id = `${table}-${++count}`) => {
    rows.set(table, [...stored(table), { ...data, _id: id, _creationTime: now + count }]);
    return id;
  };
  const db = {
    get: async (table: string, id: string) => stored(table).find((row) => row._id === id) ?? null,
    normalizeId: (_table: string, id: string) => id,
    system: { get: async (_table: string, id: string) => stored("_storage").find((row) => row._id === id) ?? null },
    insert,
    patch: async (table: string, id: string, patch: object) => {
      rows.set(table, stored(table).map((row) => row._id === id ? { ...row, ...patch } : row));
    },
    query(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((row) => row[field] === value); return range; },
        gte(field: string, value: number) { filters.push((row) => Number(row[field]) >= value); return range; },
        gt(field: string, value: number) { filters.push((row) => Number(row[field]) > value); return range; },
      };
      const builder = {
        field: (name: string) => name,
        eq: (field: string, value: unknown): ((row: Row) => boolean) => (row) => row[field] === value,
        and: (...predicates: ((row: Row) => boolean)[]): ((row: Row) => boolean) =>
          (row) => predicates.every((predicate) => predicate(row)),
        or: (...predicates: ((row: Row) => boolean)[]): ((row: Row) => boolean) =>
          (row) => predicates.some((predicate) => predicate(row)),
      };
      let ascending = true;
      const matches = () => {
        const matching = stored(table).filter((row) => filters.every((filter) => filter(row)));
        return ascending ? matching : [...matching].reverse();
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        filter(apply: (input: typeof builder) => (row: Row) => boolean) { filters.push(apply(builder)); return query; },
        order(direction: string) { if (direction === "desc") ascending = false; return query; },
        collect: async () => matches(),
        take: async (limit: number) => matches().slice(0, limit),
        first: async () => matches()[0] ?? null,
        unique: async () => matches()[0] ?? null,
        async *[Symbol.asyncIterator]() { yield* matches(); },
      };
      return query;
    },
  };
  const jobs: { time?: number; delay?: number; args: unknown }[] = [];
  const ctx = {
    db,
    auth: { getUserIdentity: async () => null },
    storage: {
      generateUploadUrl: async () => "https://upload.example/url",
      getUrl: async (id: Id<"_storage">) => `https://storage.example/${id}`,
    },
    scheduler: {
      runAt: async (time: number, _ref: unknown, args: unknown) => { jobs.push({ time, args }); },
      runAfter: async (delay: number, _ref: unknown, args: unknown) => { jobs.push({ delay, args }); },
    },
  } as unknown as MutationCtx;

  return {
    ctx, db, jobs, insert,
    advance: (ms: number) => { currentTime += ms; },
    all: (table: string) => stored(table),
  };
}

async function seedHeldClaim(f: ReturnType<typeof fixture>, patch: Partial<Doc<"claims">> = {}) {
  const task: Doc<"tasks"> = {
    _id: taskId, _creationTime: now, title: "Check checkout", targetUrl: "https://example.test/",
    ownerId, targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Confirm the price",
    rewardUsdt: 1, visibility: "link_only", linkSecret: "b".repeat(64), payoutMode: "manual",
    proofRequirement: "video_required", status: "claimed", activeClaimId: claimId,
    expiresAt: now + 3_600_000, createdAt: now, updatedAt: now,
  };
  const claim: Doc<"claims"> = {
    _id: claimId, _creationTime: now, taskId, nonce: "CQ-TEST-2345", status: "held",
    expiresAt: now + 300_000, createdAt: now, guestAccessHash: await hashAccessToken(guestToken),
    ...patch,
  };
  f.insert("tasks", task, taskId);
  f.insert("claims", claim, claimId);
  return { task, claim };
}

function submitArgs(overrides: Partial<SubmitArgs> = {}): SubmitArgs {
  return {
    claimId,
    claimAccessToken: guestToken,
    testerHandle: "Tester",
    testerWallet,
    testerNotes: "Checked the checkout.",
    videoStorageId: "storage-1" as Id<"_storage">,
    videoMimeType: "video/mp4",
    videoSizeBytes: 4,
    videoDurationSec: 8,
    videoSha256: "c".repeat(64),
    verdictStatus: "needs_review",
    verdictChecks: [],
    verificationToken: "0".repeat(64),
    ...overrides,
  };
}

function callSubmit(ctx: MutationCtx, args: SubmitArgs): Promise<SubmitResult> {
  const registered = submitForClaim as unknown as {
    _handler(context: MutationCtx, input: SubmitArgs): Promise<SubmitResult>;
  };
  return registered._handler(ctx, args);
}

function callGenerateUploadUrl(ctx: MutationCtx) {
  const registered = generateUploadUrlForClaim as unknown as {
    _handler(context: MutationCtx, input: FunctionArgs<typeof api.submissions.generateUploadUrlForClaim>): Promise<string>;
  };
  return registered._handler(ctx, { claimId, claimAccessToken: guestToken });
}

function callReserveVerification(ctx: MutationCtx) {
  const registered = reserveVerification as unknown as {
    _handler(
      context: MutationCtx,
      input: FunctionArgs<typeof api.tester.reserveVerification>,
    ): Promise<FunctionReturnType<typeof api.tester.reserveVerification>>;
  };
  return registered._handler(ctx, { claimId, claimAccessToken: guestToken, missionNonce: "CQ-TEST-2345" });
}

function callBeginVerificationUpload(ctx: MutationCtx) {
  const registered = beginVerificationUpload as unknown as {
    _handler(
      context: MutationCtx,
      input: FunctionArgs<typeof api.tester.beginVerificationUpload>,
    ): Promise<FunctionReturnType<typeof api.tester.beginVerificationUpload>>;
  };
  return registered._handler(ctx, { claimId, claimAccessToken: guestToken, missionNonce: "CQ-TEST-2345" });
}

function callReleaseVerification(ctx: MutationCtx, attempt: number, signature: string) {
  const registered = releaseVerification as unknown as {
    _handler(context: MutationCtx, input: FunctionArgs<typeof api.tester.releaseVerification>): Promise<boolean>;
  };
  return registered._handler(ctx, { claimId, attempt, signature });
}

function callExpireClaim(ctx: MutationCtx) {
  const registered = expireClaim as unknown as {
    _handler(context: MutationCtx, input: { claimId: Id<"claims"> }): Promise<void>;
  };
  return registered._handler(ctx, { claimId });
}

async function signedSubmitArgs(
  f: ReturnType<typeof fixture>, task: Doc<"tasks">, claim: Doc<"claims">, overrides: Partial<SubmitArgs> = {},
): Promise<SubmitArgs> {
  const videoSha256 = "c".repeat(64);
  const videoStorageId = f.insert("_storage", {
    sha256: videoSha256, size: 4, contentType: "video/mp4",
  }) as Id<"_storage">;
  const args = submitArgs({ videoStorageId, videoSha256, ...overrides });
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
  return { ...args, verificationToken };
}

test("submission rejects settlement contract wallets before storing evidence", async (t) => {
  const f = fixture(t);
  await seedHeldClaim(f);
  for (const reserved of [CORRIDOR_TOKENS.wBRL.address, CELO_CONTRACTS.TEXTILE_REACTOR, CELO_CONTRACTS.USDT]) {
    await assert.rejects(callSubmit(f.ctx, submitArgs({ testerWallet: reserved })), /payout address is unavailable/i);
  }
  assert.equal(f.all("submissions").length, 0);
  assert.equal(f.all("claims")[0]?.status, "held");
});

test("a reserved verification can finish uploading inside its one submission grace", async (t) => {
  const f = fixture(t);
  const { task, claim } = await seedHeldClaim(f);
  const { completionExpiresAt } = await callBeginVerificationUpload(f.ctx);
  assert.equal(completionExpiresAt, claim.expiresAt + SUBMISSION_GRACE_MS);
  assert.equal(f.all("claims")[0].verificationAttempts, undefined);
  assert.equal(f.all("claims")[0].submissionGraceExpiresAt, completionExpiresAt);
  const args = await signedSubmitArgs(f, task, claim);

  f.advance(301_000);
  assert.deepEqual(await callBeginVerificationUpload(f.ctx), { completionExpiresAt });
  const reserved = await callReserveVerification(f.ctx);
  assert.equal(reserved.attempt, 1);
  assert.equal(reserved.missionExpiresAt, claim.expiresAt);
  assert.equal(reserved.completionExpiresAt, completionExpiresAt);
  assert.equal(await callGenerateUploadUrl(f.ctx), "https://upload.example/url");
  const result = await callSubmit(f.ctx, args);
  assert.equal(result.taskStatus, "in_review");
  assert.equal(f.all("submissions").length, 1);
  assert.equal(f.all("claims")[0]?.status, "submitted");
});

test("only a server-signed release returns the newest verification attempt, once", async (t) => {
  const f = fixture(t);
  await seedHeldClaim(f);
  const { attempt } = await callReserveVerification(f.ctx);
  assert.equal(attempt, 1);

  assert.equal(await callReleaseVerification(f.ctx, attempt, "0".repeat(64)), false);
  assert.equal(f.all("claims")[0]?.verificationAttempts, 1);
  const signature = await signVerificationRelease(secret, claimId, attempt);
  assert.equal(await callReleaseVerification(f.ctx, attempt, signature), true);
  assert.equal(f.all("claims")[0]?.verificationAttempts, 0);
  assert.equal(await callReleaseVerification(f.ctx, attempt, signature), false);
  assert.equal(f.all("claims")[0]?.verificationAttempts, 0);
});

test("submission and new verification stop at the end of the grace", async (t) => {
  const f = fixture(t);
  const { task, claim } = await seedHeldClaim(f);
  await callReserveVerification(f.ctx);
  const args = await signedSubmitArgs(f, task, claim);
  f.advance(301_000 + SUBMISSION_GRACE_MS);

  await assert.rejects(callGenerateUploadUrl(f.ctx), /no longer active/);
  await assert.rejects(callSubmit(f.ctx, args), /no longer active/);
  await assert.rejects(callReserveVerification(f.ctx), /no longer active/);
  assert.equal(f.all("submissions").length, 0);
});

test("an expired claim without a reserved verification gets no submission grace", async (t) => {
  const f = fixture(t);
  const { task, claim } = await seedHeldClaim(f, { expiresAt: Date.now() - 1 });
  const args = await signedSubmitArgs(f, task, claim);

  await assert.rejects(callBeginVerificationUpload(f.ctx), /no longer active/);
  await assert.rejects(callReserveVerification(f.ctx), /no longer active/);
  await assert.rejects(callGenerateUploadUrl(f.ctx), /no longer active/);
  await assert.rejects(callSubmit(f.ctx, args), /no longer active/);
  assert.equal(f.all("submissions").length, 0);
});

test("the hold limit counts both recording time and active submission grace", async (t) => {
  const f = fixture(t);
  const testerId = "tester" as Id<"users">;
  f.insert("claims", { testerId, status: "held", expiresAt: now + 5_000 });
  f.insert("claims", { testerId, status: "held", expiresAt: now - 5_000, submissionGraceExpiresAt: now + 2_000 });
  f.insert("claims", { testerId, status: "held", expiresAt: now - 6_000 });
  f.insert("claims", { testerId, status: "released", expiresAt: now + 5_000 });
  f.insert("claims", { testerId: ownerId, status: "held", expiresAt: now + 5_000 });

  assert.equal(await hasReachedClaimLimit(f.ctx, testerId, 2, now), true);
  assert.equal(await hasReachedClaimLimit(f.ctx, testerId, 3, now), false);
  assert.equal(await hasReachedClaimLimit(f.ctx, testerId, 2, now + 2_000), false);
});

test("claim expiry waits for the grace and then releases the task", async (t) => {
  const f = fixture(t);
  const { claim } = await seedHeldClaim(f);
  await callReserveVerification(f.ctx);
  await callReserveVerification(f.ctx);
  assert.equal(f.all("claims")[0]?.submissionGraceExpiresAt, claim.expiresAt + SUBMISSION_GRACE_MS);
  f.advance(301_000);

  await callExpireClaim(f.ctx);
  assert.equal(f.all("claims")[0]?.status, "held");
  assert.equal(f.all("tasks")[0]?.status, "claimed");
  assert.deepEqual(f.jobs.map((job) => job.time), [claim.expiresAt + SUBMISSION_GRACE_MS]);

  f.advance(SUBMISSION_GRACE_MS);
  await callExpireClaim(f.ctx);
  assert.equal(f.all("claims")[0]?.status, "expired");
  assert.equal(f.all("tasks")[0]?.status, "open");
  assert.equal(f.all("tasks")[0]?.activeClaimId, undefined);
});
