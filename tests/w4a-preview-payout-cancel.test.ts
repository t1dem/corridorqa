import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createPreviewBackend } from "../src/app/app/_client/data/preview/client";
import { createStore, type Store } from "../src/app/app/_client/data/preview/store";

function mockPreviewStorage(t: TestContext) {
  const storage = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) },
      // Simulate a tab closing before its settlement callback can run.
      setTimeout: () => 0,
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
}

function waitingSubmission(store: Store) {
  const state = store.get();
  const submission = state.submissions.find((entry) => entry.verdictStatus === "needs_review"
    && state.tasks.some((task) => task._id === entry.taskId && task.ownerId === state.me._id && task.status === "in_review"));
  assert.ok(submission);
  return submission;
}

test("two preview tabs cannot approve the same submission twice", async (t) => {
  mockPreviewStorage(t);
  const firstTab = createStore();
  const secondTab = createStore();
  const submission = waitingSubmission(firstTab);
  const review = { submissionId: submission._id, decision: "approve" } as const;

  await createPreviewBackend(firstTab, () => {}).reviewSubmission(review);
  await assert.rejects(createPreviewBackend(secondTab, () => {}).reviewSubmission(review), /already has a payout/);

  const reloaded = createStore().get();
  const payouts = reloaded.payouts.filter((payout) => payout.submissionId === submission._id);
  assert.equal(payouts.length, 1);
  assert.equal(reloaded.submissions.find((entry) => entry._id === submission._id)?.reviewDecision, "approved");
});

test("an early preview reload completes a sending payout with a pending review decision", (t) => {
  mockPreviewStorage(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const firstTab = createStore();
  const payout = firstTab.get().payouts.find((entry) => entry.status === "failed");
  assert.ok(payout);
  firstTab.set((state) => ({
    ...state,
    payouts: state.payouts.map((entry) => entry._id === payout._id
      ? { ...entry, status: "settling", updatedAt: Date.now(), sendStartedAt: Date.now() } : entry),
    submissions: state.submissions.map((entry) => entry._id === payout.submissionId
      ? { ...entry, reviewDecision: undefined } : entry),
  }));

  const reloadedTab = createStore();
  assert.equal(reloadedTab.get().payouts.find(({ _id }) => _id === payout._id)?.status, "settling");
  t.mock.timers.tick(2_500);
  reloadedTab.sweep();
  firstTab.sweep();

  const settled = createStore().get();
  assert.equal(settled.payouts.find(({ _id }) => _id === payout._id)?.status, "paid");
  assert.equal(settled.tasks.find(({ _id }) => _id === payout.taskId)?.status, "paid");
  assert.equal(settled.submissions.find(({ _id }) => _id === payout.submissionId)?.reviewDecision, "approved");
  assert.equal(settled._revision, reloadedTab.get()._revision);
});

test("preview publish and approval count failed sends against the latest weekly cap", async (t) => {
  mockPreviewStorage(t);
  const firstTab = createStore();
  const secondTab = createStore();
  const submission = waitingSubmission(secondTab);
  const payout = firstTab.get().payouts.find((entry) => entry.status === "failed");
  assert.ok(payout);
  firstTab.set((state) => ({
    ...state,
    policy: { ...state.policy, weeklyCapUsdt: 2 },
    payouts: [{ ...payout, rewardUsdt: 2, sendStartedAt: 0, updatedAt: 0 }],
  }));
  const demo = createPreviewBackend(secondTab, () => {});

  await assert.rejects(demo.reviewSubmission({ submissionId: submission._id, decision: "approve" }), /weekly cap/);
  await assert.rejects(demo.createTask({
    title: "Pix checkout",
    targetUrl: "https://example.com",
    targetCountryCode: "BR",
    corridor: "wBRL",
    checklistPrompt: "Open checkout.",
    rewardUsdt: 1,
    visibility: "public",
  }), /weekly cap/);
});

test("an unfunded preview review stays open", async (t) => {
  mockPreviewStorage(t);
  const store = createStore();
  const submission = waitingSubmission(store);
  store.set((state) => ({
    ...state,
    payouts: [],
    ledger: { ...state.ledger, deposits: [] },
  }));
  const demo = createPreviewBackend(store, () => {});
  await assert.rejects(demo.reviewSubmission({ submissionId: submission._id, decision: "approve" }), /Add funds/);
  assert.equal(store.get().payouts.length, 0);
  assert.equal(store.get().submissions.find(({ _id }) => _id === submission._id)?.reviewDecision, undefined);
});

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

test("a stale preview tab cannot cancel a payout after another tab retries it", async (t) => {
  mockPreviewStorage(t);
  const firstTab = createStore();
  const secondTab = createStore();
  const payout = secondTab.get().payouts.find((entry) => entry.status === "failed"
    && entry.sendStartedAt === undefined && !entry.callsId && !entry.txHash);
  assert.ok(payout);

  await createPreviewBackend(firstTab, () => {}).retryPayout(payout._id);
  await assert.rejects(createPreviewBackend(secondTab, () => {}).cancelPayout(payout._id), /cannot be cancelled/);

  const reloaded = createStore().get();
  assert.equal(reloaded.payouts.find(({ _id }) => _id === payout._id)?.status, "settling");
  assert.equal(reloaded.submissions.find(({ _id }) => _id === payout.submissionId)?.reviewDecision, "approved");
});
