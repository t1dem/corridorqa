import { ConvexError, v } from "convex/values";
import { walletLinkMessage } from "../src/lib/ledger-money";
import { internalMutation, internalQuery, mutation, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { generateLinkSecret, requireUser, validateEvmAddress } from "./lib/auth";
import {
  ensureDepositCursor, findVerifiedWallet, findWalletByAddress, payoutWalletAddress, requireTreasury,
} from "./lib/deposits";
import { findWalletPolicy } from "./lib/policy";

const CHALLENGE_MS = 5 * 60_000;

function rejectPlatformWallet(address: string) {
  if (address === requireTreasury() || address === payoutWalletAddress()) {
    throw new ConvexError("A CorridorQA wallet cannot be linked.");
  }
}

function findChallenge(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("walletLinkChallenges").withIndex("by_owner", (q) => q.eq("ownerId", ownerId)).unique();
}

async function requireChallenge(ctx: QueryCtx, ownerId: Id<"users">, nonce: string) {
  const challenge = await findChallenge(ctx, ownerId);
  if (!challenge || challenge.nonce !== nonce || challenge.expiresAt <= Date.now()) {
    throw new ConvexError("The wallet link request expired. Request a new message.");
  }
  return challenge;
}

async function checkLink(ctx: QueryCtx, ownerId: Id<"users">, address: string) {
  rejectPlatformWallet(address);
  const [linked, owner] = await Promise.all([
    findVerifiedWallet(ctx, ownerId), findWalletByAddress(ctx, address),
  ]);
  if (owner && owner.ownerId !== ownerId) throw new ConvexError("This wallet is already linked to another account.");
  if (linked && linked.address !== address) throw new ConvexError("Your account already has a linked wallet.");
  return linked;
}

export const requestChallenge = mutation({
  args: { address: v.string() },
  handler: async (ctx, { address: input }) => {
    const user = await requireUser(ctx);
    const address = validateEvmAddress(input).toLowerCase();
    rejectPlatformWallet(address);
    const linked = await findVerifiedWallet(ctx, user._id);
    if (linked && linked.address !== address) throw new ConvexError("Your account already has a linked wallet.");
    const previous = await findChallenge(ctx, user._id);
    const nonce = generateLinkSecret();
    const expiresAt = Date.now() + CHALLENGE_MS;
    if (previous) await ctx.db.patch("walletLinkChallenges", previous._id, { address, nonce, expiresAt });
    else await ctx.db.insert("walletLinkChallenges", { ownerId: user._id, address, nonce, expiresAt });
    return { nonce, expiresAt, message: walletLinkMessage(user._id, address, nonce, expiresAt) };
  },
});

export const getChallenge = internalQuery({
  args: { nonce: v.string() },
  handler: async (ctx, { nonce }) => {
    const user = await requireUser(ctx);
    const { address, expiresAt } = await requireChallenge(ctx, user._id, nonce);
    return { address, message: walletLinkMessage(user._id, address, nonce, expiresAt) };
  },
});

export const finishLink = internalMutation({
  args: { nonce: v.string(), linkedAfterBlock: v.int64() },
  handler: async (ctx, { nonce, linkedAfterBlock }) => {
    const user = await requireUser(ctx);
    const { _id, address } = await requireChallenge(ctx, user._id, nonce);
    const linked = await checkLink(ctx, user._id, address);
    if (!linked) {
      // Start scanning even when the first link happens before the cron has run.
      await ensureDepositCursor(ctx, requireTreasury(), linkedAfterBlock);
      await ctx.db.insert("verifiedWallets", { ownerId: user._id, address, linkedAfterBlock });
    }
    await ctx.db.delete("walletLinkChallenges", _id);
    const policy = await findWalletPolicy(ctx, user._id);
    if (policy) {
      await ctx.db.patch("walletPolicies", policy._id, { linkedWalletAddress: address, updatedAt: Date.now() });
    }
    return { address };
  },
});
