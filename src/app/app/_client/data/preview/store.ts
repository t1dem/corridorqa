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
import { registerPreviewLinkSource } from "./link";

const STORAGE_KEY = "corridorqa.preview.v1";
/** Set while the user is in the preview workspace; /t/[linkSecret] reads it too. */
export const PREVIEW_FLAG = "corridorqa.preview";
export const TASK_LIFETIME_MS = 48 * 60 * 60 * 1000;
export const CLAIM_MS = 20 * 60 * 1000;
const PREVIEW_SETTLEMENT_MS = 2_500;
const MAX_PERSISTED_INLINE_VIDEOS = 1;
const MAX_PERSISTED_LEDGER_ENTRIES = 50;

type PreviewLedger = {
  deposits: { amountUnits: number; id: string; recordedAt: number }[];
  returns: { taskId: Id<"tasks">; recordedAt: number }[];
  linkedWalletAddress?: string;
  lastDepositCheckAt?: number;
};

const PREVIEW_TELEGRAM: TelegramStatus = {
  linked: false, botUsername: "CorridorQAbot", testerEnabled: true, clientEnabled: true,
};

export type PreviewWorkspace = PreviewState & { ledger: PreviewLedger; telegram: TelegramStatus; _revision?: number };

/* The preview keeps other clients' tasks and payouts too (the tester's feed and history); the client's money counts only its own. */
function isReserved(task: Doc<"tasks">) {
  return task.status === "open" || task.status === "claimed" || task.status === "in_review";
}

export function previewCommittedUnits(state: PreviewState, since: number) {
  return state.payouts
    .filter((payout) => payout.ownerId === state.me._id)
    // As in Convex, a failed payout that may have been sent still commits budget.
    .filter((payout) => payout.status === "settling"
      || (payout.status === "paid" && payout.updatedAt >= since)
      || (payout.status === "failed" && (payout.sendStartedAt !== undefined || payout.callsId || payout.txHash)))
    .reduce((sum, payout) => sum + rewardToUnits(payout.rewardUsdt), 0);
}

function totalSpentUnits(state: PreviewState) {
  return state.payouts.filter((payout) => payout.ownerId === state.me._id && payout.status === "paid")
    .reduce((sum, payout) => sum + rewardToUnits(payout.rewardUsdt), 0);
}

function totalReservedUnits(state: PreviewState) {
  return state.tasks.filter((task) => task.ownerId === state.me._id && isReserved(task)).reduce((sum, task) => sum + rewardToUnits(task.rewardUsdt), 0);
}

type SavedPreview = PreviewState & Partial<Pick<PreviewWorkspace, "ledger" | "telegram" | "_revision">>;

type Shape = {
  str?: readonly string[]; num?: readonly string[]; bool?: readonly string[];
  optStr?: readonly string[]; optNum?: readonly string[]; strArr?: readonly string[];
  one?: Record<string, readonly unknown[]>; optOne?: Record<string, readonly unknown[]>;
  check?: Record<string, (value: unknown) => boolean>; opt?: Record<string, (value: unknown) => boolean>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown) {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function shaped(value: unknown, shape: Shape): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  return (shape.str ?? []).every((key) => typeof value[key] === "string")
    && (shape.num ?? []).every((key) => typeof value[key] === "number")
    && (shape.bool ?? []).every((key) => typeof value[key] === "boolean")
    && (shape.optStr ?? []).every((key) => value[key] === undefined || typeof value[key] === "string")
    && (shape.optNum ?? []).every((key) => value[key] === undefined || typeof value[key] === "number")
    && (shape.strArr ?? []).every((key) => stringArray(value[key]))
    && Object.entries(shape.one ?? {}).every(([key, values]) => values.includes(value[key]))
    && Object.entries(shape.optOne ?? {}).every(([key, values]) => value[key] === undefined || values.includes(value[key]))
    && Object.entries(shape.check ?? {}).every(([key, check]) => check(value[key]))
    && Object.entries(shape.opt ?? {}).every(([key, check]) => value[key] === undefined || check(value[key]));
}

const COUNTRIES = ["BR", "NG", "ID", "CO", "AR"];
const CORRIDORS = Object.keys(MARKETS);
const TASK_STATUSES = ["open", "claimed", "in_review", "paid", "cancelled", "expired"];
const CLAIM_STATUSES = ["held", "submitted", "expired", "released"];
const VERDICT_STATUSES = ["pending", "approved", "needs_review", "rejected_fraud", "rejected_injection"];

const validRequirements = (value: unknown) => shaped(value, {
  optOne: { os: ["android", "ios"] }, opt: { paymentMethods: stringArray },
});
const validTesterProfile = (value: unknown) => shaped(value, {
  str: ["deviceModel", "carrier"], strArr: ["paymentMethods", "languages"], one: { os: ["android", "ios"] },
});
const validStepResults = (value: unknown) => Array.isArray(value) && value.every((step) => shaped(step, {
  num: ["step"], optNum: ["atSec"], optStr: ["note"],
  check: { passed: (passed) => typeof passed === "boolean" || passed === null },
}));
const validRecordingFacts = (value: unknown) => shaped(value, { optStr: ["city", "device", "timeZone"] });

function validTask(value: unknown) {
  return shaped(value, {
    str: ["_id", "ownerId", "title", "targetUrl", "checklistPrompt", "linkSecret"],
    num: ["_creationTime", "rewardUsdt", "expiresAt", "createdAt", "updatedAt"], optStr: ["activeClaimId"],
    one: {
      targetCountryCode: COUNTRIES, corridor: CORRIDORS, visibility: ["public", "link_only"],
      payoutMode: ["auto", "manual"], proofRequirement: ["video_required"], status: TASK_STATUSES,
    },
    optOne: { kind: ["payment", "signup", "browse", "other"], estMinutes: [2, 5, 10] },
    opt: { requirements: validRequirements },
  });
}

function validSubmission(value: unknown) {
  return shaped(value, {
    str: ["_id", "taskId", "claimId", "testerHandle", "testerWallet", "testerNotes", "videoStorageId", "videoMimeType", "videoSha256"],
    num: ["_creationTime", "videoSizeBytes", "createdAt"],
    optStr: ["testerId", "screenshotStorageId", "asnOrg", "aiSummary", "reviewNote", "automaticPayoutBlockedReason"],
    optNum: ["videoDurationSec", "localAmount", "fxRate"], optOne: { countryCode: COUNTRIES, reviewDecision: ["approved", "rejected"] },
    one: { verdictStatus: VERDICT_STATUSES },
    check: {
      videoUrl: (url) => typeof url === "string" || url === null,
      screenshotUrl: (url) => typeof url === "string" || url === null,
      verdictChecks: (checks) => Array.isArray(checks) && checks.every((check) => shaped(check, {
        str: ["id", "label", "detail"], bool: ["passed"], one: { severity: ["hard", "soft"] },
      })),
    },
    opt: { stepResults: validStepResults, recordingFacts: validRecordingFacts },
  });
}

function validLedger(value: unknown) {
  return shaped(value, {
    optStr: ["linkedWalletAddress"], optNum: ["lastDepositCheckAt"],
    check: {
      deposits: (deposits) => Array.isArray(deposits) && deposits.every((deposit) => shaped(deposit, {
        str: ["id"], num: ["amountUnits", "recordedAt"],
      })),
      returns: (returns) => Array.isArray(returns) && returns.every((entry) => shaped(entry, {
        str: ["taskId"], num: ["recordedAt"],
      })),
    },
  });
}

function isSavedPreview(parsed: unknown): parsed is SavedPreview {
  if (!isRecord(parsed) || parsed.version !== 3) return false;
  if (parsed._revision !== undefined && typeof parsed._revision !== "number") return false;
  if (!Array.isArray(parsed.tasks) || !Array.isArray(parsed.claims) || !Array.isArray(parsed.submissions) || !Array.isArray(parsed.payouts)) return false;
  return shaped(parsed.me, {
    str: ["_id", "tokenIdentifier", "email", "name"], num: ["_creationTime", "createdAt", "updatedAt"],
    one: { authProvider: ["google", "github", "password"], activeRole: ["client", "tester"] },
    optStr: ["avatarUrl", "projectName", "projectUrl", "contactHandle", "countryCode", "connectedWallet", "payoutAddress"],
    optNum: ["lastSeenAt"], opt: { testerProfile: validTesterProfile },
  }) && shaped(parsed.policy, {
    str: ["_id", "ownerId"], num: ["_creationTime", "maxPerTaskUsdt", "weeklyCapUsdt", "updatedAt"], bool: ["paused"],
    optStr: ["linkedWalletAddress"], one: { defaultPayoutMode: ["auto", "manual"] },
    check: { allowedCorridors: (corridors) => stringArray(corridors) && corridors.every((corridor) => CORRIDORS.includes(corridor)) },
  }) && parsed.tasks.every(validTask)
    && parsed.claims.every((claim) => shaped(claim, {
      str: ["_id", "taskId", "nonce"], num: ["_creationTime", "expiresAt", "createdAt"],
      optStr: ["testerId", "guestAccessHash"], optNum: ["uploadUrlsIssued", "verificationAttempts", "submissionGraceExpiresAt"],
      one: { status: CLAIM_STATUSES },
    }))
    && parsed.submissions.every(validSubmission)
    && parsed.payouts.every((payout) => shaped(payout, {
      str: ["_id", "taskId", "submissionId", "ownerId", "recipientWallet"], num: ["_creationTime", "rewardUsdt", "createdAt", "updatedAt"],
      optStr: ["testerId", "callsId", "txHash", "firmBuyAmountRaw", "firmTakerPaysRaw", "ripioUrl", "error", "failureReason"],
      optNum: ["localAmount", "fxRate", "attempt", "attemptStartedAt", "settlementQueueSteps", "settlementQueuedAt", "sendStartedAt", "textileOrderDeadlineMs", "sendBlockNumber", "spentUsdt", "relayFeeUsdt"],
      one: { corridor: CORRIDORS, status: ["settling", "paid", "failed"] },
    }))
    && (parsed.ledger === undefined || validLedger(parsed.ledger))
    && (parsed.telegram === undefined || shaped(parsed.telegram, {
      str: ["botUsername"], bool: ["linked", "testerEnabled", "clientEnabled"],
    }));
}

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

function readStoredState(): PreviewWorkspace | null {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (!saved) return null;
    const parsed: unknown = JSON.parse(saved);
    return isSavedPreview(parsed) ? withPreviewDefaults(parsed) : null;
  } catch {
    return null;
  }
}

export function loadState(): PreviewWorkspace {
  // Corrupt or blocked storage: start from the sample data.
  return readStoredState() ?? withPreviewDefaults(createPreviewSeed(Date.now()));
}

function revision(state: PreviewWorkspace) {
  return state._revision ?? 0;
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

function sweepSettlements(state: PreviewWorkspace, now: number): PreviewWorkspace {
  const due = state.payouts.filter((payout) =>
    payout.status === "settling" && now - payout.updatedAt >= PREVIEW_SETTLEMENT_MS);
  if (!due.length) return state;
  const payoutIds = new Set(due.map((payout) => payout._id));
  const taskIds = new Set(due.map((payout) => payout.taskId));
  const submissionIds = new Set(due.map((payout) => payout.submissionId));
  return {
    ...state,
    tasks: state.tasks.map((task) => taskIds.has(task._id) && task.status === "in_review"
      ? { ...task, status: "paid", updatedAt: now } : task),
    payouts: state.payouts.map((payout) => payoutIds.has(payout._id)
      ? { ...payout, status: "paid", updatedAt: now } : payout),
    // A stored payout already represents an approval, including older payouts with no decision recorded.
    submissions: state.submissions.map((submission) => submissionIds.has(submission._id) && !submission.reviewDecision
      ? { ...submission, reviewDecision: "approved" } : submission),
  };
}

function compactDeposits(deposits: PreviewLedger["deposits"]): PreviewLedger["deposits"] {
  if (deposits.length <= MAX_PERSISTED_LEDGER_ENTRIES) return deposits;
  const rolled = deposits.slice(MAX_PERSISTED_LEDGER_ENTRIES - 1);
  return [
    ...deposits.slice(0, MAX_PERSISTED_LEDGER_ENTRIES - 1),
    {
      id: "demo_deposit_compacted",
      amountUnits: rolled.reduce((sum, deposit) => sum + deposit.amountUnits, 0),
      recordedAt: rolled[0]?.recordedAt ?? 0,
    },
  ];
}

function trimForPersistence(state: PreviewWorkspace, maxInlineVideos: number): PreviewWorkspace {
  let inlineVideos = 0;
  return {
    ...state,
    submissions: state.submissions.map((submission) => {
      if (submission.videoUrl?.startsWith("blob:")) return { ...submission, videoUrl: null };
      if (!submission.videoUrl?.startsWith("data:")) return submission;
      inlineVideos += 1;
      return inlineVideos <= maxInlineVideos ? submission : { ...submission, videoUrl: null };
    }),
    ledger: {
      ...state.ledger,
      deposits: compactDeposits(state.ledger.deposits),
      returns: state.ledger.returns.slice(-MAX_PERSISTED_LEDGER_ENTRIES),
    },
  };
}

function isQuotaError(error: unknown) {
  return error instanceof DOMException && (
    error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED"
  );
}

function persistState(state: PreviewWorkspace) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return state;
  } catch (error) {
    if (!isQuotaError(error)) return state;
  }
  let trimmed = trimForPersistence(state, MAX_PERSISTED_INLINE_VIDEOS);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch (error) {
    if (!isQuotaError(error)) return state;
    // Even one recording can fill storage. Preserve the review, claim and payout without it.
    trimmed = trimForPersistence(trimmed, 0);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Preview still works in memory when storage cannot hold even the records alone.
    }
  }
  return { ...state, submissions: trimmed.submissions };
}

export function createStore() {
  let state = sweepExpirations(loadState());
  let telegramTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const store = {
    get: () => state,
    set(update: (current: PreviewWorkspace) => PreviewWorkspace) {
      const stored = readStoredState();
      const base = stored && revision(stored) >= revision(state) ? stored : state;
      const next = sweepExpirations(update(base));
      if (next === stored) {
        if (revision(next) === revision(state)) return;
        state = next;
      } else {
        state = persistState({ ...next, _revision: revision(base) + 1 });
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
      const stored = readStoredState();
      // An older persisted snapshot must not erase a write that only fit in memory.
      if (stored && revision(stored) < revision(state)) return;
      state = sweepExpirations(stored ?? withPreviewDefaults(createPreviewSeed(Date.now())));
      notify();
    },
    sweep() {
      const now = Date.now();
      const sweep = (current: PreviewWorkspace) => sweepSettlements(sweepExpirations(current, now), now);
      if (sweep(state) !== state) this.set(sweep);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  store.sweep();
  return store;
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
  registerPreviewLinkSource(() => sharedStore?.get().tasks.map((task) => task.linkSecret) ?? []);
  return sharedStore;
}

export function clearPreviewData() {
  sharedStore?.cancelTelegramLink();
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } finally {
    // Blocked storage must not leave the old sample workspace in memory for the next visit.
    sharedStore = null;
  }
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

/** The upkeep sweep also finishes payouts after a reload cancels this timer. */
export function settleLater(store: Store) {
  window.setTimeout(() => store.sweep(), PREVIEW_SETTLEMENT_MS);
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
