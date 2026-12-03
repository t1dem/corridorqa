import { ConvexError } from "convex/values";
import { formatUnits, type Address } from "viem";
import { USDT_DECIMALS } from "../../src/lib/celo-config";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { recordEntry } from "./ledger";
import { scheduleTelegram } from "./telegram";

export const DEPOSIT_CONFIRMATIONS = 24n;
// 0.01 USDT, far below the $1 minimum task reward.
export const MIN_DEPOSIT_AMOUNT_UNITS = 10_000n;

export type ScannedDepositTransfer = {
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  sender: string;
  amountUnits: bigint;
};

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

export async function recordDepositTransfers(
  ctx: MutationCtx, treasury: string, transfers: ScannedDepositTransfer[],
) {
  for (const transfer of transfers) {
    const txHash = transfer.txHash.toLowerCase();
    const existing = await ctx.db.query("treasuryTransfers").withIndex("by_tx_log", (q) =>
      q.eq("txHash", txHash).eq("logIndex", transfer.logIndex),
    ).unique();
    if (existing) continue;

    const sender = transfer.sender.toLowerCase();
    const wallet = sender === treasury ? null : await findWalletByAddress(ctx, sender);
    const ownerId = wallet && transfer.amountUnits > 0n && transfer.blockNumber > wallet.linkedAfterBlock
      ? wallet.ownerId : undefined;
    await ctx.db.insert("treasuryTransfers", { ...transfer, txHash, sender, treasury, ownerId, recordedAt: Date.now() });
    if (ownerId) {
      await recordEntry(ctx, ownerId, { kind: "deposit", amountUnits: transfer.amountUnits, txHash });
      await scheduleTelegram(ctx, {
        userId: ownerId,
        role: "client",
        text: `Deposit credited: ${formatUnits(transfer.amountUnits, USDT_DECIMALS)} USDT.`,
        path: "/app/wallet",
      });
    }
  }
}
