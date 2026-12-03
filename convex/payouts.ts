import { ConvexError, v } from "convex/values";
import { isAddress, zeroAddress } from "viem";
import { CORRIDOR_TOKENS, isTransactionHash } from "../src/lib/celo-config";
import { INSUFFICIENT_BALANCE, rewardToUnits } from "../src/lib/ledger-money";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { requireOwnedTask, requireUser } from "./lib/auth";
import { finishTaskReserve, reserveTaskReward, tryReserveTaskReward } from "./lib/ledger";
import {
  checkTaskPolicy, committedPayoutUnits, findWalletPolicy, fitsWeeklyCap, hasSendEvidence, requireWalletPolicy, taskPolicyViolation, WEEK_MS,
} from "./lib/policy";
import { scheduleTelegram, telegramReason } from "./lib/telegram";
import { changeTesterStats } from "./lib/testerStats";

const SETTLEMENT_TIMEOUT_MS = 12 * 60_000;
export const SETTLEMENT_QUEUE_DELAY_MS = 15_000;
export const MAX_SETTLEMENT_QUEUE_STEPS = 40;
const MANUAL_CHECK = "The payout may have been sent. Check it manually before making another payment.";
export const EXPIRED_QUOTE = "The Textile firm quote expired before submission. You can retry this payout.";
const RECONCILE_DELAYS_MS = [30_000, 120_000, 300_000, 900_000] as const;

const attemptArgs = { payoutId: v.id("payouts"), attempt: v.number() };

export async function scheduleSettlement(ctx: MutationCtx, payoutId: Id<"payouts">, attempt: number) {
  await ctx.scheduler.runAfter(0, internal.payoutSettlement.settle, { payoutId, attempt });
  // Convex does not retry a scheduled action that crashes or times out.
  await ctx.scheduler.runAfter(SETTLEMENT_TIMEOUT_MS, internal.payouts.expireAttempt, { payoutId, attempt });
}

export function reconcileRetryDelay(step: number): number | undefined {
  return RECONCILE_DELAYS_MS[Math.max(0, Math.floor(step))];
}

function reconciliationDetails(payout: Doc<"payouts">) {
  const { sendTreasury, firmBuyAmountRaw, firmTakerPaysRaw, textileOrderDeadlineMs, sendBlockNumber } = payout;
  // Old rows lack the original treasury and the finalized block anchor.
  return payout.attempt !== undefined && payout.sendStartedAt !== undefined &&
    sendTreasury !== undefined && isAddress(sendTreasury) && sendTreasury !== zeroAddress &&
    firmBuyAmountRaw !== undefined && firmTakerPaysRaw !== undefined &&
    textileOrderDeadlineMs !== undefined && Number.isSafeInteger(textileOrderDeadlineMs) && textileOrderDeadlineMs > 0 &&
    sendBlockNumber !== undefined && Number.isSafeInteger(sendBlockNumber) && sendBlockNumber >= 0 &&
    (!payout.txHash || isTransactionHash(payout.txHash)) &&
    isAddress(payout.recipientWallet.toLowerCase())
    ? { sendTreasury, firmBuyAmountRaw, firmTakerPaysRaw, textileOrderDeadlineMs, sendBlockNumber }
    : null;
}

async function failAttempt(
  ctx: MutationCtx,
  payout: Doc<"payouts">,
  reason: string,
  relay?: { callsId?: string; txHash?: string },
) {
  const sentEvidence = hasSendEvidence(payout) || Boolean(relay?.callsId || relay?.txHash);
  const failureReason = sentEvidence ? MANUAL_CHECK : reason;
  const newlyFailed = payout.status !== "failed";
  const relayMatches = !payout.callsId || payout.callsId === relay?.callsId;
  await ctx.db.patch("payouts", payout._id, {
    status: "failed", failureReason, error: failureReason, updatedAt: Date.now(),
    callsId: payout.callsId ?? relay?.callsId,
    txHash: payout.txHash ?? (relayMatches ? relay?.txHash?.toLowerCase() : undefined),
  });
  if (sentEvidence && reconciliationDetails(payout)) {
    await ctx.scheduler.runAfter(RECONCILE_DELAYS_MS[0], internal.payoutSettlement.reconcile, {
      payoutId: payout._id, attempt: payout.attempt, step: 0,
    });
  }
  if (newlyFailed) {
    await scheduleTelegram(ctx, {
      userId: payout.ownerId,
      role: "client",
      text: `Payout failed: ${telegramReason(failureReason, "Settlement failed.")}`,
      path: `/app/tasks/${payout.taskId}`,
    });
  }
}

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    return ctx.db.query("payouts")
      .withIndex("by_owner_createdAt", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .collect();
  },
});

export const listPaidProofs = query({
  args: {},
  handler: async (ctx) => {
    const recent = await ctx.db.query("payouts")
      .withIndex("by_status_updatedAt", (q) => q.eq("status", "paid"))
      .order("desc")
      .take(50);
    // The public proof page also sums these rows for its seven-day total.
    const weekAgo = Date.now() - WEEK_MS;
    const payouts = recent.length === 50 && recent[49].updatedAt >= weekAgo
      ? await ctx.db.query("payouts").withIndex("by_status_updatedAt", (q) =>
        q.eq("status", "paid").gte("updatedAt", weekAgo),
      ).order("desc").collect()
      : recent;
    return payouts.flatMap(({ txHash, corridor, rewardUsdt, spentUsdt, relayFeeUsdt, localAmount, attributionTagVerified, updatedAt }) =>
      txHash ? [{ txHash, corridor, rewardUsdt, spentUsdt, relayFeeUsdt, localAmount, attributionTagVerified, settledAt: updatedAt }] : [],
    );
  },
});

export const retry = mutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const user = await requireUser(ctx);
    const payout = await ctx.db.get("payouts", payoutId);
    if (!payout || payout.ownerId !== user._id) throw new ConvexError("Payout not found.");
    const task = await requireOwnedTask(ctx, payout.taskId, user._id);
    if (payout.status !== "failed" || task.status !== "in_review") {
      throw new ConvexError("This payout is unavailable for retry.");
    }
    if (hasSendEvidence(payout)) {
      if (!reconciliationDetails(payout)) throw new ConvexError(MANUAL_CHECK);
      await ctx.scheduler.runAfter(0, internal.payoutSettlement.reconcile, { payoutId, attempt: payout.attempt, step: 0 });
      return;
    }
    const policy = await requireWalletPolicy(ctx, user._id);
    checkTaskPolicy(policy, payout);
    const now = Date.now();
    if (!await fitsWeeklyCap(ctx, policy, payout.rewardUsdt, now)) {
      throw new ConvexError("This payout would exceed the weekly cap.");
    }

    await reserveTaskReward(ctx, task);
    const attempt = (payout.attempt ?? 0) + 1;
    await ctx.db.patch("payouts", payoutId, {
      status: "settling", attempt, attemptStartedAt: undefined, settlementQueueSteps: undefined, settlementQueuedAt: undefined,
      failureReason: undefined, error: undefined, updatedAt: now,
    });
    await scheduleSettlement(ctx, payoutId, attempt);
  },
});

export const cancelFailed = mutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const user = await requireUser(ctx);
    const payout = await ctx.db.get("payouts", payoutId);
    if (!payout || payout.ownerId !== user._id) throw new ConvexError("Payout not found.");
    const task = await requireOwnedTask(ctx, payout.taskId, user._id);
    if (payout.status !== "failed" || task.status !== "in_review") {
      throw new ConvexError("This payout cannot be cancelled.");
    }
    if (hasSendEvidence(payout)) throw new ConvexError(MANUAL_CHECK);

    const submission = await ctx.db.get("submissions", payout.submissionId);
    if (!submission || submission.taskId !== task._id || submission.claimId !== task.activeClaimId ||
        (submission.verdictStatus !== "approved" && submission.verdictStatus !== "needs_review") ||
        submission.reviewDecision === "rejected") {
      throw new ConvexError("This submission is unavailable for review.");
    }

    await changeTesterStats(ctx, submission.testerId, { videosApproved: -1 });
    await ctx.db.patch("submissions", submission._id, {
      reviewDecision: undefined,
      reviewNote: undefined,
      automaticPayoutBlockedReason: undefined,
    });
    await ctx.db.patch("tasks", task._id, { updatedAt: Date.now() });
    await ctx.db.delete("payouts", payoutId);
  },
});

export const getForSettlement = internalQuery({
  args: attemptArgs,
  handler: async (ctx, { payoutId, attempt }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    return payout?.status === "settling" && payout.attempt === attempt ? payout : null;
  },
});

export const startAttempt = internalMutation({
  args: attemptArgs,
  handler: async (ctx, { payoutId, attempt }): Promise<boolean> => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (payout?.status !== "settling" || payout.attempt !== attempt ||
        payout.attemptStartedAt !== undefined || hasSendEvidence(payout)) return false;
    const task = await ctx.db.get("tasks", payout.taskId);
    if (!task || task.ownerId !== payout.ownerId || task.status !== "in_review" || task.rewardUsdt !== payout.rewardUsdt) {
      await failAttempt(ctx, payout, "The task is unavailable for payout.");
      return false;
    }
    if (!await tryReserveTaskReward(ctx, task)) {
      await failAttempt(ctx, payout, INSUFFICIENT_BALANCE);
      return false;
    }
    const now = Date.now();
    const settling = await ctx.db.query("payouts")
      .withIndex("by_status_updatedAt", (q) => q.eq("status", "settling"))
      .collect();
    const anotherActive = settling.some((other) =>
      other._id !== payoutId && other.attemptStartedAt !== undefined &&
      other.attemptStartedAt + SETTLEMENT_TIMEOUT_MS > now,
    );
    if (anotherActive) {
      await ctx.db.patch("payouts", payoutId, {
        settlementQueueSteps: (payout.settlementQueueSteps ?? 0) + 1,
        settlementQueuedAt: now,
      });
      return false;
    }
    await ctx.db.patch("payouts", payoutId, {
      attemptStartedAt: Date.now(), settlementQueueSteps: undefined, settlementQueuedAt: undefined,
    });
    return true;
  },
});

export const startSend = internalMutation({
  args: {
    ...attemptArgs,
    firmBuyAmountRaw: v.string(),
    firmTakerPaysRaw: v.string(),
    textileOrderDeadlineMs: v.number(),
    sendBlockNumber: v.number(),
    sendTreasury: v.string(),
  },
  handler: async (ctx, { payoutId, attempt, ...send }): Promise<boolean> => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (payout?.status !== "settling" || payout.attempt !== attempt ||
        payout.attemptStartedAt === undefined || hasSendEvidence(payout)) return false;

    const now = Date.now();
    const [task, policy, committed] = await Promise.all([
      ctx.db.get("tasks", payout.taskId),
      findWalletPolicy(ctx, payout.ownerId),
      committedPayoutUnits(ctx, payout.ownerId, now),
    ]);
    if (!task || task.ownerId !== payout.ownerId || task.status !== "in_review" || task.rewardUsdt !== payout.rewardUsdt) {
      await failAttempt(ctx, payout, "The task is unavailable for payout.");
      return false;
    }
    if (!policy) {
      await failAttempt(ctx, payout, "Wallet policy not found.");
      return false;
    }
    const violation = taskPolicyViolation(policy, payout);
    if (violation) {
      await failAttempt(ctx, payout, violation);
      return false;
    }
    if (committed > Math.round(policy.weeklyCapUsdt * 1e6)) {
      await failAttempt(ctx, payout, "This payout would exceed the weekly cap.");
      return false;
    }

    // An attempt started before the ledger was deployed must still have funds before it can send.
    if (!await tryReserveTaskReward(ctx, task)) {
      await failAttempt(ctx, payout, INSUFFICIENT_BALANCE);
      return false;
    }
    await ctx.db.patch("payouts", payoutId, { ...send, sendStartedAt: now });
    return true;
  },
});

export const finishQuoteExpiredBeforeBroadcast = internalMutation({
  args: attemptArgs,
  handler: async (ctx, { payoutId, attempt }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (!payout || payout.attempt !== attempt || payout.status === "paid" ||
        payout.sendStartedAt === undefined || payout.callsId || payout.txHash) return;
    // Only the sending action can take this path, before it calls execute.
    await ctx.db.patch("payouts", payoutId, {
      sendStartedAt: undefined, firmBuyAmountRaw: undefined, firmTakerPaysRaw: undefined,
      textileOrderDeadlineMs: undefined, sendBlockNumber: undefined, sendTreasury: undefined,
    });
    await failAttempt(ctx, { ...payout, sendStartedAt: undefined }, EXPIRED_QUOTE);
  },
});

export const recordRelayResult = internalMutation({
  args: { ...attemptArgs, callsId: v.string(), txHash: v.optional(v.string()) },
  handler: async (ctx, { payoutId, attempt, callsId, txHash }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    const hash = txHash?.toLowerCase();
    if (!payout || payout.attempt !== attempt || payout.sendStartedAt === undefined || payout.status === "paid" ||
        !callsId || (payout.callsId && payout.callsId !== callsId) ||
        (hash !== undefined && (!isTransactionHash(hash) || (payout.txHash && payout.txHash.toLowerCase() !== hash)))) return false;
    await ctx.db.patch("payouts", payoutId, { callsId, txHash: hash ?? payout.txHash });
    return true;
  },
});

export const getForReconciliation = internalQuery({
  args: { payoutId: v.id("payouts"), attempt: v.optional(v.number()) },
  handler: async (ctx, { payoutId, attempt }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (payout?.status !== "failed" || payout.attempt === undefined ||
        (attempt !== undefined && payout.attempt !== attempt)) return null;
    const send = reconciliationDetails(payout);
    return send ? { ...payout, ...send, attempt: payout.attempt } : null;
  },
});

export const finishPaid = internalMutation({
  args: {
    ...attemptArgs,
    txHash: v.string(),
    localAmount: v.number(),
    spentUsdt: v.number(),
    relayFeeUsdt: v.optional(v.number()),
    fxRate: v.number(),
    ripioUrl: v.optional(v.string()),
    attributionTagVerified: v.boolean(),
  },
  handler: async (ctx, { payoutId, attempt, ...result }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    const txHash = result.txHash.toLowerCase();
    if (!payout || payout.attempt !== attempt || payout.sendStartedAt === undefined ||
        !isTransactionHash(txHash) || payout.txHash?.toLowerCase() !== txHash) return false;
    if (payout.status === "paid") return true;
    // The paid row claims the relay receipt in the same transaction that spends the reservation.
    const claimed = await ctx.db.query("payouts")
      .withIndex("by_status_txHash", (q) => q.eq("status", "paid").eq("txHash", txHash))
      .first();
    if (claimed) return false;
    const task = await ctx.db.get("tasks", payout.taskId);
    if (!task) throw new Error("The paid payout is missing its task.");
    // A pre-ledger attempt already sent on-chain may finish without a reservation.
    await finishTaskReserve(ctx, task, "spend", txHash);
    const now = Date.now();
    const submission = await ctx.db.get("submissions", payout.submissionId);
    await changeTesterStats(ctx, submission?.testerId, {
      totalEarnedUnits: rewardToUnits(payout.rewardUsdt),
      pendingUnits: -rewardToUnits(task.rewardUsdt),
    });
    await ctx.db.patch("payouts", payoutId, {
      ...result, txHash, testerId: submission?.testerId, status: "paid", failureReason: undefined, error: undefined, updatedAt: now,
    });
    await ctx.db.patch("tasks", payout.taskId, { status: "paid", updatedAt: now });
    if (submission?.testerId) {
      const { fiatCode } = CORRIDOR_TOKENS[payout.corridor];
      const amount = result.localAmount.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      await scheduleTelegram(ctx, {
        userId: submission.testerId,
        role: "tester",
        text: `Payment sent: ${amount} ${fiatCode}.`,
        txHash,
        path: "/app/tester/work",
      });
    }
    return true;
  },
});

export const markReconciledUnsent = internalMutation({
  args: { ...attemptArgs, callsId: v.optional(v.string()), txHash: v.optional(v.string()) },
  handler: async (ctx, { payoutId, attempt, callsId, txHash }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    // Reconcile can only clear the markers that its scan actually checked.
    if (payout?.status !== "failed" || payout.attempt !== attempt || !reconciliationDetails(payout) ||
        payout.callsId !== callsId || payout.txHash !== txHash) return false;
    const now = Date.now();
    const reason = "The payment was not sent. You can retry this payout.";
    const priorSend = {
      ...(payout.sendStartedAt === undefined ? {} : { sendStartedAt: payout.sendStartedAt }),
      ...(payout.callsId === undefined ? {} : { callsId: payout.callsId }),
      ...(payout.txHash === undefined ? {} : { txHash: payout.txHash }),
      sendTreasury: payout.sendTreasury,
      markedUnsentAt: now,
    };
    await ctx.db.patch("payouts", payoutId, {
      priorSends: [...(payout.priorSends ?? []), priorSend],
      sendStartedAt: undefined,
      callsId: undefined,
      txHash: undefined,
      firmBuyAmountRaw: undefined,
      firmTakerPaysRaw: undefined,
      textileOrderDeadlineMs: undefined,
      sendBlockNumber: undefined,
      sendTreasury: undefined,
      status: "failed",
      failureReason: reason,
      error: reason,
      updatedAt: now,
    });
    return true;
  },
});

export const finishFailed = internalMutation({
  args: { ...attemptArgs, reason: v.string(), callsId: v.optional(v.string()), txHash: v.optional(v.string()) },
  handler: async (ctx, { payoutId, attempt, reason, ...relay }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (!payout || payout.attempt !== attempt || payout.status === "paid") return;
    if (payout.status === "failed" && !hasSendEvidence(payout)) return;
    await failAttempt(ctx, payout, reason, relay);
  },
});

export const expireAttempt = internalMutation({
  args: attemptArgs,
  handler: async (ctx, { payoutId, attempt }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (payout?.status !== "settling" || payout.attempt !== attempt) return;
    if (payout.attemptStartedAt === undefined && payout.settlementQueuedAt !== undefined &&
        payout.settlementQueuedAt + SETTLEMENT_TIMEOUT_MS > Date.now()) {
      await ctx.scheduler.runAfter(SETTLEMENT_QUEUE_DELAY_MS, internal.payouts.expireAttempt, { payoutId, attempt });
      return;
    }
    const remaining = payout.attemptStartedAt === undefined
      ? 0 : payout.attemptStartedAt + SETTLEMENT_TIMEOUT_MS - Date.now();
    if (remaining > 0) {
      await ctx.scheduler.runAfter(remaining, internal.payouts.expireAttempt, { payoutId, attempt });
      return;
    }
    await failAttempt(ctx, payout, "Settlement timed out before submission. You can retry this payout.");
  },
});

export const markLegacyUnscheduled = internalMutation({
  args: { payoutId: v.id("payouts") },
  handler: async (ctx, { payoutId }) => {
    const payout = await ctx.db.get("payouts", payoutId);
    if (payout?.status !== "settling" || payout.attempt !== undefined) return;
    await failAttempt(ctx, payout, "This payout was created before automatic settlement. You can retry it.");
  },
});
