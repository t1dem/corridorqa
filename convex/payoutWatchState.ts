import { v } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";

// Low float is re-announced at most this often while it stays low.
const LOW_FLOAT_REPEAT_MS = 6 * 60 * 60_000;

async function findWatch(ctx: MutationCtx, wallet: string) {
  return ctx.db.query("payoutWatch").withIndex("by_wallet", (q) => q.eq("wallet", wallet)).unique();
}

/** Where the approval scan resumes. A new wallet is watched from now on, not from genesis. */
export const nextBlock = internalMutation({
  args: { wallet: v.string(), head: v.int64() },
  handler: async (ctx, { wallet, head }) => {
    const watch = await findWatch(ctx, wallet);
    if (watch) return watch.nextBlock;
    await ctx.db.insert("payoutWatch", { wallet, nextBlock: head });
    return head;
  },
});

export const advance = internalMutation({
  args: { wallet: v.string(), fromBlock: v.int64(), toBlock: v.int64() },
  handler: async (ctx, { wallet, fromBlock, toBlock }) => {
    const watch = await findWatch(ctx, wallet);
    // Another run got here first and reports this range itself.
    if (!watch || watch.nextBlock !== fromBlock) return false;
    await ctx.db.patch("payoutWatch", watch._id, { nextBlock: toBlock + 1n });
    return true;
  },
});

/** True when the operator should hear about a low float now. */
export const lowFloat = internalMutation({
  args: { wallet: v.string(), low: v.boolean() },
  handler: async (ctx, { wallet, low }) => {
    const watch = await findWatch(ctx, wallet);
    if (!watch) return false;
    if (!low) {
      if (watch.lowFloatAlertAt !== undefined) await ctx.db.patch("payoutWatch", watch._id, { lowFloatAlertAt: undefined });
      return false;
    }
    const now = Date.now();
    if (watch.lowFloatAlertAt !== undefined && now - watch.lowFloatAlertAt < LOW_FLOAT_REPEAT_MS) return false;
    await ctx.db.patch("payoutWatch", watch._id, { lowFloatAlertAt: now });
    return true;
  },
});
