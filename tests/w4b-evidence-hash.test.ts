import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { hashAccessToken } from "../convex/lib/auth";
import { isAcceptedEvidenceHash } from "../convex/submissions";

const now = Date.now();
const taskId = "task" as Id<"tasks">;
const claimId = "claim" as Id<"claims">;
const guestToken = "a".repeat(64);
const acceptedHash = "c".repeat(64);
const otherHash = "d".repeat(64);

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;

function fixture(t: TestContext) {
  const rows = new Map<string, Row[]>();
  let count = 0;
  const stored = (table: string) => rows.get(table) ?? [];
  const insert = (table: string, data: object, id = `${table}-${++count}`) => {
    rows.set(table, [...stored(table), { ...data, _id: id, _creationTime: now + count }]);
    return id;
  };
  const db = {
    get: async (table: string, id: string) => stored(table).find((row) => row._id === id) ?? null,
    insert,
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
  } as unknown as QueryCtx;
  return { ctx, insert };
}

async function seedGuestClaim(f: ReturnType<typeof fixture>, expiresAt = now + 300_000) {
  const claim: Doc<"claims"> = {
    _id: claimId, _creationTime: now, taskId, nonce: "CQ-TEST-2345", status: "held",
    expiresAt, createdAt: now, guestAccessHash: await hashAccessToken(guestToken),
  };
  f.insert("claims", claim, claimId);
  f.insert("tasks", { _id: taskId, status: "claimed", activeClaimId: claimId, expiresAt: now + 3_600_000 }, taskId);
  return claim;
}

function submission(hash: string, extra: Record<string, unknown> = {}) {
  return {
    taskId, claimId, testerHandle: "Tester", testerWallet: "0x2222222222222222222222222222222222222222",
    testerNotes: "Checked.", videoStorageId: "storage-1", videoMimeType: "video/mp4", videoSizeBytes: 4,
    videoSha256: hash, verdictStatus: "needs_review", verdictChecks: [], createdAt: now,
    ...extra,
  };
}

function callQuery(ctx: QueryCtx, args: FunctionArgs<typeof api.submissions.isAcceptedEvidenceHash>) {
  const registered = isAcceptedEvidenceHash as unknown as {
    _handler(context: QueryCtx, input: FunctionArgs<typeof api.submissions.isAcceptedEvidenceHash>): Promise<boolean>;
  };
  return registered._handler(ctx, args);
}

test("the evidence hash query refuses without claim access", async (t) => {
  const f = fixture(t);
  await seedGuestClaim(f);
  await assert.rejects(callQuery(f.ctx, { claimId, videoSha256: acceptedHash }), /Claim not found/);
  await assert.rejects(
    callQuery(f.ctx, { claimId, claimAccessToken: "b".repeat(64), videoSha256: acceptedHash }),
    /Claim not found/,
  );
});

test("the evidence hash query refuses a claim that can no longer submit", async (t) => {
  const f = fixture(t);
  await seedGuestClaim(f, now - 1);
  await assert.rejects(
    callQuery(f.ctx, { claimId, claimAccessToken: guestToken, videoSha256: acceptedHash }),
    /Claim not found/,
  );
});

test("the evidence hash query rejects malformed hashes", async (t) => {
  const f = fixture(t);
  await seedGuestClaim(f);
  await assert.rejects(
    callQuery(f.ctx, { claimId, claimAccessToken: guestToken, videoSha256: "C".repeat(64) }),
    /SHA-256 is invalid/,
  );
  await assert.rejects(
    callQuery(f.ctx, { claimId, claimAccessToken: guestToken, videoSha256: "abc" }),
    /SHA-256 is invalid/,
  );
});

test("the evidence hash query returns true only for an accepted hash", async (t) => {
  const f = fixture(t);
  await seedGuestClaim(f);
  const ask = (videoSha256: string) => callQuery(f.ctx, { claimId, claimAccessToken: guestToken, videoSha256 });

  assert.equal(await ask(acceptedHash), false);

  f.insert("submissions", submission(acceptedHash, { reviewDecision: "rejected" }));
  assert.equal(await ask(acceptedHash), false, "a rejected video is not accepted evidence");

  f.insert("submissions", submission(otherHash, { verdictStatus: "approved" }));
  assert.equal(await ask(otherHash), false, "an approved verdict without a payout or decision is not accepted yet");

  f.insert("submissions", submission(acceptedHash, { reviewDecision: "approved" }));
  assert.equal(await ask(acceptedHash), true, "an approved video counts as accepted");
  assert.equal(await ask(otherHash), false, "a different hash is not accepted");
});

test("the evidence hash query ignores pending evidence and counts paid evidence", async (t) => {
  const f = fixture(t);
  await seedGuestClaim(f);
  const ask = (videoSha256: string) => callQuery(f.ctx, { claimId, claimAccessToken: guestToken, videoSha256 });

  f.insert("submissions", submission(acceptedHash));
  assert.equal(await ask(acceptedHash), false, "a video still waiting for review is not accepted");

  const paidId = f.insert("submissions", submission(otherHash, { verdictStatus: "approved" }));
  f.insert("payouts", { submissionId: paidId, status: "paid" });
  assert.equal(await ask(otherHash), true, "a paid video counts as accepted even without a decision");
});
