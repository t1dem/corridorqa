import { ConvexError } from "convex/values";
import type { MutationCtx } from "../_generated/server";

const HOUR_MS = 60 * 60 * 1000;

export async function consumeEvidenceLimit(ctx: MutationCtx, scope: string, limit: number, now: number) {
  const current = await ctx.db.query("evidenceLimits").withIndex("by_scope", (q) => q.eq("scope", scope)).unique();
  if (!current) {
    await ctx.db.insert("evidenceLimits", { scope, count: 1, resetsAt: now + HOUR_MS });
    return;
  }
  if (current.resetsAt <= now) {
    await ctx.db.patch("evidenceLimits", current._id, { count: 1, resetsAt: now + HOUR_MS });
    return;
  }
  if (current.count >= limit) {
    throw new ConvexError({ code: "evidence_limit", message: "Evidence request limit reached. Try again later." });
  }
  await ctx.db.patch("evidenceLimits", current._id, { count: current.count + 1 });
}
