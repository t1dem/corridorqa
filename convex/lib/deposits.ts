import { ConvexError } from "convex/values";
import type { Address } from "viem";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export const DEPOSIT_CONFIRMATIONS = 24n;

export function treasuryAddress(): Address | null {
  const address = process.env.ALTANA_WALLET_ADDRESS?.trim().toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address) || /^0x0{40}$/.test(address)) return null;
  return address as Address;
}

export function requireTreasury() {
  const address = treasuryAddress();
  if (!address) throw new ConvexError("The treasury wallet is missing or invalid.");
  return address;
}

export function findVerifiedWallet(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("verifiedWallets").withIndex("by_owner", (q) => q.eq("ownerId", ownerId)).unique();
}

export function findWalletByAddress(ctx: QueryCtx, address: string) {
  return ctx.db.query("verifiedWallets").withIndex("by_address", (q) => q.eq("address", address)).unique();
}

export function findDepositCursor(ctx: QueryCtx, treasury: string) {
  return ctx.db.query("depositCursors").withIndex("by_treasury", (q) => q.eq("treasury", treasury)).unique();
}

export async function ensureDepositCursor(ctx: MutationCtx, treasury: string, head: bigint) {
  const cursor = await findDepositCursor(ctx, treasury);
  if (cursor) return cursor.nextBlock;
  const configured = process.env.CELO_DEPOSIT_START_BLOCK?.trim();
  if (configured && !/^\d+$/.test(configured)) throw new Error("Invalid CELO_DEPOSIT_START_BLOCK.");
  const nextBlock = configured ? BigInt(configured) : head >= DEPOSIT_CONFIRMATIONS
    ? head - DEPOSIT_CONFIRMATIONS + 1n : 0n;
  if (nextBlock > head + 1n) throw new Error("CELO_DEPOSIT_START_BLOCK is ahead of the chain.");
  await ctx.db.insert("depositCursors", { treasury, nextBlock });
  return nextBlock;
}
