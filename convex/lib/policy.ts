import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function startOfUtcWeekMs(now: number) {
  const date = new Date(now);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday);
}

export function defaultWalletPolicy(ownerId: Id<"users">, now: number) {
  return {
    ownerId,
    maxPerTaskUsdt: 2,
    weeklyCapUsdt: 10,
    allowedCorridors: ["wBRL", "cNGN", "IDRX", "wCOP", "wARS"],
    defaultPayoutMode: "manual",
    paused: false,
    updatedAt: now,
  } satisfies Omit<Doc<"walletPolicies">, "_id" | "_creationTime">;
}

export function findWalletPolicy(ctx: Pick<QueryCtx, "db">, ownerId: Id<"users">) {
  return ctx.db.query("walletPolicies").withIndex("by_owner", (q) => q.eq("ownerId", ownerId)).unique();
}

export async function requireWalletPolicy(ctx: Pick<QueryCtx, "db">, ownerId: Id<"users">) {
  const policy = await findWalletPolicy(ctx, ownerId);
  if (!policy) throw new ConvexError("Wallet policy not found.");
  return policy;
}

export function validateAmount(amount: number, min: number, max: number, label: string) {
  if (!Number.isFinite(amount) || amount < min || amount > max) {
    throw new ConvexError(`${label} must be between ${min} and ${max} USDT.`);
  }
  if (Math.round(amount * 1e6) / 1e6 !== amount) {
    throw new ConvexError(`${label} must have at most six decimal places.`);
  }
}

export function checkTaskPolicy(
  policy: Doc<"walletPolicies">,
  task: Pick<Doc<"tasks">, "rewardUsdt" | "corridor">,
) {
  const violation = taskPolicyViolation(policy, task);
  if (violation) throw new ConvexError(violation);
}

export function taskPolicyViolation(
  policy: Doc<"walletPolicies">,
  task: Pick<Doc<"tasks">, "rewardUsdt" | "corridor">,
) {
  if (policy.paused) return "Wallet spending is paused.";
  const cap = Math.min(2, policy.maxPerTaskUsdt, policy.weeklyCapUsdt);
  if (!Number.isFinite(task.rewardUsdt) || task.rewardUsdt < 1 || task.rewardUsdt > cap) {
    return `Task reward must be between 1 and ${cap} USDT.`;
  }
  if (Math.round(task.rewardUsdt * 1e6) / 1e6 !== task.rewardUsdt) {
    return "Task reward must have at most six decimal places.";
  }
  if (!policy.allowedCorridors.includes(task.corridor)) return "This corridor is outside your wallet policy.";
  return null;
}

export function hasSendEvidence(payout: Pick<Doc<"payouts">, "sendStartedAt" | "callsId" | "txHash">) {
  return payout.sendStartedAt !== undefined || Boolean(payout.callsId || payout.txHash);
}

export async function committedPayoutUnits(ctx: Pick<QueryCtx, "db">, ownerId: Id<"users">, now: number) {
  const weekStartMs = startOfUtcWeekMs(now);
  const [settling, paid, sendStarted, withCallsId, withTxHash] = await Promise.all([
    ctx.db.query("payouts").withIndex("by_owner_status_updatedAt", (q) =>
      q.eq("ownerId", ownerId).eq("status", "settling"),
    ).collect(),
    ctx.db.query("payouts").withIndex("by_owner_status_updatedAt", (q) =>
      q.eq("ownerId", ownerId).eq("status", "paid").gte("updatedAt", weekStartMs),
    ).collect(),
    // Index each existing marker so unresolved attempts stay committed without reading unsent failures.
    ctx.db.query("payouts").withIndex("by_owner_status_sendStartedAt", (q) =>
      q.eq("ownerId", ownerId).eq("status", "failed").gt("sendStartedAt", undefined),
    ).collect(),
    ctx.db.query("payouts").withIndex("by_owner_status_callsId", (q) =>
      q.eq("ownerId", ownerId).eq("status", "failed").gt("callsId", ""),
    ).collect(),
    ctx.db.query("payouts").withIndex("by_owner_status_txHash", (q) =>
      q.eq("ownerId", ownerId).eq("status", "failed").gt("txHash", ""),
    ).collect(),
  ]);
  const committed = new Map([...settling, ...paid, ...sendStarted, ...withCallsId, ...withTxHash]
    .map((payout) => [payout._id, payout.rewardUsdt]));
  return [...committed.values()].reduce((sum, reward) => sum + Math.round(reward * 1e6), 0);
}

export function getTaskPayout(ctx: Pick<QueryCtx, "db">, taskId: Id<"tasks">) {
  return ctx.db.query("payouts")
    .withIndex("by_task", (q) => q.eq("taskId", taskId))
    .unique();
}

export async function fitsWeeklyCap(
  ctx: Pick<QueryCtx, "db">,
  policy: Doc<"walletPolicies">,
  rewardUsdt: number,
  now: number,
) {
  const committed = await committedPayoutUnits(ctx, policy.ownerId, now);
  return committed + Math.round(rewardUsdt * 1e6) <= Math.round(policy.weeklyCapUsdt * 1e6);
}
