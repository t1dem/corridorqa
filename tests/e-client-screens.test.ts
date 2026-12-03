import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { QueryCtx } from "../convex/_generated/server";
import { getMineById } from "../convex/tasks";
import { checklistOf, verdictOf } from "../src/app/app/_client/client/checks-model";
import { createPreviewBackend } from "../src/app/app/_client/data/preview/client";
import { createStore } from "../src/app/app/_client/data/preview/store";

const now = Date.now();
const projectId = "e-client-screens-test";
const ownerId = "owner" as Id<"users">;
const testerId = "tester" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const oldClaimId = "claim-old" as Id<"claims">;
const newClaimId = "claim-new" as Id<"claims">;
const oldSubmissionId = "submission-old" as Id<"submissions">;
const newSubmissionId = "submission-new" as Id<"submissions">;
const wallet = "0x2222222222222222222222222222222222222222";

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;

function configure(t: TestContext) {
  const previous = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = projectId;
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = previous;
  });
}

function callHandler<Ref extends FunctionReference<"query">>(
  _reference: Ref, definition: unknown, ctx: QueryCtx, args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  const registered = definition as {
    _handler(context: QueryCtx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
  };
  return registered._handler(ctx, args);
}

function queryRows(rows: Record<string, Row[]>) {
  return (table: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let ascending = true;
    const range = {
      eq(field: string, value: unknown) { filters.push((row) => row[field] === value); return range; },
      gte(field: string, value: number) { filters.push((row) => Number(row[field]) >= value); return range; },
      gt(field: string, value: number) { filters.push((row) => Number(row[field]) > value); return range; },
    };
    const matches = () => {
      const matching = (rows[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
      return ascending ? matching : [...matching].reverse();
    };
    const query = {
      withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
      order(direction: string) { if (direction === "desc") ascending = false; return query; },
      collect: async () => matches(),
      unique: async () => matches()[0] ?? null,
      first: async () => matches()[0] ?? null,
    };
    return query;
  };
}

function ownerDetailCtx(rows: Record<string, Row[]>) {
  return {
    db: {
      get: async (table: string, id: string) => (rows[table] ?? []).find((row) => row._id === id) ?? null,
      query: queryRows(rows),
    },
    storage: { getUrl: async (id: Id<"_storage">) => `https://storage.example/${id}` },
    auth: {
      getUserIdentity: async () => ({
        issuer: `https://securetoken.google.com/${projectId}`,
        tokenIdentifier: ownerId,
      }),
    },
  } as unknown as QueryCtx;
}

function claim(id: Id<"claims">, nonce: string, status: Doc<"claims">["status"]): Doc<"claims"> {
  return {
    _id: id, _creationTime: now, taskId, testerId, nonce, status,
    expiresAt: now + 600_000, createdAt: now,
  };
}

function submission(id: Id<"submissions">, claimId: Id<"claims">, createdAt: number): Doc<"submissions"> {
  return {
    _id: id, _creationTime: createdAt, taskId, claimId, testerId,
    testerHandle: "tester", testerWallet: wallet, testerNotes: "Checked it.",
    videoStorageId: `video-${id}` as Id<"_storage">, videoMimeType: "video/mp4", videoSizeBytes: 4,
    videoSha256: "ab", verdictStatus: "needs_review", verdictChecks: [], createdAt,
  };
}

function detailRows() {
  const owner: Doc<"users"> = {
    _id: ownerId, _creationTime: now, tokenIdentifier: ownerId, email: "owner@example.test", name: "Owner",
    authProvider: "google", activeRole: "client", createdAt: now, updatedAt: now,
  };
  const task: Doc<"tasks"> = {
    _id: taskId, _creationTime: now, ownerId, title: "Check checkout", targetUrl: "https://example.test/",
    targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Open checkout", rewardUsdt: 1.5,
    visibility: "public", linkSecret: "c".repeat(64), payoutMode: "manual", proofRequirement: "video_required",
    status: "in_review", activeClaimId: newClaimId, expiresAt: now + 600_000, createdAt: now, updatedAt: now,
  };
  const payout: Doc<"payouts"> = {
    _id: "payout" as Id<"payouts">, _creationTime: now, taskId, submissionId: newSubmissionId,
    testerId, ownerId, recipientWallet: wallet, corridor: "wBRL", rewardUsdt: 1.5,
    localAmount: 7, fxRate: 5, status: "settling", createdAt: now, updatedAt: now,
  };
  return {
    users: [owner] as Row[],
    tasks: [task] as Row[],
    claims: [claim(oldClaimId, "CQ-OLD-0000", "submitted"), claim(newClaimId, "CQ-NEW-0000", "held")] as Row[],
    submissions: [
      submission(oldSubmissionId, oldClaimId, now - 60_000),
      submission(newSubmissionId, newClaimId, now),
    ] as Row[],
    payouts: [payout] as Row[],
  };
}

test("owner task detail returns the tester wallet only with its payout", async (t) => {
  configure(t);
  const detail = await callHandler(api.tasks.getMineById, getMineById, ownerDetailCtx(detailRows()), { taskId });
  const older = detail.submissions.find((entry) => entry._id === oldSubmissionId);
  const paidOut = detail.submissions.find((entry) => entry._id === newSubmissionId);
  assert.ok(older);
  assert.ok(paidOut);
  assert.equal("testerWallet" in older, false);
  assert.equal("testerWallet" in paidOut, true);
  assert.equal(paidOut.testerWallet, wallet);
});

test("owner task detail carries the nonce of the claim each video used", async (t) => {
  configure(t);
  const detail = await callHandler(api.tasks.getMineById, getMineById, ownerDetailCtx(detailRows()), { taskId });
  const older = detail.submissions.find((entry) => entry._id === oldSubmissionId);
  const current = detail.submissions.find((entry) => entry._id === newSubmissionId);
  assert.equal(older?.claimNonce, "CQ-OLD-0000");
  assert.equal(current?.claimNonce, "CQ-NEW-0000");
});

test("the seeded preview report supplies the failed step to the Checks verdict", () => {
  const backend = createPreviewBackend(createStore(), () => {});
  function Verdict() {
    const task = backend.useTask("demo_task_9" as Id<"tasks">);
    assert.ok(task);
    const submission = task.submissions.find(({ _id }) => _id === "demo_submission_9");
    assert.ok(submission);
    return verdictOf(submission, submission.stepResults, checklistOf(task).length).text;
  }

  assert.equal(renderToStaticMarkup(createElement(Verdict)), "Problem at step 3");
});
