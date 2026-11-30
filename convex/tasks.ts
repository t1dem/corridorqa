import { ConvexError, v } from "convex/values";
import { CORRIDOR_TOKENS } from "../src/lib/celo-config";
import { checklistSteps } from "../src/lib/recording-evidence";
import { ACTIVE_TESTER_MS, requirementMismatch, supportsPaymentMethods, taskFields } from "../src/lib/tester-product";
import { readTesterStats, reputationFromStats } from "./lib/testerStats";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import {
  generateLinkSecret, requireOwnedTask, requireUser, validateHttpsUrl,
} from "./lib/auth";
import { finishTaskReserve, reserveTaskReward } from "./lib/ledger";
import { checkTaskPolicy, fitsWeeklyCap, getTaskPayout, requireWalletPolicy } from "./lib/policy";
import { scheduleTaskOpened, scheduleTelegram, telegramText } from "./lib/telegram";
import {
  corridorValidator, countryCodeValidator, payoutModeValidator, proofRequirementValidator,
  estMinutesValidator, taskKindValidator, taskRequirementsValidator, taskStatusValidator, visibilityValidator,
} from "./lib/validators";

const DEFAULT_TASK_LIFETIME_MS = 48 * 60 * 60 * 1000;
const MAX_CHECKLIST_STEPS = 10;
const MAX_CHECKLIST_STEP_LENGTH = 240;

function taskExpiry(now: number, requested?: number) {
  const expiresAt = requested ?? now + DEFAULT_TASK_LIFETIME_MS;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
    throw new ConvexError("Task expiry must be in the future.");
  }
  return expiresAt;
}

async function getActiveClaim(ctx: QueryCtx, task: Doc<"tasks">) {
  const claim = task.activeClaimId ? await ctx.db.get("claims", task.activeClaimId) : null;
  if (!claim) return null;
  const { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt, submissionGraceExpiresAt } = claim;
  return { _id, _creationTime, taskId, testerId, nonce, status, expiresAt, createdAt, submissionGraceExpiresAt };
}

function getTaskSubmissions(ctx: QueryCtx, taskId: Id<"tasks">) {
  return ctx.db.query("submissions").withIndex("by_task", (q) => q.eq("taskId", taskId)).order("desc").collect();
}

export const listMine = query({
  args: { status: v.optional(taskStatusValidator) },
  handler: async (ctx, { status }) => {
    const user = await requireUser(ctx);
    const tasks = await (status
      ? ctx.db.query("tasks").withIndex("by_owner_status", (q) => q.eq("ownerId", user._id).eq("status", status))
      : ctx.db.query("tasks").withIndex("by_owner", (q) => q.eq("ownerId", user._id)))
      .order("desc").collect();

    return Promise.all(tasks.map(async (task) => {
      const [activeClaim, submissions, latestPayout] = await Promise.all([
        getActiveClaim(ctx, task),
        getTaskSubmissions(ctx, task._id),
        getTaskPayout(ctx, task._id),
      ]);
      const latest = submissions[0];
      return {
        ...task,
        ...taskFields(task),
        activeClaim,
        submissionCount: submissions.length,
        latestVerdict: latest ? {
          submissionId: latest._id,
          status: latest.verdictStatus,
          reviewDecision: latest.reviewDecision,
          createdAt: latest.createdAt,
        } : null,
        latestPayout,
      };
    }));
  },
});

export const getMineById = query({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const user = await requireUser(ctx);
    const task = await requireOwnedTask(ctx, taskId, user._id);
    const [activeClaim, submissions, payout] = await Promise.all([
      getActiveClaim(ctx, task),
      getTaskSubmissions(ctx, taskId),
      getTaskPayout(ctx, taskId),
    ]);
    const submissionsWithUrls = await Promise.all(submissions.map(async (submission) => {
      const [videoUrl, screenshotUrl, claim] = await Promise.all([
        ctx.storage.getUrl(submission.videoStorageId),
        submission.screenshotStorageId ? ctx.storage.getUrl(submission.screenshotStorageId) : null,
        ctx.db.get("claims", submission.claimId),
      ]);
      const { testerWallet, ...ownerSubmission } = submission;
      return {
        ...ownerSubmission,
        ...(payout?.submissionId === submission._id ? { testerWallet } : {}),
        ...(claim ? { claimNonce: claim.nonce } : {}),
        videoUrl,
        screenshotUrl,
      };
    }));
    return { ...task, ...taskFields(task), activeClaim, submissions: submissionsWithUrls, payout };
  },
});

export const create = mutation({
  args: {
    title: v.string(),
    targetUrl: v.string(),
    targetCountryCode: countryCodeValidator,
    corridor: corridorValidator,
    checklistPrompt: v.string(),
    kind: v.optional(taskKindValidator),
    estMinutes: v.optional(estMinutesValidator),
    requirements: v.optional(taskRequirementsValidator),
    rewardUsdt: v.number(),
    visibility: visibilityValidator,
    payoutMode: v.optional(payoutModeValidator),
    proofRequirement: v.optional(proofRequirementValidator),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const policy = await requireWalletPolicy(ctx, user._id);
    checkTaskPolicy(policy, args);
    if (CORRIDOR_TOKENS[args.corridor].countryCode !== args.targetCountryCode) {
      throw new ConvexError("Choose the payout token for the task country.");
    }
    const title = args.title.trim();
    const checklistPrompt = args.checklistPrompt.trim();
    const targetUrl = validateHttpsUrl(args.targetUrl);
    if (!title || !checklistPrompt) throw new ConvexError("Enter a title and checklist.");
    if (checklistPrompt.length > 4_096 || targetUrl.length > 2_048) {
      throw new ConvexError("Use at most 4,096 characters for the checklist and 2,048 for the target URL.");
    }
    const steps = checklistSteps(checklistPrompt);
    if (steps.length > MAX_CHECKLIST_STEPS || steps.some((step) => step.length > MAX_CHECKLIST_STEP_LENGTH)) {
      throw new ConvexError("Use at most 10 steps of 240 characters each.");
    }

    const paymentMethods = args.requirements?.paymentMethods ?? [];
    if (new Set(paymentMethods).size !== paymentMethods.length ||
      !supportsPaymentMethods(args.targetCountryCode, paymentMethods)) {
      throw new ConvexError("Choose payment methods available in the task country.");
    }

    const now = Date.now();
    if (!await fitsWeeklyCap(ctx, policy, args.rewardUsdt, now)) {
      throw new ConvexError("The task reward would exceed the remaining weekly cap.");
    }
    const expiresAt = taskExpiry(now, args.expiresAt);
    const task = {
      ownerId: user._id,
      title,
      targetUrl,
      targetCountryCode: args.targetCountryCode,
      corridor: args.corridor,
      checklistPrompt,
      ...taskFields(args),
      rewardUsdt: args.rewardUsdt,
      visibility: args.visibility,
      linkSecret: generateLinkSecret(),
      payoutMode: args.payoutMode ?? policy.defaultPayoutMode,
      proofRequirement: "video_required",
      status: "open",
      expiresAt,
      createdAt: now,
      updatedAt: now,
    } as const;
    const taskId = await ctx.db.insert("tasks", task);
    await reserveTaskReward(ctx, { ...task, _id: taskId });
    await ctx.scheduler.runAt(expiresAt, internal.tasks.expireTask, { taskId, expiresAt });
    if (task.visibility === "public") await scheduleTaskOpened(ctx, taskId, now);
    return taskId;
  },
});

export const cancel = mutation({
  args: { taskId: v.id("tasks") },
  handler: async (ctx, { taskId }) => {
    const user = await requireUser(ctx);
    const task = await requireOwnedTask(ctx, taskId, user._id);
    if (task.status === "cancelled") return;
    const now = Date.now();
    const claim = await getActiveClaim(ctx, task);
    if (claim?.status === "held" && (claim.expiresAt > now || (claim.submissionGraceExpiresAt ?? 0) > now)) {
      throw new ConvexError("A tester is working on this check. You can cancel after the hold ends.");
    }
    if (task.status === "in_review" && (await getTaskSubmissions(ctx, taskId)).some((submission) => !submission.reviewDecision)) {
      throw new ConvexError("A video is waiting for your review. Review it before cancelling.");
    }
    if (task.status !== "open" && task.status !== "claimed") {
      throw new ConvexError("Only open or claimed tasks can be cancelled.");
    }
    if (await getTaskPayout(ctx, taskId)) throw new ConvexError("This task already has a payout.");
    if (claim?.status === "held") {
      await ctx.db.patch("claims", claim._id, { status: "released" });
    }
    await finishTaskReserve(ctx, task, "release");
    await ctx.db.patch("tasks", taskId, {
      status: "cancelled",
      activeClaimId: undefined,
      updatedAt: Date.now(),
    });
  },
});

export const reopen = mutation({
  args: { taskId: v.id("tasks"), expiresAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const task = await requireOwnedTask(ctx, args.taskId, user._id);
    if (task.status !== "cancelled" && task.status !== "expired") {
      throw new ConvexError("Only cancelled or expired tasks can be reopened.");
    }
    if (await getTaskPayout(ctx, task._id)) throw new ConvexError("This task already has a payout.");
    const policy = await requireWalletPolicy(ctx, user._id);
    checkTaskPolicy(policy, task);
    const now = Date.now();
    if (!await fitsWeeklyCap(ctx, policy, task.rewardUsdt, now)) {
      throw new ConvexError("The task reward would exceed the remaining weekly cap.");
    }
    const expiresAt = taskExpiry(now, args.expiresAt);
    await reserveTaskReward(ctx, task);
    await ctx.db.patch("tasks", task._id, {
      status: "open",
      activeClaimId: undefined,
      expiresAt,
      reopenedAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAt(expiresAt, internal.tasks.expireTask, { taskId: task._id, expiresAt });
    if (task.visibility === "public") await scheduleTaskOpened(ctx, task._id, now);
  },
});

export const expireTask = internalMutation({
  args: { taskId: v.id("tasks"), expiresAt: v.number() },
  handler: async (ctx, { taskId, expiresAt }) => {
    const task = await ctx.db.get("tasks", taskId);
    const now = Date.now();
    if (!task || task.expiresAt !== expiresAt || expiresAt > now ||
      (task.status !== "open" && task.status !== "claimed")) return;
    const claim = task.activeClaimId ? await ctx.db.get("claims", task.activeClaimId) : null;
    const graceExpiresAt = claim?.status === "held" ? claim.submissionGraceExpiresAt : undefined;
    if (graceExpiresAt && graceExpiresAt > now) {
      await ctx.scheduler.runAt(graceExpiresAt, internal.tasks.expireTask, { taskId, expiresAt });
      return;
    }
    if (claim?.status === "held") await ctx.db.patch("claims", claim._id, { status: "expired" });
    await finishTaskReserve(ctx, task, "release");
    await ctx.db.patch("tasks", taskId, { status: "expired", activeClaimId: undefined, updatedAt: now });
    if (task.status === "open") {
      const latestClaim = await ctx.db.query("claims").withIndex("by_task", (q) => q.eq("taskId", taskId))
        .order("desc").first();
      if (!latestClaim || latestClaim.createdAt < (task.reopenedAt ?? task.createdAt)) {
        await scheduleTelegram(ctx, {
          userId: task.ownerId,
          role: "client",
          text: `Your check expired without a tester: ${telegramText(task.title)}`,
          path: `/app/tasks/${taskId}`,
        });
      }
    }
  },
});

export const countMatchingTesters = query({
  args: { countryCode: countryCodeValidator, requirements: taskRequirementsValidator },
  handler: async (ctx, { countryCode, requirements }) => {
    await requireUser(ctx);
    if (!supportsPaymentMethods(countryCode, requirements.paymentMethods ?? [])) {
      throw new ConvexError("Choose payment methods available in the task country.");
    }
    let count = 0;
    const testers = ctx.db.query("users").withIndex("by_country_lastSeenAt", (q) =>
      q.eq("countryCode", countryCode).gte("lastSeenAt", Date.now() - ACTIVE_TESTER_MS),
    );
    for await (const tester of testers) {
      if (tester.testerProfile && !requirementMismatch(requirements, tester.testerProfile)) count++;
    }
    return count;
  },
});

export const listCheckReports = query({
  args: {},
  handler: async (ctx) => {
    const owner = await requireUser(ctx);
    const tasks = await ctx.db.query("tasks").withIndex("by_owner", (q) => q.eq("ownerId", owner._id)).collect();
    const submissions = (await Promise.all(tasks.map((task) => getTaskSubmissions(ctx, task._id)))).flat();
    const testerIds = [...new Set(submissions.flatMap(({ testerId }) => testerId ? [testerId] : []))];
    const reputations = new Map(await Promise.all(testerIds.map(async (testerId) => {
      const tester = await ctx.db.get("users", testerId);
      return [testerId, tester ? reputationFromStats(await readTesterStats(ctx, tester)) : null] as const;
    })));
    return submissions.map((submission) => {
      const reputation = submission.testerId ? reputations.get(submission.testerId) : null;
      return {
        submissionId: submission._id,
        steps: submission.stepResults ?? [],
        recording: submission.recordingFacts ?? {},
        tester: {
          handle: submission.testerHandle,
          level: reputation?.level ?? "new",
          approvalRate: reputation?.approvalRate ?? 0,
          videosApproved: reputation?.videosApproved ?? 0,
        },
      };
    });
  },
});
