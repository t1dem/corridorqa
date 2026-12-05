import { Base64, ConvexError, convexToJson, v, type Value } from "convex/values";
import {
  MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_SEC, MIN_VIDEO_DURATION_SEC, VIDEO_MIME_TYPES,
  verifyTesterVerification,
} from "../src/lib/tester-verification";
import { isReservedSettlementAddress } from "../src/lib/celo-config";
import { INSUFFICIENT_BALANCE, rewardToUnits } from "../src/lib/ledger-money";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getCurrentUser, requireOwnedTask, requireUser, validateEvmAddress } from "./lib/auth";
import {
  canAccessClaim, claimAccessArgs, isActiveOrSubmissionGraceClaim, requireSubmittableClaim,
} from "./lib/claims";
import { treasuryAddress } from "./lib/deposits";
import { consumeEvidenceLimit } from "./lib/evidenceLimits";
import { finishTaskReserve, reserveTaskReward, tryReserveTaskReward } from "./lib/ledger";
import {
  checkTaskPolicy, findWalletPolicy, fitsWeeklyCap, getTaskPayout, requireWalletPolicy, taskPolicyViolation,
} from "./lib/policy";
import { scheduleTelegram, telegramReason, telegramText } from "./lib/telegram";
import { canBeReviewed, changeTesterStats } from "./lib/testerStats";
import { countryCodeValidator, recordingFactsValidator, stepResultValidator } from "./lib/validators";
import { scheduleSettlement } from "./payouts";

async function hasAcceptedEvidence(ctx: QueryCtx | MutationCtx, hash: string, except?: Id<"submissions">) {
  const candidates = ctx.db.query("submissions").withIndex("by_videoSha256", (q) => q.eq("videoSha256", hash))
    .filter((q) => q.or(
      q.eq(q.field("reviewDecision"), "approved"),
      q.and(q.eq(q.field("verdictStatus"), "approved"), q.eq(q.field("reviewDecision"), undefined)),
    ));
  for await (const candidate of candidates) {
    if (candidate._id === except) continue;
    if (candidate.reviewDecision === "approved") return true;
    // Older automatic payouts were created without recording an approval on the submission.
    const payout = await ctx.db.query("payouts").withIndex("by_submission", (q) =>
      q.eq("submissionId", candidate._id),
    ).first();
    if (payout) return true;
  }
  return false;
}

function validateRecipient(wallet: string) {
  const recipient = validateEvmAddress(wallet);
  const lower = recipient.toLowerCase();
  if (lower === process.env.ALTANA_WALLET_ADDRESS?.trim().toLowerCase() || lower === treasuryAddress()) {
    throw new ConvexError("Payouts to the treasury wallet are prohibited.");
  }
  if (isReservedSettlementAddress(recipient)) throw new ConvexError("This payout address is unavailable.");
  return recipient;
}

type SubmissionVerdict = Pick<Doc<"submissions">, "verdictStatus" | "verdictChecks" | "stepResults">;

function replayVerdict(verdict: SubmissionVerdict): SubmissionVerdict {
  return {
    verdictStatus: "rejected_fraud",
    verdictChecks: [
      ...verdict.verdictChecks.filter((check) => check.id !== "duplicate_hash"),
      {
        id: "duplicate_hash",
        label: "Unique evidence artifact (SHA-256 replay protection)",
        passed: false,
        severity: "hard",
        detail: "This video was already submitted.",
      },
    ],
    stepResults: verdict.stepResults?.map(({ step }) => ({ step, passed: null })),
  };
}

function sameJson(left: Value | undefined, right: Value | undefined) {
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(convexToJson(left)) === JSON.stringify(convexToJson(right));
}

function sameVerdict(left: SubmissionVerdict, right: SubmissionVerdict) {
  return left.verdictStatus === right.verdictStatus &&
    sameJson(left.verdictChecks, right.verdictChecks) && sameJson(left.stepResults, right.stepResults);
}

/** Replay check for the verify route: one boolean, so a tester learns nothing else about other submissions. */
export const isAcceptedEvidenceHash = query({
  args: {
    claimId: v.id("claims"),
    claimAccessToken: v.optional(v.string()),
    videoSha256: v.string(),
  },
  handler: async (ctx, { claimId, claimAccessToken, videoSha256 }) => {
    if (!/^[a-f0-9]{64}$/.test(videoSha256)) throw new ConvexError("The video SHA-256 is invalid.");
    const [claim, user] = await Promise.all([ctx.db.get("claims", claimId), getCurrentUser(ctx)]);
    if (!claim || !await canAccessClaim(claim, user?._id, claimAccessToken)) {
      throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
    }
    // Only a claim that can still submit gets an answer, so an old guest token cannot probe hashes.
    const task = await ctx.db.get("tasks", claim.taskId);
    if (!task || !isActiveOrSubmissionGraceClaim(task, claim, Date.now())) {
      throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
    }
    return hasAcceptedEvidence(ctx, videoSha256);
  },
});

export const generateUploadUrlForClaim = mutation({
  args: claimAccessArgs,
  handler: async (ctx, args) => {
    const { claim, task, now } = await requireSubmittableClaim(ctx, args);
    const issued = claim.uploadUrlsIssued ?? 0;
    if (issued >= 5) throw new ConvexError("Upload limit reached for this claim.");
    await consumeEvidenceLimit(ctx, `upload:${claim.testerId ?? task._id}`, 15, now);
    await ctx.db.patch("claims", claim._id, { uploadUrlsIssued: issued + 1 });
    return ctx.storage.generateUploadUrl();
  },
});

export const submitForClaim = mutation({
  args: {
    ...claimAccessArgs,
    testerHandle: v.string(),
    testerWallet: v.string(),
    testerNotes: v.string(),
    videoStorageId: v.id("_storage"),
    videoMimeType: v.string(),
    videoSizeBytes: v.number(),
    videoDurationSec: v.optional(v.number()),
    videoSha256: v.string(),
    countryCode: v.optional(countryCodeValidator),
    asnOrg: v.optional(v.string()),
    stepResults: v.optional(v.array(stepResultValidator)),
    recordingFacts: v.optional(recordingFactsValidator),
    verdictStatus: v.union(
      v.literal("approved"), v.literal("needs_review"), v.literal("rejected_fraud"), v.literal("rejected_injection"),
    ),
    verdictChecks: v.array(v.object({
      id: v.string(),
      label: v.string(),
      passed: v.boolean(),
      severity: v.union(v.literal("hard"), v.literal("soft")),
      detail: v.string(),
    })),
    aiSummary: v.optional(v.string()),
    localAmount: v.optional(v.number()),
    fxRate: v.optional(v.number()),
    ripioUrl: v.optional(v.union(v.string(), v.null())),
    verificationToken: v.string(),
  },
  handler: async (ctx, args) => {
    const [claim, user] = await Promise.all([ctx.db.get("claims", args.claimId), getCurrentUser(ctx)]);
    if (!claim || !await canAccessClaim(claim, user?._id, args.claimAccessToken)) {
      throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
    }
    const videoSha256 = args.videoSha256.toLowerCase();
    const testerHandle = args.testerHandle.trim();
    const testerNotes = args.testerNotes.trim();
    const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
    const verify = (secret: string, task: Doc<"tasks">, testerWallet: string) =>
      verifyTesterVerification(secret, {
        ...args,
        missionNonce: claim.nonce,
        missionExpiresAt: claim.expiresAt,
        expectedCountryCode: task.targetCountryCode,
        targetUrl: task.targetUrl,
        checklistPrompt: task.checklistPrompt,
        corridor: task.corridor,
        rewardUsdt: task.rewardUsdt,
        testerWallet,
        testerNotes,
        videoSha256,
      }, args.verificationToken);
    const existing = await ctx.db.query("submissions").withIndex("by_claim", (q) => q.eq("claimId", claim._id)).unique();
    const sameEvidence = (submission: Doc<"submissions">) =>
      submission.testerHandle === testerHandle &&
      submission.testerWallet === args.testerWallet.trim() &&
      submission.testerNotes === testerNotes &&
      submission.videoStorageId === args.videoStorageId &&
      submission.videoMimeType === args.videoMimeType &&
      submission.videoSizeBytes === args.videoSizeBytes &&
      submission.videoDurationSec === args.videoDurationSec &&
      submission.videoSha256 === videoSha256 &&
      submission.countryCode === args.countryCode &&
      submission.asnOrg === args.asnOrg &&
      sameJson(submission.recordingFacts, args.recordingFacts) &&
      submission.aiSummary === args.aiSummary &&
      submission.localAmount === args.localAmount &&
      submission.fxRate === args.fxRate &&
      submission.ripioUrl === (args.ripioUrl ?? undefined);
    const task = await ctx.db.get("tasks", claim.taskId);
    // The replay verdict can replace signed fields at commit, so verify those fields before comparing its canonical form.
    if (task && existing && sameEvidence(existing) && (sameVerdict(existing, args) ||
        (secret && sameVerdict(existing, replayVerdict(args)) && await verify(secret, task, existing.testerWallet)))) {
      const payout = await ctx.db.query("payouts").withIndex("by_submission", (q) => q.eq("submissionId", existing._id)).unique();
      return { submissionId: existing._id, payoutId: payout?._id ?? null, taskStatus: task.status, verdictStatus: existing.verdictStatus };
    }

    const now = Date.now();
    if (!task || !isActiveOrSubmissionGraceClaim(task, claim, now)) {
      throw new ConvexError({ code: "claim_unavailable", message: "This claim is no longer active." });
    }
    const testerWallet = validateRecipient(args.testerWallet);
    if (testerHandle.length < 2) throw new ConvexError("Enter a tester handle of at least two characters.");
    if (testerNotes.length < 5) throw new ConvexError("Enter at least five characters of tester notes.");
    if (!VIDEO_MIME_TYPES.has(args.videoMimeType)) throw new ConvexError("Use an MP4, WebM, or QuickTime video.");
    if (!Number.isSafeInteger(args.videoSizeBytes) || args.videoSizeBytes <= 0 || args.videoSizeBytes > MAX_VIDEO_BYTES) {
      throw new ConvexError("Video size must be between 1 byte and 25 MB.");
    }
    const duration = args.videoDurationSec;
    if (duration !== undefined &&
      (!Number.isFinite(duration) || duration < MIN_VIDEO_DURATION_SEC || duration > MAX_VIDEO_DURATION_SEC)) {
      throw new ConvexError("Video duration must be between 3 and 60 seconds.");
    }
    if ([args.localAmount, args.fxRate].some((value) => value !== undefined && (!Number.isFinite(value) || value <= 0))) {
      throw new ConvexError("The payout quote is invalid.");
    }
    if (!/^[a-f0-9]{64}$/.test(videoSha256)) throw new ConvexError("The video SHA-256 is invalid.");
    const file = await ctx.db.system.get("_storage", args.videoStorageId);
    const base64Hash = Base64.fromByteArray(Uint8Array.from(videoSha256.match(/../g) ?? [], (byte) => parseInt(byte, 16)));
    if (!file || file._creationTime < claim.createdAt || file.size !== args.videoSizeBytes || file.contentType !== args.videoMimeType ||
      (file.sha256 !== videoSha256 && file.sha256 !== base64Hash)) {
      throw new ConvexError("The uploaded file does not match the verified video.");
    }

    if (!secret) throw new ConvexError("Server video verification is not configured.");
    if (!await verify(secret, task, testerWallet)) throw new ConvexError("Verify this video for the active claim before submitting.");

    const prior = await hasAcceptedEvidence(ctx, videoSha256);
    const { verdictStatus, verdictChecks, stepResults } = prior ? replayVerdict(args) : args;

    await changeTesterStats(ctx, claim.testerId, {
      videosSent: 1,
      pendingUnits: canBeReviewed(verdictStatus) ? rewardToUnits(task.rewardUsdt) : 0,
    });
    await ctx.db.patch("claims", claim._id, { status: "submitted" });
    const submissionId = await ctx.db.insert("submissions", {
      taskId: task._id,
      claimId: claim._id,
      testerId: claim.testerId,
      testerHandle,
      testerWallet,
      testerNotes,
      videoStorageId: args.videoStorageId,
      videoMimeType: args.videoMimeType,
      videoSizeBytes: args.videoSizeBytes,
      videoDurationSec: duration,
      videoSha256,
      countryCode: args.countryCode,
      asnOrg: args.asnOrg,
      stepResults,
      recordingFacts: args.recordingFacts,
      verdictStatus,
      verdictChecks,
      aiSummary: args.aiSummary,
      localAmount: args.localAmount,
      fxRate: args.fxRate,
      ripioUrl: args.ripioUrl ?? undefined,
      createdAt: now,
    });

    const rejected = verdictStatus === "rejected_fraud" || verdictStatus === "rejected_injection";
    const taskStatus: Doc<"tasks">["status"] = rejected ? (task.expiresAt > now ? "open" : "expired") : "in_review";
    if (taskStatus === "expired") await finishTaskReserve(ctx, task, "release");
    await ctx.db.patch("tasks", task._id, {
      status: taskStatus,
      activeClaimId: rejected ? undefined : claim._id,
      updatedAt: now,
    });

    let payoutId: Id<"payouts"> | null = null;
    if (verdictStatus === "approved" && task.payoutMode === "auto") {
      const [policy, payout] = await Promise.all([
        findWalletPolicy(ctx, task.ownerId),
        getTaskPayout(ctx, task._id),
      ]);
      if (policy && !payout && !taskPolicyViolation(policy, task) &&
        await fitsWeeklyCap(ctx, policy, task.rewardUsdt, now)) {
        // Keep the submitted video reviewable if a legacy task has no funds.
        if (!await tryReserveTaskReward(ctx, task)) {
          await ctx.db.patch("submissions", submissionId, { automaticPayoutBlockedReason: INSUFFICIENT_BALANCE });
        } else {
          payoutId = await ctx.db.insert("payouts", {
            taskId: task._id,
            submissionId,
            testerId: claim.testerId,
            ownerId: task.ownerId,
            recipientWallet: testerWallet,
            corridor: task.corridor,
            rewardUsdt: task.rewardUsdt,
            localAmount: args.localAmount,
            fxRate: args.fxRate,
            ripioUrl: args.ripioUrl ?? undefined,
            status: "settling",
            attempt: 1,
            createdAt: now,
            updatedAt: now,
          });
          await scheduleSettlement(ctx, payoutId, 1);
          await changeTesterStats(ctx, claim.testerId, { videosApproved: 1 });
          await ctx.db.patch("submissions", submissionId, { reviewDecision: "approved" });
        }
      }
    }
    if (rejected) {
      if (claim.testerId) {
        const failedCheck = verdictChecks.find((check) => !check.passed && check.severity === "hard");
        const reason = telegramReason(failedCheck?.detail, "The video did not pass verification.");
        await notifyVideoRejected(ctx, claim.testerId, task, reason, now);
      }
    } else if (!payoutId) {
      await scheduleTelegram(ctx, {
        userId: task.ownerId,
        role: "client",
        text: `A video is ready for your review: ${telegramText(task.title)}`,
        path: `/app/tasks/${task._id}`,
      });
    }
    return { submissionId, payoutId, taskStatus, verdictStatus };
  },
});

async function notifyVideoRejected(
  ctx: MutationCtx, testerId: Id<"users">, task: Doc<"tasks">, reason: string, now: number,
) {
  const retry = task.expiresAt > now ? "You can try again while the check is open." : "The check has expired.";
  await scheduleTelegram(ctx, {
    userId: testerId,
    role: "tester",
    text: `Video rejected. ${/[.!?…]$/.test(reason) ? reason : `${reason}.`} ${retry}`,
    path: task.visibility === "public" ? `/app/tester/tasks/${task._id}` : `/t/${task.linkSecret}`,
  });
}

export const reviewByOwner = mutation({
  args: {
    submissionId: v.id("submissions"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    reviewNote: v.optional(v.string()),
  },
  handler: async (ctx, { submissionId, decision, reviewNote }) => {
    const user = await requireUser(ctx);
    const submission = await ctx.db.get("submissions", submissionId);
    if (!submission) throw new ConvexError("Submission not found.");
    const task = await requireOwnedTask(ctx, submission.taskId, user._id);

    const reviewDecision = decision === "approve" ? "approved" : "rejected";
    const payout = await getTaskPayout(ctx, task._id);
    if (submission.reviewDecision === reviewDecision) {
      if (reviewDecision === "rejected") return null;
      if (payout?.submissionId === submissionId) return payout._id;
    }
    if (decision === "approve" && payout?.submissionId === submissionId && !submission.reviewDecision) {
      return payout._id;
    }
    // The note is the only place the tester learns why, so a rejection must carry one.
    if (decision === "reject" && !reviewNote?.trim()) throw new ConvexError("Tell the tester why you’re rejecting the video.");
    if (payout) throw new ConvexError("This task already has a payout.");
    if (
      task.status !== "in_review" ||
      submission.claimId !== task.activeClaimId ||
      submission.reviewDecision
    ) {
      throw new ConvexError("This submission is unavailable for review.");
    }
    if (submission.verdictStatus !== "needs_review" && submission.verdictStatus !== "approved") {
      throw new ConvexError("This submission has no reviewable verdict.");
    }

    const now = Date.now();
    await changeTesterStats(ctx, submission.testerId, decision === "approve"
      ? { videosApproved: 1 }
      : { pendingUnits: -rewardToUnits(task.rewardUsdt) });
    await ctx.db.patch("submissions", submissionId, {
      reviewDecision,
      reviewNote: reviewNote?.trim() || undefined,
      automaticPayoutBlockedReason: undefined,
    });
    if (decision === "reject") {
      if (task.expiresAt <= now) await finishTaskReserve(ctx, task, "release");
      await ctx.db.patch("tasks", task._id, {
        status: task.expiresAt > now ? "open" : "expired",
        activeClaimId: undefined,
        updatedAt: now,
      });
      if (submission.testerId) {
        const reason = telegramReason(reviewNote, "The client declined the video.");
        await notifyVideoRejected(ctx, submission.testerId, task, reason, now);
      }
      return null;
    }
    await ctx.db.patch("tasks", task._id, { status: "in_review", updatedAt: now });

    const policy = await requireWalletPolicy(ctx, user._id);
    checkTaskPolicy(policy, task);
    const recipientWallet = validateRecipient(submission.testerWallet);
    if (await hasAcceptedEvidence(ctx, submission.videoSha256, submissionId)) {
      throw new ConvexError("This video was already accepted for another submission.");
    }
    if (!await fitsWeeklyCap(ctx, policy, task.rewardUsdt, now)) {
      throw new ConvexError("This payout would exceed the weekly cap.");
    }

    await reserveTaskReward(ctx, task);
    const payoutId = await ctx.db.insert("payouts", {
      taskId: task._id,
      submissionId,
      testerId: submission.testerId,
      ownerId: task.ownerId,
      recipientWallet,
      corridor: task.corridor,
      rewardUsdt: task.rewardUsdt,
      localAmount: submission.localAmount,
      fxRate: submission.fxRate,
      ripioUrl: submission.ripioUrl,
      status: "settling",
      attempt: 1,
      createdAt: now,
      updatedAt: now,
    });
    await scheduleSettlement(ctx, payoutId, 1);
    return payoutId;
  },
});
