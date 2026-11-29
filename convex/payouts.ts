import { query } from "./_generated/server";
import { requireUser } from "./lib/auth";

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    return ctx.db.query("payouts")
      .withIndex("by_owner_createdAt", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .collect();
  },
});
