import { ConvexError, v } from "convex/values";
import { verifyClaimNetwork } from "../src/lib/claim-network";
import { GUEST_REQUIREMENTS, hasRequirements, HOLD_LIMIT, LEVELS, NETWORK_MISMATCH, taskMismatch } from "../src/lib/tester-product";
import { readTesterStats, reputationFromStats } from "./lib/testerStats";
import { internal } from "./_generated/api";
import { internalMutation, mutation } from "./_generated/server";
import { findUser, generateClaimNonce, generateLinkSecret, getCurrentIdentity } from "./lib/auth";
import { claimAccessArgs, hashClaimAccessToken, requireActiveClaim } from "./lib/claims";
import { finishTaskReserve } from "./lib/ledger";
import { findWalletPolicy, getTaskPayout } from "./lib/policy";

const CLAIM_DURATION_MS = 20 * 60 * 1000;

export const claimTask = mutation({
  args: { taskId: v.optional(v.id("tasks")), linkSecret: v.optional(v.string()), networkToken: v.optional(v.string()) },
  handler: async (ctx, { taskId, linkSecret, networkToken }) => {
    const identity = await getCurrentIdentity(ctx);
    const tester = identity ? await findUser(ctx, identity.tokenIdentifier) : null;
    if (identity && !tester) throw new ConvexError("Initialize your profile before claiming a task.");
    const task = taskId
      ? await ctx.db.get("tasks", taskId)
      : linkSecret
        ? await ctx.db.query("tasks").withIndex("by_linkSecret", (q) => q.eq("linkSecret", linkSecret)).unique()
        : null;

    if (!task || (task.visibility === "link_only" && task.linkSecret !== linkSecret)) {
      throw new ConvexError("Task not found.");
    }
    if (!tester && task.linkSecret !== linkSecret) {
      throw new ConvexError("Sign in or use a task invitation link.");
    }
    if (tester?._id === task.ownerId) throw new ConvexError("You cannot claim your own task.");
    const ownerPolicy = await findWalletPolicy(ctx, task.ownerId);
    if (ownerPolicy?.paused) throw new ConvexError("Spending is paused for this task.");

    const now = Date.now();
    if (task.expiresAt <= now) throw new ConvexError("This task has expired.");
    const previous = task.activeClaimId ? await ctx.db.get("claims", task.activeClaimId) : null;
    // A tester who started sending keeps the task through the submission grace, even after the hold ends.
    if (task.status === "claimed" && previous?.status === "held" && previous.expiresAt <= now &&
      (previous.submissionGraceExpiresAt ?? 0) <= now) {
      // A late scheduler invocation must not prevent a new claim after this hold.
      await ctx.db.patch("claims", previous._id, { status: "expired" });
    } else if (task.status !== "open") {
      throw new ConvexError("This task is unavailable.");
    }
    if (await getTaskPayout(ctx, task._id)) throw new ConvexError("This task is unavailable.");

    if (!tester && hasRequirements(task.requirements)) throw new ConvexError(GUEST_REQUIREMENTS);
    if (tester) {
      const secret = process.env.TESTER_VERIFICATION_SECRET?.trim();
      if (!secret) throw new ConvexError("Server network verification is not configured.");
      const network = networkToken ? await verifyClaimNetwork(secret, tester.tokenIdentifier, networkToken, now) : null;
      if (!network) throw new ConvexError("Check your network before claiming this task.");
      if (network.vpn) throw new ConvexError(NETWORK_MISMATCH);
      const level = reputationFromStats(await readTesterStats(ctx, tester)).level;
      const reason = taskMismatch(task, tester.testerProfile, level, network.country);
      if (reason) throw new ConvexError(reason);
      const maxHolds = LEVELS[level].maxHolds;
      const held = await ctx.db.query("claims").withIndex("by_tester_status_expiry", (q) =>
        q.eq("testerId", tester._id).eq("status", "held").gt("expiresAt", now),
      ).take(maxHolds);
      if (held.length >= maxHolds) throw new ConvexError(HOLD_LIMIT);
    }

    const expiresAt = Math.min(now + CLAIM_DURATION_MS, task.expiresAt);
    const claimAccessToken = tester ? undefined : generateLinkSecret();
    let nonce = generateClaimNonce();
    while (await ctx.db.query("claims").withIndex("by_nonce", (q) => q.eq("nonce", nonce)).first()) {
      nonce = generateClaimNonce();
    }
    const claimId = await ctx.db.insert("claims", {
      taskId: task._id,
      testerId: tester?._id,
      nonce,
      guestAccessHash: claimAccessToken ? await hashClaimAccessToken(claimAccessToken) : undefined,
      status: "held",
      expiresAt,
      createdAt: now,
    });
    await ctx.db.patch("tasks", task._id, { status: "claimed", activeClaimId: claimId, updatedAt: now });
    await ctx.scheduler.runAt(expiresAt, internal.claims.expireClaim, { claimId });
    return { claimId, taskId: task._id, nonce, expiresAt, claimAccessToken };
  },
});

export const releaseClaim = mutation({
  args: claimAccessArgs,
  handler: async (ctx, args) => {
    const { claim, task, now } = await requireActiveClaim(ctx, args);
    await ctx.db.patch("claims", claim._id, { status: "released" });
    await ctx.db.patch("tasks", task._id, {
      status: "open",
      activeClaimId: undefined,
      updatedAt: now,
    });
  },
});

export const expireClaim = internalMutation({
  args: { claimId: v.id("claims") },
  handler: async (ctx, { claimId }) => {
    const claim = await ctx.db.get("claims", claimId);
    const now = Date.now();
    if (claim?.status !== "held" || claim.expiresAt > now) return;
    const task = await ctx.db.get("tasks", claim.taskId);
    if (task?.status !== "claimed" || task.activeClaimId !== claimId) return;
    const graceExpiresAt = claim.submissionGraceExpiresAt;
    if (graceExpiresAt && graceExpiresAt > now) {
      await ctx.scheduler.runAt(graceExpiresAt, internal.claims.expireClaim, { claimId });
      return;
    }

    await ctx.db.patch("claims", claimId, { status: "expired" });
    if (task.expiresAt <= now) await finishTaskReserve(ctx, task, "release");
    await ctx.db.patch("tasks", task._id, {
      status: task.expiresAt > now ? "open" : "expired",
      activeClaimId: undefined,
      updatedAt: now,
    });
  },
});
