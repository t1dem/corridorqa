import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { getCurrentUser, requireUser } from "./lib/auth";
import { requireActiveClaim, canAccessClaim, isActiveClaim } from "./lib/claims";
import { findWalletPolicy } from "./lib/policy";
import { consumeEvidenceLimit } from "./lib/evidenceLimits";
import { countryCodeValidator } from "./lib/validators";

function publicTask(task: Doc<"tasks">) {
  return {
    _id: task._id,
    title: task.title,
    targetUrl: task.targetUrl,
    targetCountryCode: task.targetCountryCode,
    corridor: task.corridor,
    checklistPrompt: task.checklistPrompt,
    rewardUsdt: task.rewardUsdt,
    payoutMode: task.payoutMode,
    proofRequirement: task.proofRequirement,
    expiresAt: task.expiresAt,
    createdAt: task.createdAt,
  };
}

async function taskDetails(ctx: QueryCtx, task: Doc<"tasks">) {
  const policy = await findWalletPolicy(ctx, task.ownerId);
  return { ...publicTask(task), visibility: task.visibility, status: task.status, ownerPaused: policy?.paused ?? false };
}

function claimDetails(claim: Doc<"claims">) {
  return { _id: claim._id, nonce: claim.nonce, expiresAt: claim.expiresAt, status: claim.status };
}

function getActiveClaim(ctx: QueryCtx, task: Doc<"tasks">) {
  return task.activeClaimId ? ctx.db.get("claims", task.activeClaimId) : Promise.resolve(null);
}

function isHeld(claim: Doc<"claims"> | null, now: number) {
  return claim?.status === "held" && claim.expiresAt > now;
}

export const reserveVerification = mutation({
  args: {
    missionNonce: v.string(),
    claimId: v.optional(v.string()),
    claimAccessToken: v.optional(v.string()),
  },
  handler: async (ctx, { missionNonce, claimId, claimAccessToken }) => {
    const id = claimId
      ? ctx.db.normalizeId("claims", claimId)
      : (await ctx.db.query("claims").withIndex("by_nonce", (q) => q.eq("nonce", missionNonce)).unique())?._id;
    if (!id) throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
    const { claim, task, now } = await requireActiveClaim(ctx, { claimId: id, claimAccessToken });
    if (claim.nonce !== missionNonce) {
      throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
    }
    const attempts = claim.verificationAttempts ?? 0;
    if (attempts >= 5) {
      throw new ConvexError({ code: "evidence_limit", message: "Verification limit reached for this claim." });
    }
    await consumeEvidenceLimit(ctx, `verify:${claim.testerId ?? task._id}`, 15, now);
    await ctx.db.patch("claims", id, { verificationAttempts: attempts + 1 });
    return {
      claimId: id,
      missionNonce: claim.nonce,
      missionExpiresAt: claim.expiresAt,
      expectedCountryCode: task.targetCountryCode,
      targetUrl: task.targetUrl,
      checklistPrompt: task.checklistPrompt,
      corridor: task.corridor,
      rewardUsdt: task.rewardUsdt,
    };
  },
});

function latestSubmission(ctx: QueryCtx, testerId: Id<"users">, taskId: Id<"tasks">) {
  return ctx.db.query("submissions")
    .withIndex("by_tester_task", (q) => q.eq("testerId", testerId).eq("taskId", taskId))
    .order("desc")
    .first();
}

async function submissionAndPayout(ctx: QueryCtx, submission: Doc<"submissions"> | null) {
  if (!submission) return { submission: null, payout: null };
  const [videoUrl, payout] = await Promise.all([
    ctx.storage.getUrl(submission.videoStorageId),
    ctx.db.query("payouts").withIndex("by_submission", (q) => q.eq("submissionId", submission._id)).unique(),
  ]);
  return {
    submission: { ...submission, videoUrl },
    payout: payout ? {
      _id: payout._id,
      taskId: payout.taskId,
      submissionId: payout.submissionId,
      status: payout.status,
      rewardUsdt: payout.rewardUsdt,
      localAmount: payout.localAmount,
      fxRate: payout.fxRate,
      txHash: payout.txHash,
      failureReason: payout.failureReason ?? payout.error,
      ripioUrl: payout.ripioUrl,
    } : null,
  };
}

export const listPublicOpen = query({
  args: { countryCode: v.optional(countryCodeValidator) },
  handler: async (ctx, { countryCode }) => {
    const [user, tasks] = await Promise.all([
      getCurrentUser(ctx),
      ctx.db.query("tasks").withIndex("by_visibility_status", (q) => q.eq("visibility", "public").eq("status", "open"))
        .order("desc").collect(),
    ]);
    const now = Date.now();
    const available = tasks.filter((task) =>
      task.expiresAt > now && task.ownerId !== user?._id && (!countryCode || task.targetCountryCode === countryCode),
    );
    const ownerIds = [...new Set(available.map((task) => task.ownerId))];
    const policies = await Promise.all(ownerIds.map((ownerId) => findWalletPolicy(ctx, ownerId)));
    const pausedOwners = new Set(policies.flatMap((policy) => policy?.paused ? [policy.ownerId] : []));
    return available.filter((task) => !pausedOwners.has(task.ownerId)).map(publicTask);
  },
});

export const getPublicTaskById = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const [task, user] = await Promise.all([ctx.db.get("tasks", taskId), getCurrentUser(ctx)]);
    if (!task) return null;
    const claim = user ? await getActiveClaim(ctx, task) : null;
    const ownClaim = claim && claim.testerId === user?._id ? claim : null;
    if (task.visibility !== "public" && !ownClaim) return null;

    const [details, submission] = await Promise.all([
      taskDetails(ctx, task),
      user ? latestSubmission(ctx, user._id, taskId) : null,
    ]);
    return {
      ...details,
      activeClaim: ownClaim ? claimDetails(ownClaim) : null,
      ...await submissionAndPayout(ctx, submission),
    };
  },
});

export const getByLinkSecret = query({
  args: {
    linkSecret: v.string(),
    claimId: v.optional(v.id("claims")),
    claimAccessToken: v.optional(v.string()),
  },
  handler: async (ctx, { linkSecret, claimId, claimAccessToken }) => {
    const [task, user] = await Promise.all([
      ctx.db.query("tasks").withIndex("by_linkSecret", (q) => q.eq("linkSecret", linkSecret)).unique(),
      getCurrentUser(ctx),
    ]);
    if (!task) return null;

    const [claim, requestedClaim, details] = await Promise.all([
      getActiveClaim(ctx, task),
      claimId ? ctx.db.get("claims", claimId) : null,
      taskDetails(ctx, task),
    ]);
    const selectedClaim = requestedClaim?.taskId === task._id &&
      await canAccessClaim(requestedClaim, user?._id, claimAccessToken) ? requestedClaim : null;
    const submission = selectedClaim
      ? await ctx.db.query("submissions").withIndex("by_claim", (q) => q.eq("claimId", selectedClaim._id)).unique()
      : user ? await latestSubmission(ctx, user._id, task._id) : null;
    const activeClaim = claim && await canAccessClaim(
      claim, user?._id, claim._id === claimId ? claimAccessToken : undefined,
    )
      ? claimDetails(claim)
      : claim && isActiveClaim(task, claim, Date.now()) ? { status: "held" as const } : null;

    return { ...details, activeClaim, ...await submissionAndPayout(ctx, submission) };
  },
});

export const listMyWork = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const [heldClaims, entries] = await Promise.all([
      ctx.db.query("claims").withIndex("by_tester_status", (q) => q.eq("testerId", user._id).eq("status", "held"))
        .order("desc").collect(),
      ctx.db.query("submissions").withIndex("by_tester_task", (q) => q.eq("testerId", user._id)).collect(),
    ]);
    const now = Date.now();
    const [claims, work] = await Promise.all([
      Promise.all(heldClaims.filter((claim) => isHeld(claim, now)).map(async (claim) => {
        const task = await ctx.db.get("tasks", claim.taskId);
        if (!task || !isActiveClaim(task, claim, now)) return null;
        return { ...claimDetails(claim), task: await taskDetails(ctx, task) };
      })),
      Promise.all(entries.sort((a, b) => b.createdAt - a.createdAt).map(async (entry) => {
        const [task, { submission, payout }] = await Promise.all([
          ctx.db.get("tasks", entry.taskId),
          submissionAndPayout(ctx, entry),
        ]);
        return { submission: submission && { ...submission, task: task && await taskDetails(ctx, task) }, payout };
      })),
    ]);
    return {
      claims: claims.flatMap((claim) => claim ? [claim] : []),
      submissions: work.flatMap(({ submission }) => submission ? [submission] : []),
      payouts: work.flatMap(({ payout }) => payout ? [payout] : []),
    };
  },
});
