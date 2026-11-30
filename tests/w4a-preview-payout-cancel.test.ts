import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createPreviewBackend } from "../src/app/app/_client/data/preview/client";
import { createStore } from "../src/app/app/_client/data/preview/store";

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

test("preview cancel payment returns a failed pre-send payout to review", async (t) => {
  mockPreviewStorage(t);
  const store = createStore();
  const demo = createPreviewBackend(store, () => {});
  const payout = store.get().payouts.find((entry) => entry.status === "failed"
    && entry.sendStartedAt === undefined && !entry.callsId && !entry.txHash);
  assert.ok(payout);
  const before = store.get().submissions.find((entry) => entry._id === payout.submissionId);
  assert.equal(before?.reviewDecision, "approved");

  await demo.cancelPayout(payout._id);

  const state = store.get();
  assert.equal(state.payouts.some((entry) => entry._id === payout._id), false);
  const submission = state.submissions.find((entry) => entry._id === payout.submissionId);
  assert.equal(submission?.reviewDecision, undefined);
  assert.equal(submission?.reviewNote, undefined);
  assert.equal(submission?.automaticPayoutBlockedReason, undefined);
  assert.equal(state.tasks.find((entry) => entry._id === payout.taskId)?.status, "in_review");

  await demo.reviewSubmission({
    submissionId: payout.submissionId,
    decision: "reject",
    reviewNote: "The video stops before the discount.",
  });
  assert.equal(store.get().submissions.find((entry) => entry._id === payout.submissionId)?.reviewDecision, "rejected");
});
