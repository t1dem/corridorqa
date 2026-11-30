import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { getCurrentUser, hashAccessToken } from "./auth";

export { hashAccessToken as hashClaimAccessToken };

export const claimAccessArgs = {
  claimId: v.id("claims"),
  linkSecret: v.optional(v.string()),
  claimAccessToken: v.optional(v.string()),
};

export const SUBMISSION_GRACE_MS = 5 * 60 * 1000;

export async function canAccessClaim(
  claim: Doc<"claims">,
  testerId?: Id<"users">,
  claimAccessToken?: string,
) {
  if (claim.testerId) return claim.testerId === testerId;
  if (!claim.guestAccessHash || !claimAccessToken || !/^[a-f0-9]{64}$/.test(claimAccessToken)) return false;
  return claim.guestAccessHash === await hashAccessToken(claimAccessToken);
}

function isHeldTaskClaim(task: Doc<"tasks">, claim: Doc<"claims">) {
  return task.status === "claimed" && task.activeClaimId === claim._id &&
    claim.taskId === task._id && claim.status === "held";
}

export function isActiveClaim(task: Doc<"tasks">, claim: Doc<"claims">, now: number) {
  return isHeldTaskClaim(task, claim) && claim.expiresAt > now && task.expiresAt > now;
}

export function isActiveOrSubmissionGraceClaim(task: Doc<"tasks">, claim: Doc<"claims">, now: number) {
  return isHeldTaskClaim(task, claim) && (
    (claim.expiresAt > now && task.expiresAt > now) || (claim.submissionGraceExpiresAt ?? 0) > now
  );
}

async function requireAccessibleClaim(
  ctx: MutationCtx,
  { claimId, claimAccessToken }: { claimId: Id<"claims">; claimAccessToken?: string },
) {
  const [claim, user] = await Promise.all([ctx.db.get("claims", claimId), getCurrentUser(ctx)]);
  if (!claim || !await canAccessClaim(claim, user?._id, claimAccessToken)) {
    throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
  }
  const task = await ctx.db.get("tasks", claim.taskId);
  return { claim, task, now: Date.now() };
}

function throwInactiveClaim(): never {
  throw new ConvexError({ code: "claim_unavailable", message: "This claim is no longer active." });
}

export async function requireActiveClaim(
  ctx: MutationCtx,
  args: { claimId: Id<"claims">; claimAccessToken?: string },
) {
  const result = await requireAccessibleClaim(ctx, args);
  if (!result.task || !isActiveClaim(result.task, result.claim, result.now)) throwInactiveClaim();
  return { ...result, task: result.task };
}

export async function requireSubmittableClaim(
  ctx: MutationCtx,
  args: { claimId: Id<"claims">; claimAccessToken?: string },
) {
  const result = await requireAccessibleClaim(ctx, args);
  if (!result.task || !isActiveOrSubmissionGraceClaim(result.task, result.claim, result.now)) throwInactiveClaim();
  return { ...result, task: result.task };
}
