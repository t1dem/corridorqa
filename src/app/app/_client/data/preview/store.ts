/** The preview workspace: sample data kept in localStorage, one store shared by both sides. */

import { ConvexError } from "convex/values";
import { useEffect, useSyncExternalStore } from "react";
import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import { MARKETS } from "@/components/model";
import { createPreviewSeed, type PreviewState } from "./seed";

const STORAGE_KEY = "corridorqa.preview.v1";
/** Set while the user is in the preview workspace; /t/[linkSecret] reads it too. */
export const PREVIEW_FLAG = "corridorqa.preview";
export const TASK_LIFETIME_MS = 48 * 60 * 60 * 1000;
export const CLAIM_MS = 20 * 60 * 1000;

export function loadState(): PreviewState {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed: unknown = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && "version" in parsed && parsed.version === 2) {
        return parsed as PreviewState;
      }
    }
  } catch {
    // Corrupt or blocked storage: start from the sample data.
  }
  return createPreviewSeed(Date.now());
}

/**
 * There is no scheduler in the preview, so holds that ran out are released whenever the state is read or changed,
 * the same way convex/claims.ts expireClaim does it.
 */
export function sweepExpiredHolds(state: PreviewState, now = Date.now()): PreviewState {
  const expired = new Set(state.claims
    .filter((claim) => claim.status === "held" && claim.expiresAt <= now)
    .map((claim) => claim._id));
  if (!expired.size) return state;
  return {
    ...state,
    claims: state.claims.map((claim) => expired.has(claim._id) ? { ...claim, status: "expired" } : claim),
    tasks: state.tasks.map((task) => task.status === "claimed" && task.activeClaimId && expired.has(task.activeClaimId)
      ? { ...task, status: task.expiresAt > now ? "open" : "expired", activeClaimId: undefined, updatedAt: now }
      : task),
  };
}

export function createStore() {
  let state = sweepExpiredHolds(loadState());
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => state,
    set(update: (current: PreviewState) => PreviewState) {
      state = sweepExpiredHolds(update(state));
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Preview still works in memory when storage is full or disabled.
      }
      notify();
    },
    /** Another tab (client in one, tester in the other) wrote the shared state. */
    reload() {
      state = sweepExpiredHolds(loadState());
      notify();
    },
    sweep() {
      const next = sweepExpiredHolds(state);
      if (next !== state) this.set(() => next);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type Store = ReturnType<typeof createStore>;

// One store per page load, shared by the client workspace, the tester screens and /t/[linkSecret].
let sharedStore: Store | null = null;

export function getStore() {
  sharedStore ??= createStore();
  return sharedStore;
}

export function clearPreviewData() {
  window.localStorage.removeItem(STORAGE_KEY);
  sharedStore = null;
}


export function requireTask(state: PreviewState, taskId: Id<"tasks">) {
  const task = state.tasks.find((entry) => entry._id === taskId);
  if (!task) throw new ConvexError("Task not found.");
  return task;
}

export function patchTask(state: PreviewState, taskId: Id<"tasks">, patch: Partial<Doc<"tasks">>): PreviewState {
  return {
    ...state,
    tasks: state.tasks.map((task) => task._id === taskId ? { ...task, ...patch, updatedAt: Date.now() } : task),
  };
}

/** The real settlement runs on a Convex worker; the preview just lands it a moment later. */
export function settleLater(store: Store, payoutId: Id<"payouts">, taskId: Id<"tasks">) {
  window.setTimeout(() => {
    store.set((current) => ({
      ...patchTask(current, taskId, { status: "paid" }),
      payouts: current.payouts.map((payout) =>
        payout._id === payoutId ? { ...payout, status: "paid", updatedAt: Date.now() } : payout),
    }));
  }, 2500);
}

export function demoRate(corridor: Doc<"tasks">["corridor"]) {
  return Number(MARKETS[corridor].demoAmount.replace(/,/g, "")) / 1.2;
}

export function useSnapshot(store: Store) {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
/** Keeps the shared store fresh: releases timed-out holds and picks up writes from other tabs. */
export function useStoreUpkeep(store: Store) {
  useEffect(() => {
    const timer = window.setInterval(() => store.sweep(), 5000);
    const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY) store.reload(); };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", onStorage);
    };
  }, [store]);
}
