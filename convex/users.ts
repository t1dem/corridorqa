import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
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
      const avatarUrl = identity.pictureUrl ?? user.avatarUrl;
      if (user.email !== email || user.authProvider !== authProvider || user.avatarUrl !== avatarUrl) {
        await ctx.db.patch("users", user._id, { email, avatarUrl, authProvider, updatedAt: now });
      }
      if (!await findWalletPolicy(ctx, user._id)) {
        await ctx.db.insert("walletPolicies", defaultWalletPolicy(user._id, now));
      }
      return user._id;
    }

    const email = identity.email ?? "";
    const name = identity.name?.trim() || email.split("@")[0] || "CorridorQA user";
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      email,
      name,
      avatarUrl: identity.pictureUrl,
      authProvider,
      activeRole: "client",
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
    if (args.countryCode !== undefined) patch.countryCode = args.countryCode ?? undefined;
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
