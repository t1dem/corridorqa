import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { getCurrentUser } from "./auth";

export const claimAccessArgs = {
  claimId: v.id("claims"),
  linkSecret: v.optional(v.string()),
  claimAccessToken: v.optional(v.string()),
};

export async function hashClaimAccessToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function canAccessClaim(
  claim: Doc<"claims">,
  testerId?: Id<"users">,
  claimAccessToken?: string,
) {
  if (claim.testerId) return claim.testerId === testerId;
  if (!claim.guestAccessHash || !claimAccessToken || !/^[a-f0-9]{64}$/.test(claimAccessToken)) return false;
  return claim.guestAccessHash === await hashClaimAccessToken(claimAccessToken);
}

export function isActiveClaim(task: Doc<"tasks">, claim: Doc<"claims">, now: number) {
  return task.status === "claimed" && task.activeClaimId === claim._id &&
    claim.taskId === task._id && claim.status === "held" && claim.expiresAt > now && task.expiresAt > now;
}

export async function requireActiveClaim(
  ctx: MutationCtx,
  { claimId, claimAccessToken }: { claimId: Id<"claims">; claimAccessToken?: string },
) {
  const [claim, user] = await Promise.all([ctx.db.get("claims", claimId), getCurrentUser(ctx)]);
  if (!claim || !await canAccessClaim(claim, user?._id, claimAccessToken)) {
    throw new ConvexError({ code: "claim_unavailable", message: "Claim not found." });
  }
  const task = await ctx.db.get("tasks", claim.taskId);
  const now = Date.now();
  if (!task || !isActiveClaim(task, claim, now)) {
    throw new ConvexError({ code: "claim_unavailable", message: "This claim is no longer active." });
  }
  return { claim, task, now };
}
