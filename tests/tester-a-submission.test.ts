import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { hashAccessToken } from "../convex/lib/auth";
import { submitForClaim } from "../convex/submissions";
import { CORRIDOR_TOKENS, CELO_CONTRACTS } from "../src/lib/celo-config";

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
  process.env.TESTER_VERIFICATION_SECRET = "test-verification-key";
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

  return { ctx, db, jobs, insert, all: (table: string) => stored(table) };
}

async function seedHeldClaim(f: ReturnType<typeof fixture>, patch: Partial<Doc<"claims">> = {}) {
  const task: Doc<"tasks"> = {
    _id: taskId, _creationTime: now, title: "Check checkout", targetUrl: "https://example.test/",
    ownerId, targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Confirm the price",
    rewardUsdt: 1, visibility: "link_only", linkSecret: "b".repeat(64), payoutMode: "manual",
    proofRequirement: "video_required", status: "claimed", activeClaimId: claimId,
    expiresAt: now + 600_000, createdAt: now, updatedAt: now,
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

test("submission rejects settlement contract wallets before storing evidence", async (t) => {
  const f = fixture(t);
  await seedHeldClaim(f);
  for (const reserved of [CORRIDOR_TOKENS.wBRL.address, CELO_CONTRACTS.TEXTILE_REACTOR, CELO_CONTRACTS.USDT]) {
    await assert.rejects(callSubmit(f.ctx, submitArgs({ testerWallet: reserved })), /payout address is unavailable/i);
  }
  assert.equal(f.all("submissions").length, 0);
  assert.equal(f.all("claims")[0]?.status, "held");
});
