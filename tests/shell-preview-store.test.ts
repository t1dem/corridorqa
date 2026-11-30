import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../src/app/app/_client/data/preview/store";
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
