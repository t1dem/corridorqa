import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUser, validateEvmAddress } from "./lib/auth";
import { committedPayoutUnits, requireWalletPolicy, validateAmount } from "./lib/policy";
import { corridorValidator, payoutModeValidator } from "./lib/validators";

export const getMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const [policy, committedUnits] = await Promise.all([
      requireWalletPolicy(ctx, user._id),
      committedPayoutUnits(ctx, user._id, Date.now()),
    ]);
    return { ...policy, spentThisWeekUsdt: committedUnits / 1e6 };
  },
});

export const updateMine = mutation({
  args: {
    maxPerTaskUsdt: v.optional(v.number()),
    weeklyCapUsdt: v.optional(v.number()),
    allowedCorridors: v.optional(v.array(corridorValidator)),
    defaultPayoutMode: v.optional(payoutModeValidator),
    paused: v.optional(v.boolean()),
    linkedWalletAddress: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const policy = await requireWalletPolicy(ctx, user._id);
    // This legacy preference is separate from the signature-verified deposit wallet.
    const { linkedWalletAddress, ...settings } = args;
    if (settings.maxPerTaskUsdt !== undefined) validateAmount(settings.maxPerTaskUsdt, 1, 2, "Per-task cap");
    if (settings.weeklyCapUsdt !== undefined) validateAmount(settings.weeklyCapUsdt, 1, 10, "Weekly cap");
    if ((settings.maxPerTaskUsdt !== undefined || settings.weeklyCapUsdt !== undefined) &&
      (settings.maxPerTaskUsdt ?? policy.maxPerTaskUsdt) > (settings.weeklyCapUsdt ?? policy.weeklyCapUsdt)) {
      throw new ConvexError("The per-task cap cannot exceed the weekly cap.");
    }
    if (settings.allowedCorridors !== undefined) {
      const allowedCorridors = [...new Set(settings.allowedCorridors)];
      if (!allowedCorridors.length) throw new ConvexError("Allow at least one corridor.");
      settings.allowedCorridors = allowedCorridors;
    }
    await ctx.db.patch("walletPolicies", policy._id, {
      ...settings,
      ...(linkedWalletAddress !== undefined && {
        linkedWalletAddress: linkedWalletAddress ? validateEvmAddress(linkedWalletAddress) : undefined,
      }),
      updatedAt: Date.now(),
    });
  },
});
