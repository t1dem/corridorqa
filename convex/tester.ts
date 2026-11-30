import { ConvexError, v } from "convex/values";
import { CORRIDOR_TOKENS } from "../src/lib/celo-config";
import { unitsToUsdt } from "../src/lib/ledger-money";
import {
  supportsPaymentMethods, taskFields, taskMismatch,
} from "../src/lib/tester-product";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getCurrentUser, requireUser } from "./lib/auth";
import { verifyVerificationRelease } from "../src/lib/verification-release";
import { requireSubmittableClaim, canAccessClaim, isActiveClaim, SUBMISSION_GRACE_MS } from "./lib/claims";
import { findWalletPolicy } from "./lib/policy";
import { consumeEvidenceLimit } from "./lib/evidenceLimits";
import { findTelegramLink } from "./lib/telegram";
import {
  readTesterEarnings, readTesterStats, recomputeStats, reputationFromStats, TESTER_WORK_HISTORY_LIMIT,
} from "./lib/testerStats";
import { corridorValidator, countryCodeValidator, testerSetupFields } from "./lib/validators";

function publicTask(task: Doc<"tasks">) {
  return {
    _id: task._id,
    title: task.title,
    targetUrl: task.targetUrl,
    targetCountryCode: task.targetCountryCode,
    corridor: task.corridor,
    checklistPrompt: task.checklistPrompt,
    ...taskFields(task),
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

function workTaskDetails(task: Doc<"tasks">) {
  return { ...publicTask(task), visibility: task.visibility, status: task.status };
}

function claimDetails(claim: Doc<"claims">) {
  return {
    _id: claim._id, nonce: claim.nonce, expiresAt: claim.expiresAt, status: claim.status,
    submissionGraceExpiresAt: claim.submissionGraceExpiresAt,
  };
}

function getActiveClaim(ctx: QueryCtx, task: Doc<"tasks">) {
  return task.activeClaimId ? ctx.db.get("claims", task.activeClaimId) : Promise.resolve(null);
}

function isHeld(claim: Doc<"claims"> | null, now: number) {
  return claim?.status === "held" && claim.expiresAt > now;
}

const verificationClaimArgs = {
  missionNonce: v.string(),
  claimId: v.optional(v.string()),
  claimAccessToken: v.optional(v.string()),
};

async function verificationClaim(
  ctx: MutationCtx,
  { missionNonce, claimId, claimAccessToken }: { missionNonce: string; claimId?: string; claimAccessToken?: string },
) {
  const id = claimId
    ? ctx.db.normalizeId("claims", claimId)
    : (await ctx.db.query("claims").withIndex("by_nonce", (q) => q.eq("nonce", missionNonce)).unique())?._id;
  if (!id) throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
  const { claim, task, now } = await requireSubmittableClaim(ctx, { claimId: id, claimAccessToken });
  if (claim.nonce !== missionNonce) {
    throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
  }
  const attempts = claim.verificationAttempts ?? 0;
  if (attempts >= 5) {
    throw new ConvexError({ code: "evidence_limit", message: "Verification limit reached for this claim." });
  }
  return { claim, task, now, attempts, completionExpiresAt: claim.submissionGraceExpiresAt ?? claim.expiresAt + SUBMISSION_GRACE_MS };
}

export const beginVerificationUpload = mutation({
  args: verificationClaimArgs,
  handler: async (ctx, args) => {
    const { claim, completionExpiresAt } = await verificationClaim(ctx, args);
    // The small request grants the fixed grace before the video is transferred. Only POST spends an attempt.
    if (claim.submissionGraceExpiresAt === undefined) {
      await ctx.db.patch("claims", claim._id, { submissionGraceExpiresAt: completionExpiresAt });
    }
    return { completionExpiresAt };
  },
});

export const reserveVerification = mutation({
  args: verificationClaimArgs,
  handler: async (ctx, args) => {
    const { claim, task, now, attempts, completionExpiresAt } = await verificationClaim(ctx, args);
    await consumeEvidenceLimit(ctx, `verify:${claim.testerId ?? task._id}`, 15, now);
    await ctx.db.patch("claims", claim._id, {
      verificationAttempts: attempts + 1,
      submissionGraceExpiresAt: completionExpiresAt,
    });
    const tester = claim.testerId ? await ctx.db.get("users", claim.testerId) : null;
    return {
      testerDeviceModel: tester?.testerProfile?.deviceModel,
      claimId: claim._id,
      missionNonce: claim.nonce,
      missionExpiresAt: claim.expiresAt,
      completionExpiresAt,
      expectedCountryCode: task.targetCountryCode,
      targetUrl: task.targetUrl,
      checklistPrompt: task.checklistPrompt,
      corridor: task.corridor,
      rewardUsdt: task.rewardUsdt,
      attempt: attempts + 1,
    };
  },
});

/** Hands back an attempt when the server failed before the video was judged. */
export const releaseVerification = mutation({
  args: { claimId: v.id("claims"), attempt: v.number(), signature: v.string() },
  handler: async (ctx, { claimId, attempt, signature }) => {
    const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
    if (!secret || !await verifyVerificationRelease(secret, claimId, attempt, signature)) return false;
    const claim = await ctx.db.get("claims", claimId);
    // Only the newest attempt can be returned, and only once.
    if (!claim || claim.verificationAttempts !== attempt) return false;
    await ctx.db.patch("claims", claimId, { verificationAttempts: attempt - 1 });
    return true;
  },
});

function latestSubmission(ctx: QueryCtx, testerId: Id<"users">, taskId: Id<"tasks">) {
  return ctx.db.query("submissions")
    .withIndex("by_tester_task", (q) => q.eq("testerId", testerId).eq("taskId", taskId))
    .order("desc")
    .first();
}

async function ownedSubmission(
  ctx: QueryCtx, testerId: Id<"users">, taskId: Id<"tasks">, submissionId?: Id<"submissions">,
) {
  if (!submissionId) return latestSubmission(ctx, testerId, taskId);
  const submission = await ctx.db.get("submissions", submissionId);
  return submission?.testerId === testerId && submission.taskId === taskId ? submission : null;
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
      updatedAt: payout.updatedAt,
      fxRate: payout.fxRate,
      txHash: payout.txHash,
      failureReason: payout.failureReason ?? payout.error,
      ripioUrl: payout.ripioUrl,
    } : null,
  };
}

export const listPublicOpen = query({
  args: {
    countryCode: v.optional(countryCodeValidator),
    filterCountryCode: v.optional(countryCodeValidator),
  },
  handler: async (ctx, { countryCode: networkCountry, filterCountryCode }) => {
    const user = await getCurrentUser(ctx);
    const filterCountry = filterCountryCode ?? networkCountry;
    const tasks = await (filterCountry
      ? ctx.db.query("tasks").withIndex("by_visibility_status_country", (q) =>
          q.eq("visibility", "public").eq("status", "open").eq("targetCountryCode", filterCountry),
        )
      : ctx.db.query("tasks").withIndex("by_visibility_status", (q) => q.eq("visibility", "public").eq("status", "open")))
      .order("desc").collect();
    const now = Date.now();
    const available = tasks.filter((task) => task.expiresAt > now && task.ownerId !== user?._id);
    const level = user ? reputationFromStats(await readTesterStats(ctx, user)).level : "new";
    const ownerIds = [...new Set(available.map((task) => task.ownerId))];
    const policies = await Promise.all(ownerIds.map((ownerId) => findWalletPolicy(ctx, ownerId)));
    const pausedOwners = new Set(policies.flatMap((policy) => policy?.paused ? [policy.ownerId] : []));
    return available.filter((task) => !pausedOwners.has(task.ownerId)).map((task) => {
      const reason = taskMismatch(task, user?.testerProfile, level, networkCountry ?? null);
      return { ...publicTask(task), forYou: reason === undefined, reason };
    });
  },
});

export const getPublicTaskById = query({
  args: { taskId: v.id("tasks"), submissionId: v.optional(v.id("submissions")) },
  handler: async (ctx, { taskId, submissionId }) => {
    const [task, user] = await Promise.all([ctx.db.get("tasks", taskId), getCurrentUser(ctx)]);
    if (!task) return null;
    const claim = user ? await getActiveClaim(ctx, task) : null;
    const ownClaim = claim && claim.testerId === user?._id ? claim : null;
    if (task.visibility !== "public" && !ownClaim) return null;

    const [details, submission] = await Promise.all([
      taskDetails(ctx, task),
      user ? ownedSubmission(ctx, user._id, taskId, submissionId) : null,
    ]);
    return {
      ...details,
      activeClaim: ownClaim ? claimDetails(ownClaim) : null,
      ...await submissionAndPayout(ctx, submission),
      serverNow: Date.now(),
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

    return { ...details, activeClaim, ...await submissionAndPayout(ctx, submission), serverNow: Date.now() };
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
        return { ...claimDetails(claim), task: workTaskDetails(task) };
      })),
      Promise.all(entries.sort((a, b) => b.createdAt - a.createdAt).slice(0, TESTER_WORK_HISTORY_LIMIT).map(async (entry) => {
        const [task, { submission, payout }] = await Promise.all([
          ctx.db.get("tasks", entry.taskId),
          submissionAndPayout(ctx, entry),
        ]);
        return { submission: submission && { ...submission, task: task && workTaskDetails(task) }, payout };
      })),
    ]);
    return {
      claims: claims.flatMap((claim) => claim ? [claim] : []),
      submissions: work.flatMap(({ submission }) => submission ? [submission] : []),
      payouts: work.flatMap(({ payout }) => payout ? [payout] : []),
    };
  },
});

export const getProfile = query({
  args: {},
  handler: async (ctx) => {
    const tester = await getCurrentUser(ctx);
    if (!tester?.testerProfile) return null;
    const [stats, telegramLink] = await Promise.all([
      readTesterStats(ctx, tester), findTelegramLink(ctx, tester._id),
    ]);
    return {
      ...tester.testerProfile,
      payoutWallet: tester.payoutAddress,
      telegramLinked: Boolean(telegramLink),
      reputation: reputationFromStats(stats),
    };
  },
});

export const updateProfile = mutation({
  args: { ...testerSetupFields, countryCode: v.optional(countryCodeValidator) },
  handler: async (ctx, { countryCode, ...input }) => {
    const tester = await requireUser(ctx);
    const country = countryCode ?? tester.countryCode;
    if (!country) throw new ConvexError("Choose a country for your tester profile.");
    const deviceModel = input.deviceModel.trim();
    const carrier = input.carrier.trim();
    if (![deviceModel, carrier].every((value) => value.length >= 1 && value.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(value))) {
      throw new ConvexError("Enter a device model and carrier using up to 80 characters each.");
    }
    const languages = input.languages.map((language) => language.trim());
    if (languages.length < 1 || languages.length > 10 || new Set(languages).size !== languages.length ||
      languages.some((language) => !/^\p{L}[\p{L}\p{M}\p{N} .()’'-]{0,39}$/u.test(language))) {
      throw new ConvexError("Choose one to ten distinct languages.");
    }
    if (new Set(input.paymentMethods).size !== input.paymentMethods.length ||
      !supportsPaymentMethods(country, input.paymentMethods)) {
      throw new ConvexError("Choose payment methods available in your country.");
    }
    const now = Date.now();
    if (!tester.testerStats) await recomputeStats(ctx, tester);
    await ctx.db.patch("users", tester._id, {
      countryCode: country,
      testerProfile: { ...input, deviceModel, carrier, languages },
      lastSeenAt: now,
      updatedAt: now,
    });
  },
});

export const getEarnings = query({
  args: { fallbackCorridor: v.optional(corridorValidator) },
  handler: async (ctx, { fallbackCorridor }) => {
    const tester = await getCurrentUser(ctx);
    if (!tester) return null;
    const corridor = Object.values(CORRIDOR_TOKENS).find((token) => token.countryCode === tester.countryCode)?.symbol
      ?? fallbackCorridor;
    if (!corridor) return null;
    const { stats, weekUnits, local } = await readTesterEarnings(ctx, tester, Date.now(), corridor);
    return {
      corridor,
      weekUsd: unitsToUsdt(weekUnits),
      allTimeUsd: unitsToUsdt(stats.totalEarnedUnits),
      pendingUsd: unitsToUsdt(stats.pendingUnits),
      ...local,
    };
  },
});
