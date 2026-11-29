/** The preview workspace: sample data kept in localStorage, one store shared by both sides. */

import { ConvexError } from "convex/values";
import { useEffect, useSyncExternalStore } from "react";
import type { Doc, Id } from "../../../../../../convex/_generated/dataModel";
import { MARKETS } from "@/components/model";
import { taskFields } from "@/lib/tester-product";
import { PREVIEW_PRODUCT } from "./product-seed";
import { INSUFFICIENT_BALANCE, rewardToUnits, unitsToUsdt } from "@/lib/ledger-money";
import type { ClientBalance, LedgerEntry, TelegramBackend, TelegramLink, TelegramStatus } from "../backend";
import { createPreviewSeed, type PreviewState } from "./seed";

const STORAGE_KEY = "corridorqa.preview.v1";
/** Set while the user is in the preview workspace; /t/[linkSecret] reads it too. */
export const PREVIEW_FLAG = "corridorqa.preview";
export const TASK_LIFETIME_MS = 48 * 60 * 60 * 1000;
export const CLAIM_MS = 20 * 60 * 1000;

type PreviewLedger = {
  deposits: { amountUnits: number; id: string; recordedAt: number }[];
  returns: { taskId: Id<"tasks">; recordedAt: number }[];
  linkedWalletAddress?: string;
  lastDepositCheckAt?: number;
};

const PREVIEW_TELEGRAM: TelegramStatus = {
  linked: false, botUsername: "CorridorQAbot", testerEnabled: true, clientEnabled: true,
};

export type PreviewWorkspace = PreviewState & { ledger: PreviewLedger; telegram: TelegramStatus };

/* The preview keeps other clients' tasks and payouts too (the tester's feed and history); the client's money counts only its own. */
function isReserved(task: Doc<"tasks">) {
  return task.status === "open" || task.status === "claimed" || task.status === "in_review";
}

export function previewCommittedUnits(state: PreviewState, since: number) {
  return state.payouts
    .filter((payout) => payout.ownerId === state.me._id)
    .filter((payout) => payout.status === "settling" || (payout.status === "paid" && payout.updatedAt >= since))
    .reduce((sum, payout) => sum + rewardToUnits(payout.rewardUsdt), 0);
}

function totalSpentUnits(state: PreviewState) {
  return state.payouts.filter((payout) => payout.ownerId === state.me._id && payout.status === "paid")
    .reduce((sum, payout) => sum + rewardToUnits(payout.rewardUsdt), 0);
}

function totalReservedUnits(state: PreviewState) {
  return state.tasks.filter((task) => task.ownerId === state.me._id && isReserved(task)).reduce((sum, task) => sum + rewardToUnits(task.rewardUsdt), 0);
}

type SavedPreview = PreviewState & Partial<Pick<PreviewWorkspace, "ledger" | "telegram">>;

function withPreviewDefaults(state: SavedPreview): PreviewWorkspace {
  return {
    ...state,
    telegram: state.telegram ?? PREVIEW_TELEGRAM,
    ledger: state.ledger ?? {
      deposits: [{
        id: "demo_initial_deposit",
        amountUnits: rewardToUnits(state.policy.weeklyCapUsdt) + totalSpentUnits(state) + totalReservedUnits(state),
        recordedAt: state.me.createdAt,
      }],
      returns: [],
    },
  };
}

function previewBalanceUnits(state: PreviewWorkspace) {
  const deposited = state.ledger.deposits.reduce((sum, deposit) => sum + deposit.amountUnits, 0);
  const reserved = totalReservedUnits(state);
  const spent = totalSpentUnits(state);
  return { available: deposited - reserved - spent, reserved, spent };
}

export function requirePreviewFunds(state: PreviewWorkspace, rewardUsdt: number) {
  if (previewBalanceUnits(state).available < rewardToUnits(rewardUsdt)) throw new ConvexError(INSUFFICIENT_BALANCE);
}

export function previewBalance(state: PreviewWorkspace): ClientBalance {
  const { available, reserved, spent } = previewBalanceUnits(state);
  return {
    availableUsdt: unitsToUsdt(available),
    reservedUsdt: unitsToUsdt(reserved),
    spentUsdt: unitsToUsdt(spent),
    linkedWalletAddress: state.ledger.linkedWalletAddress ?? null,
    treasuryAddress: null,
  };
}

export function previewHistory(state: PreviewWorkspace): LedgerEntry[] {
  const entries: LedgerEntry[] = [
    ...state.ledger.deposits.map(({ id, amountUnits, recordedAt }) => ({
      id, kind: "deposit" as const, amountUsdt: unitsToUsdt(amountUnits), recordedAt,
      taskId: undefined, taskTitle: undefined, txHash: undefined,
    })),
  ];
  for (const [index, entry] of state.ledger.returns.entries()) {
    const task = state.tasks.find(({ _id }) => _id === entry.taskId);
    if (task) entries.push({
      id: `demo_return_${index}`, kind: "return", amountUsdt: task.rewardUsdt,
      taskId: task._id, taskTitle: task.title, txHash: undefined, recordedAt: entry.recordedAt,
    });
  }
  for (const payout of state.payouts) {
    if (payout.status !== "paid" || payout.ownerId !== state.me._id) continue;
    entries.push({
      id: payout._id, kind: "payout", amountUsdt: payout.rewardUsdt, taskId: payout.taskId,
      taskTitle: state.tasks.find(({ _id }) => _id === payout.taskId)?.title,
      txHash: payout.txHash, recordedAt: payout.updatedAt,
    });
  }
  return entries.sort((a, b) => b.recordedAt - a.recordedAt).slice(0, 50);
}

export function loadState(): PreviewWorkspace {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed: unknown = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && "version" in parsed && parsed.version === 3) {
        return withPreviewDefaults(parsed as SavedPreview);
      }
    }
  } catch {
    // Corrupt or blocked storage: start from the sample data.
  }
  return withPreviewDefaults(createPreviewSeed(Date.now()));
}

/** The preview runs task and claim expiry transitions when the local store is updated. */
function sweepExpirations(state: PreviewWorkspace, now = Date.now()): PreviewWorkspace {
  const expired = new Set(state.claims
    .filter((claim) => claim.status === "held" && claim.expiresAt <= now)
    .map((claim) => claim._id));
  let current = expired.size ? {
    ...state,
    claims: state.claims.map((claim) => expired.has(claim._id) ? { ...claim, status: "expired" as const } : claim),
  } : state;
  for (const task of state.tasks) {
    if ((task.status === "open" || task.status === "claimed") && task.expiresAt <= now) {
      current = patchTask(current, task._id, { status: "expired", activeClaimId: undefined }, now);
    } else if (task.status === "claimed" && task.activeClaimId && expired.has(task.activeClaimId)) {
      current = patchTask(current, task._id, { status: "open", activeClaimId: undefined }, now);
    }
  }
  return current;
}

export function createStore() {
  let state = sweepExpirations(loadState());
  let telegramTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get: () => state,
    set(update: (current: PreviewWorkspace) => PreviewWorkspace) {
      state = sweepExpirations(update(state));
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Preview still works in memory when storage is full or disabled.
      }
      notify();
    },
    createTelegramLink(): TelegramLink {
      clearTimeout(telegramTimer);
      telegramTimer = setTimeout(() => {
        this.set((current) => ({ ...current, telegram: { ...current.telegram, linked: true } }));
      }, 800);
      return { url: "https://t.me/CorridorQAbot?start=preview", expiresAt: Date.now() + 15 * 60_000 };
    },
    cancelTelegramLink() {
      clearTimeout(telegramTimer);
    },
    unlinkTelegram() {
      this.cancelTelegramLink();
      this.set((current) => ({ ...current, telegram: { ...current.telegram, linked: false } }));
    },
    /** Another tab (client in one, tester in the other) wrote the shared state. */
    reload() {
      state = sweepExpirations(loadState());
      notify();
    },
    sweep() {
      const next = sweepExpirations(state);
      if (next !== state) this.set(() => next);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type Store = ReturnType<typeof createStore>;

export function createPreviewTelegramBackend(store: Store): TelegramBackend {
  return {
    useTelegramStatus: () => useSnapshot(store).telegram,
    createTelegramLink: async () => store.createTelegramLink(),
    unlinkTelegram: async () => { store.unlinkTelegram(); },
    setTelegramPreferences: async ({ testerEnabled, clientEnabled }) => {
      store.set((current) => ({
        ...current,
        telegram: {
          ...current.telegram,
          testerEnabled: testerEnabled ?? current.telegram.testerEnabled,
          clientEnabled: clientEnabled ?? current.telegram.clientEnabled,
        },
      }));
    },
  };
}

// One store per page load, shared by the client workspace, the tester screens and /t/[linkSecret].
let sharedStore: Store | null = null;

export function getStore() {
  sharedStore ??= createStore();
  return sharedStore;
}

export function clearPreviewData() {
  sharedStore?.cancelTelegramLink();
  window.localStorage.removeItem(STORAGE_KEY);
  sharedStore = null;
}


export function requireTask(state: PreviewState, taskId: Id<"tasks">) {
  const task = state.tasks.find((entry) => entry._id === taskId);
  if (!task) throw new ConvexError("Task not found.");
  return task;
}

export function patchTask(
  state: PreviewWorkspace, taskId: Id<"tasks">, patch: Partial<Doc<"tasks">>, now = Date.now(),
): PreviewWorkspace {
  const task = requireTask(state, taskId);
  const released = isReserved(task) && (patch.status === "cancelled" || patch.status === "expired");
  return {
    ...state,
    tasks: state.tasks.map((task) => task._id === taskId ? { ...task, ...patch, updatedAt: now } : task),
    ledger: released
      ? { ...state.ledger, returns: [...state.ledger.returns, { taskId, recordedAt: now }] }
      : state.ledger,
  };
}

/** The real settlement runs on a Convex worker; the preview just lands it a moment later. */
export function settleLater(store: Store, payoutId: Id<"payouts">, taskId: Id<"tasks">) {
  window.setTimeout(() => {
    store.set((current) => {
      if (!current.payouts.some((payout) => payout._id === payoutId && payout.status === "settling")) return current;
      return {
        ...patchTask(current, taskId, { status: "paid" }),
        payouts: current.payouts.map((payout) =>
          payout._id === payoutId ? { ...payout, status: "paid", updatedAt: Date.now() } : payout),
      };
    });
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

export function previewTaskFields(task: Doc<"tasks">) {
  const seed = PREVIEW_PRODUCT.taskMeta[task._id];
  return taskFields({
    kind: task.kind ?? seed?.kind,
    estMinutes: task.estMinutes ?? seed?.estMinutes,
    requirements: task.requirements ?? seed?.requirements,
  });
}
