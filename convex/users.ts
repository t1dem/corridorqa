import { ConvexError, v } from "convex/values";
import type { UserIdentity } from "convex/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { LAST_SEEN_INTERVAL_MS, supportsPaymentMethods } from "../src/lib/tester-product";
import { EMPTY_TESTER_STATS, recomputeStats } from "./lib/testerStats";
import type { Doc } from "./_generated/dataModel";
import {
  findUser, getCurrentIdentity, getCurrentUser, getFirebaseProvider, requireUser,
  validateEvmAddress, validateHttpsUrl,
} from "./lib/auth";
import { defaultWalletPolicy, findWalletPolicy } from "./lib/policy";
import { countryCodeValidator, roleValidator } from "./lib/validators";

export const me = query({
  args: {},
  handler: getCurrentUser,
});

// Firebase tokens come in as a customJwt, so Convex keeps the photo under its claim name, `picture`, not `pictureUrl`.
function pictureFrom(identity: UserIdentity) {
  const url = identity.pictureUrl ?? identity.picture;
  return typeof url === "string" && url.startsWith("https://") ? url : undefined;
}

export const ensureCurrentUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await getCurrentIdentity(ctx);
    if (!identity) throw new ConvexError("Sign in to initialize your profile.");

    const authProvider = getFirebaseProvider(identity);
    const now = Date.now();
    const user = await findUser(ctx, identity.tokenIdentifier);
    if (user) {
      // Keep user-edited fields intact when Firebase refreshes its identity.
      const email = identity.email ?? user.email;
      const avatarUrl = pictureFrom(identity) ?? user.avatarUrl;
      if (user.email !== email || user.authProvider !== authProvider || user.avatarUrl !== avatarUrl) {
        await ctx.db.patch("users", user._id, { email, avatarUrl, authProvider, updatedAt: now });
      }
      if (!await findWalletPolicy(ctx, user._id)) {
        await ctx.db.insert("walletPolicies", defaultWalletPolicy(user._id, now));
      }
      if (!user.testerStats) await recomputeStats(ctx, user);
      return user._id;
    }

    const email = identity.email ?? "";
    const name = identity.name?.trim() || email.split("@")[0] || "CorridorQA user";
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      email,
      name,
      avatarUrl: pictureFrom(identity),
      authProvider,
      activeRole: "client",
      testerStats: EMPTY_TESTER_STATS,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("walletPolicies", defaultWalletPolicy(userId, now));
    return userId;
  },
});

export const updateProfile = mutation({
  args: {
    name: v.optional(v.string()),
    projectName: v.optional(v.union(v.string(), v.null())),
    projectUrl: v.optional(v.union(v.string(), v.null())),
    contactHandle: v.optional(v.union(v.string(), v.null())),
    countryCode: v.optional(v.union(countryCodeValidator, v.null())),
    connectedWallet: v.optional(v.union(v.string(), v.null())),
    payoutAddress: v.optional(v.union(v.string(), v.null())),
    activeRole: v.optional(roleValidator),
  },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const patch: Partial<Doc<"users">> = { updatedAt: Date.now() };
    if (args.name !== undefined) {
      const name = args.name.trim();
      if (!name) throw new ConvexError("Enter a name.");
      patch.name = name;
    }
    if (args.projectName !== undefined) patch.projectName = args.projectName?.trim() || undefined;
    if (args.projectUrl !== undefined) patch.projectUrl = args.projectUrl ? validateHttpsUrl(args.projectUrl) : undefined;
    if (args.contactHandle !== undefined) patch.contactHandle = args.contactHandle?.trim() || undefined;
    if (args.countryCode !== undefined) {
      patch.countryCode = args.countryCode ?? undefined;
      if (user.testerProfile) {
        const paymentMethods = user.testerProfile.paymentMethods.filter((method) =>
          supportsPaymentMethods(patch.countryCode, [method]),
        );
        patch.testerProfile = { ...user.testerProfile, paymentMethods };
      }
    }
    if (args.connectedWallet !== undefined) {
      patch.connectedWallet = args.connectedWallet ? validateEvmAddress(args.connectedWallet) : undefined;
    }
    if (args.payoutAddress !== undefined) {
      patch.payoutAddress = args.payoutAddress ? validateEvmAddress(args.payoutAddress) : undefined;
    }
    if (args.activeRole !== undefined) patch.activeRole = args.activeRole;
    await ctx.db.patch("users", user._id, patch);
  },
});

export const touchTester = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user?.testerProfile) return;
    const now = Date.now();
    if (now - (user.lastSeenAt ?? 0) >= LAST_SEEN_INTERVAL_MS) {
      await ctx.db.patch("users", user._id, { lastSeenAt: now });
    }
  },
});

export const recomputeTesterStats = internalMutation({
  args: { testerId: v.id("users") },
  handler: async (ctx, { testerId }) => {
    const user = await ctx.db.get("users", testerId);
    return user ? recomputeStats(ctx, user) : null;
  },
});
