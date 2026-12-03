import assert from "node:assert/strict";
import { test } from "node:test";
import { isAddress } from "viem";
import type { Id } from "../convex/_generated/dataModel";
import { createStore } from "../src/app/app/_client/data/preview/store";
import { previewHasLinkSecret } from "../src/app/app/_client/data/preview/link";
import { createPreviewSeed } from "../src/app/app/_client/data/preview/seed";

const STORAGE_KEY = "corridorqa.preview.v1";

function installStorage() {
  const values = new Map<string, string>();
  const localStorage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => { values.delete(key); },
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
  } as Storage;
  Object.defineProperty(globalThis, "window", { value: { localStorage }, configurable: true, writable: true });
  return localStorage;
}

function savedSeed() {
  return JSON.stringify(createPreviewSeed(1_800_000_000_000));
}

test("a correctly shaped preview store is loaded", () => {
  const storage = installStorage();
  storage.setItem(STORAGE_KEY, savedSeed());
  const store = createStore();
  assert.equal(store.get().me._id, "demo_user");
  assert.ok(store.get().tasks.length > 0);
});

test("a wrong-shape version-3 preview store falls back to the seed", () => {
  const storage = installStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 3, ledger: { deposits: [], returns: [] } }));
  const store = createStore();
  assert.equal(store.get().me._id, "demo_user");
  assert.ok(Array.isArray(store.get().claims));
});

test("a malformed nested preview entity falls back to the seed", () => {
  const storage = installStorage();
  const seed = createPreviewSeed(1_800_000_000_000);
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...seed, tasks: [{ ...seed.tasks[0], corridor: "BTC" }, ...seed.tasks.slice(1)] }));
  const store = createStore();
  assert.equal(store.get().me._id, "demo_user");
  assert.ok(store.get().tasks.every((task) => (task.corridor as string) !== "BTC"));
});

test("quota persistence trims inline videos and ledger entries, then retries once", () => {
  const storage = installStorage();
  const setItem = storage.setItem;
  let calls = 0;
  storage.setItem = (key, value) => {
    calls += 1;
    if (calls === 1) throw new DOMException("storage is full", "QuotaExceededError");
    setItem(key, value);
  };
  const store = createStore();
  const firstSubmission = store.get().submissions[0];
  const videoSubmissions = Array.from({ length: 3 }, (_, index) => ({
    ...firstSubmission,
    _id: `inline-${index}` as Id<"submissions">,
    videoUrl: `data:video/mp4;base64,${"a".repeat(2048)}`,
  }));
  const deposits = Array.from({ length: 60 }, (_, index) => ({
    id: `deposit-${index}`, amountUnits: 100 + index, recordedAt: index + 1,
  }));
  const returns = Array.from({ length: 60 }, (_, index) => ({
    taskId: `task-${index}` as Id<"tasks">, recordedAt: index + 1,
  }));
  const depositTotal = deposits.reduce((sum, deposit) => sum + deposit.amountUnits, 0);

  store.set((current) => ({
    ...current,
    submissions: [...videoSubmissions, ...current.submissions],
    ledger: { ...current.ledger, deposits, returns },
  }));

  assert.equal(calls, 2);
  const persisted = JSON.parse(storage.getItem(STORAGE_KEY)!);
  const inlineVideos = persisted.submissions.filter((submission: { videoUrl?: string | null }) =>
    submission.videoUrl?.startsWith("data:"));
  assert.equal(inlineVideos.length, 1);
  assert.equal(persisted.ledger.deposits.length, 50);
  assert.equal(
    persisted.ledger.deposits.reduce((sum: number, deposit: { amountUnits: number }) => sum + deposit.amountUnits, 0),
    depositTotal,
  );
  assert.equal(persisted.ledger.returns.length, 50);
});

test("quota fallback saves the submission even when a single video is too large", () => {
  const storage = installStorage();
  const setItem = storage.setItem;
  storage.setItem = (key, value) => {
    if (value.includes("data:video/")) throw new DOMException("storage is full", "QuotaExceededError");
    setItem(key, value);
  };
  const store = createStore();
  const submission = {
    ...store.get().submissions[0],
    videoUrl: "data:video/mp4;base64,too-large",
    testerNotes: "Keep the submitted notes.",
  };
  store.set((state) => ({ ...state, submissions: [submission, ...state.submissions.slice(1)] }));

  assert.equal(store.get().submissions[0].videoUrl, null);
  const [restored] = createStore().get().submissions;
  assert.equal(restored._id, submission._id);
  assert.equal(restored.testerNotes, submission.testerNotes);
  assert.equal(restored.videoUrl, null);
});

test("a writing tab applies its change to the newer shared state", () => {
  installStorage();
  const firstTab = createStore();
  const secondTab = createStore();

  firstTab.set((current) => ({ ...current, telegram: { ...current.telegram, testerEnabled: false } }));
  secondTab.set((current) => ({ ...current, telegram: { ...current.telegram, clientEnabled: false } }));

  assert.equal(secondTab.get().telegram.testerEnabled, false);
  assert.equal(secondTab.get().telegram.clientEnabled, false);
  assert.equal(secondTab.get()._revision, 2);
});

test("preview link lookup is unknown before the first save, then matches saved links", () => {
  installStorage();
  const store = createStore();
  const linkSecret = store.get().tasks[0].linkSecret;

  assert.equal(previewHasLinkSecret(linkSecret), null);
  store.set((current) => current);
  assert.equal(previewHasLinkSecret(linkSecret), true);
  assert.equal(previewHasLinkSecret("a-real-link-secret"), false);
});

test("seeded paid tester results have a cash-out wallet and an issuer corridor", () => {
  const seed = createPreviewSeed(Date.now());
  const testerSubmissions = new Set(
    seed.submissions.filter((submission) => submission.testerHandle === "alex.sp").map((submission) => submission._id),
  );
  const paid = seed.payouts.filter((payout) => testerSubmissions.has(payout.submissionId) && payout.status === "paid");

  assert.ok(paid.length >= 2);
  assert.ok(paid.every((payout) => isAddress(payout.recipientWallet)));
  assert.ok(paid.some((payout) => payout.corridor === "cNGN" || payout.corridor === "IDRX"));
});
