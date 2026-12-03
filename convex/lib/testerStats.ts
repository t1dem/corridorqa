import type { CorridorSymbol } from "../../src/lib/celo-config";
import { rewardToUnits, unitsToUsdt } from "../../src/lib/ledger-money";
import { testerLevel } from "../../src/lib/tester-product";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { WEEK_MS } from "./policy";

export const TESTER_WORK_HISTORY_LIMIT = 50;

type TesterStats = NonNullable<Doc<"users">["testerStats"]>;

export const EMPTY_TESTER_STATS: TesterStats = {
  videosSent: 0, videosApproved: 0, totalEarnedUnits: 0, pendingUnits: 0,
};

export function reputationFromStats({ videosSent, videosApproved, totalEarnedUnits }: TesterStats) {
  const approvalRate = videosSent ? videosApproved / videosSent : 0;
  return {
    videosSent, videosApproved, approvalRate, totalEarnedUsd: unitsToUsdt(totalEarnedUnits),
    level: testerLevel(videosApproved, approvalRate),
  };
}

export function canBeReviewed(verdict: Doc<"submissions">["verdictStatus"]) {
  return verdict === "approved" || verdict === "needs_review" || verdict === "pending";
}

function addLocalPayout(
  local: { weekLocal: number; allTimeLocal: number }, payout: Doc<"payouts">, inWeek: boolean, corridor?: CorridorSymbol,
) {
  if (payout.corridor !== corridor) return;
  const amount = payout.localAmount ?? payout.rewardUsdt * (payout.fxRate ?? 0);
  local.allTimeLocal += amount;
  if (inWeek) local.weekLocal += amount;
}

async function scanTesterHistory(ctx: QueryCtx, tester: Doc<"users">, now: number, corridor?: CorridorSymbol) {
  const stats = { ...EMPTY_TESTER_STATS };
  const local = { weekLocal: 0, allTimeLocal: 0 };
  const unindexedPayouts: Doc<"payouts">["_id"][] = [];
  let weekUnits = 0;
  const submissions = ctx.db.query("submissions").withIndex("by_tester_task", (q) => q.eq("testerId", tester._id));

  for await (const submission of submissions) {
    stats.videosSent++;
    if (submission.reviewDecision === "rejected") continue;
    const payout = await ctx.db.query("payouts").withIndex("by_submission", (q) => q.eq("submissionId", submission._id)).unique();
    if (payout && !payout.testerId) unindexedPayouts.push(payout._id);
    // Older automatic payouts left reviewDecision unset.
    if (submission.reviewDecision === "approved" || (submission.verdictStatus === "approved" && payout)) {
      stats.videosApproved++;
    }
    if (payout?.status === "paid") {
      const amount = rewardToUnits(payout.rewardUsdt);
      const inWeek = payout.updatedAt >= now - WEEK_MS;
      stats.totalEarnedUnits += amount;
      if (inWeek) weekUnits += amount;
      addLocalPayout(local, payout, inWeek, corridor);
    } else if (submission.reviewDecision === "approved" || canBeReviewed(submission.verdictStatus)) {
      const task = await ctx.db.get("tasks", submission.taskId);
      if (task) stats.pendingUnits += rewardToUnits(task.rewardUsdt);
    }
  }
  return { stats, weekUnits, local, unindexedPayouts };
}

export async function readTesterStats(ctx: QueryCtx, tester: Doc<"users">) {
  // Legacy accounts can be read before their first write or the internal backfill.
  return tester.testerStats ?? (await scanTesterHistory(ctx, tester, Date.now())).stats;
}

async function backfillPayoutTester(ctx: MutationCtx, tester: Doc<"users">, payoutIds: Doc<"payouts">["_id"][]) {
  for (const payoutId of payoutIds) await ctx.db.patch("payouts", payoutId, { testerId: tester._id });
}

export async function recomputeStats(ctx: MutationCtx, tester: Doc<"users">) {
  const { stats, unindexedPayouts } = await scanTesterHistory(ctx, tester, Date.now());
  await backfillPayoutTester(ctx, tester, unindexedPayouts);
  await ctx.db.patch("users", tester._id, { testerStats: stats });
  return stats;
}

// Call before changing the underlying submission or payout so a legacy backfill sees the old state.
export async function changeTesterStats(ctx: MutationCtx, testerId: Doc<"users">["_id"] | undefined, delta: Partial<TesterStats>) {
  if (!testerId) return;
  const tester = await ctx.db.get("users", testerId);
  if (!tester) return;
  let stats = tester.testerStats;
  if (!stats) {
    const history = await scanTesterHistory(ctx, tester, Date.now());
    await backfillPayoutTester(ctx, tester, history.unindexedPayouts);
    stats = history.stats;
  }
  await ctx.db.patch("users", testerId, { testerStats: {
    videosSent: stats.videosSent + (delta.videosSent ?? 0),
    videosApproved: stats.videosApproved + (delta.videosApproved ?? 0),
    totalEarnedUnits: stats.totalEarnedUnits + (delta.totalEarnedUnits ?? 0),
    pendingUnits: stats.pendingUnits + (delta.pendingUnits ?? 0),
  } });
}

export async function readTesterEarnings(ctx: QueryCtx, tester: Doc<"users">, now = Date.now(), corridor?: CorridorSymbol) {
  if (!tester.testerStats) return scanTesterHistory(ctx, tester, now, corridor);
  const weekAgo = now - WEEK_MS;
  const paidPayouts = ctx.db.query("payouts").withIndex("by_tester_status_updatedAt", (q) => {
    const paid = q.eq("testerId", tester._id).eq("status", "paid");
    return corridor ? paid : paid.gte("updatedAt", weekAgo);
  });
  const local = { weekLocal: 0, allTimeLocal: 0 };
  let weekUnits = 0;
  for await (const payout of paidPayouts) {
    const inWeek = payout.updatedAt >= weekAgo;
    if (inWeek) weekUnits += rewardToUnits(payout.rewardUsdt);
    addLocalPayout(local, payout, inWeek, corridor);
  }
  return { stats: tester.testerStats, weekUnits, local };
}
