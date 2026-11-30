import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { WEEK_MS } from "../convex/lib/policy";
import { getEarnings, getPublicTaskById, listMyWork } from "../convex/tester";

const now = Date.now();
const testerId = "tester" as Id<"users">;
const otherTesterId = "other-tester" as Id<"users">;
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const olderId = "older-submission" as Id<"submissions">;
const newerId = "newer-submission" as Id<"submissions">;
const foreignId = "foreign-submission" as Id<"submissions">;

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;

function fixture(t: TestContext) {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "tester-a";
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
  const rows = new Map<string, Row[]>();
  const put = (table: string, row: Row) => rows.set(table, [...(rows.get(table) ?? []), row]);
  const tester = { _id: testerId, _creationTime: now, tokenIdentifier: "tester-token", countryCode: "BR" };
  put("users", tester);
  put("users", { _id: otherTesterId, _creationTime: now, tokenIdentifier: "other-token" });
  put("tasks", {
    _id: taskId, _creationTime: now, ownerId, title: "Check checkout", targetUrl: "https://example.test/",
    targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Confirm the price", rewardUsdt: 1,
    visibility: "public", linkSecret: "b".repeat(64), payoutMode: "manual", proofRequirement: "video_required",
    status: "open", expiresAt: now + 3_600_000, createdAt: now, updatedAt: now,
  });
  const submission = (id: Id<"submissions">, tester: Id<"users">, createdAt: number, task: Id<"tasks"> = taskId) => ({
    _id: id, _creationTime: createdAt, taskId: task, claimId: `claim-${id}`, testerId: tester,
    testerHandle: "Tester", testerWallet: "0x2222222222222222222222222222222222222222", testerNotes: "Checked it.",
    videoStorageId: `video-${id}`, videoMimeType: "video/mp4", videoSizeBytes: 4, videoSha256: "c".repeat(64),
    verdictStatus: "needs_review", verdictChecks: [], createdAt,
  });
  put("submissions", submission(olderId, testerId, now - 20_000));
  put("submissions", submission(newerId, testerId, now - 10_000));
  put("submissions", submission(foreignId, otherTesterId, now - 5_000));

  const db = {
    get: async (table: string, id: string) => (rows.get(table) ?? []).find((row) => row._id === id) ?? null,
    query(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((row) => row[field] === value); return range; },
      };
      let descending = false;
      const matches = () => {
        const matching = (rows.get(table) ?? []).filter((row) => filters.every((filter) => filter(row)));
        return descending ? [...matching].reverse() : matching;
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        order(direction: string) { descending = direction === "desc"; return query; },
        first: async () => matches()[0] ?? null,
        unique: async () => matches()[0] ?? null,
        collect: async () => matches(),
        async *[Symbol.asyncIterator]() { yield* matches(); },
      };
      return query;
    },
  };
  const ctx = {
    db,
    auth: { getUserIdentity: async () => ({ issuer: "https://securetoken.google.com/tester-a", tokenIdentifier: "tester-token" }) },
    storage: { getUrl: async (id: Id<"_storage">) => `https://storage.example/${id}` },
  } as unknown as QueryCtx;
  return { ctx, put, submission, tester };
}

function callGetPublicTaskById(
  ctx: QueryCtx, args: FunctionArgs<typeof api.tester.getPublicTaskById>,
): Promise<FunctionReturnType<typeof api.tester.getPublicTaskById>> {
  const registered = getPublicTaskById as unknown as {
    _handler(context: QueryCtx, input: FunctionArgs<typeof api.tester.getPublicTaskById>): Promise<FunctionReturnType<typeof api.tester.getPublicTaskById>>;
  };
  return registered._handler(ctx, args);
}
function callListMyWork(ctx: QueryCtx): Promise<FunctionReturnType<typeof api.tester.listMyWork>> {
  const registered = listMyWork as unknown as {
    _handler(context: QueryCtx, input: Record<string, never>): Promise<FunctionReturnType<typeof api.tester.listMyWork>>;
  };
  return registered._handler(ctx, {});
}


test("the tester task detail can load one exact own submission and keeps task-only URLs on the latest", async (t) => {
  const { ctx } = fixture(t);
  const exact = await callGetPublicTaskById(ctx, { taskId, submissionId: olderId });
  assert.equal(exact?.submission?._id, olderId);
  assert.equal(exact?.submission?.videoUrl, `https://storage.example/video-${olderId}`);

  const latest = await callGetPublicTaskById(ctx, { taskId });
  assert.equal(latest?.submission?._id, newerId);

  const foreign = await callGetPublicTaskById(ctx, { taskId, submissionId: foreignId });
  assert.equal(foreign?.submission, null);
  const wrongTask = await callGetPublicTaskById(ctx, { taskId, submissionId: "missing" as Id<"submissions"> });
  assert.equal(wrongTask?.submission, null);
});

test("work history shows the latest fifty submissions while earnings include older payouts", async (t) => {
  const { ctx, put, submission, tester } = fixture(t);
  type Earnings = FunctionReturnType<typeof api.tester.getEarnings>;
  const earnings = (getEarnings as unknown as {
    _handler(context: QueryCtx, args: FunctionArgs<typeof api.tester.getEarnings>): Promise<Earnings>;
  })._handler;
  const payouts: Row[] = [];
  for (let index = 0; index < 60; index++) {
    const id = `bulk-${index}` as Id<"submissions">;
    put("submissions", submission(id, testerId, now + index));
    const updatedAt = index === 0 ? now - WEEK_MS - 60_000 : now;
    const payout = {
      _id: `payout-${index}`, _creationTime: updatedAt, submissionId: id, status: "paid", rewardUsdt: 1,
      corridor: index === 1 ? "cNGN" : "wBRL", fxRate: 5, localAmount: index < 2 ? 10 : undefined, updatedAt,
    };
    payouts.push(payout);
    put("payouts", payout);
  }
  const work = await callListMyWork(ctx);
  assert.equal(work.submissions.length, 50);
  assert.equal(work.submissions[0]?._id, "bulk-59");
  assert.ok(!work.submissions.some((entry) => ["bulk-0", "bulk-9", olderId].includes(entry._id as string)));

  const expected = { corridor: "wBRL", weekUsd: 59, allTimeUsd: 60, pendingUsd: 2, weekLocal: 290, allTimeLocal: 300 };
  assert.deepEqual(await earnings(ctx, {}), expected);

  Object.assign(tester, { testerStats: { videosSent: 62, videosApproved: 0, totalEarnedUnits: 60_000_000, pendingUnits: 2_000_000 } });
  for (const payout of payouts) payout.testerId = testerId;
  assert.deepEqual(await earnings(ctx, {}), expected);
});
