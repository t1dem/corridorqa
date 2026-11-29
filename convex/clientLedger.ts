import { ConvexError, v } from "convex/values";
import { formatUnits } from "viem";
import { USDT_DECIMALS } from "../src/lib/celo-config";
import { unitsToUsdt } from "../src/lib/ledger-money";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { requireUser } from "./lib/auth";
import {
  ensureDepositCursor, findDepositCursor, findVerifiedWallet, findWalletByAddress, requireTreasury, treasuryAddress,
} from "./lib/deposits";
import { applyEntry, EMPTY_BALANCE, findBalance, recordEntry, validBalance } from "./lib/ledger";
import { scheduleTelegram } from "./lib/telegram";

const HISTORY_LIMIT = 50;
const CHECK_INTERVAL_MS = 60_000;

export const balance = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const [row, wallet] = await Promise.all([findBalance(ctx, user._id), findVerifiedWallet(ctx, user._id)]);
    const { availableUnits, reservedUnits, spentUnits } = row ?? EMPTY_BALANCE;
    return {
      availableUsdt: unitsToUsdt(availableUnits),
      reservedUsdt: unitsToUsdt(reservedUnits),
      spentUsdt: unitsToUsdt(spentUnits),
      linkedWalletAddress: wallet?.address ?? null,
      treasuryAddress: treasuryAddress(),
    };
  },
});

export const history = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const kinds = { deposit: "deposit", spend: "payout", release: "return" } as const;
    const groups = await Promise.all((["deposit", "spend", "release"] as const).map(async (kind) => {
      const entries = await ctx.db.query("ledgerEntries").withIndex("by_owner_kind", (q) =>
        q.eq("ownerId", user._id).eq("kind", kind),
      ).order("desc").take(HISTORY_LIMIT);
      return entries.map(({ _id, _creationTime, amountUnits, taskId, taskTitle, txHash, recordedAt }) => ({
        id: _id as string, kind: kinds[kind], amountUsdt: unitsToUsdt(amountUnits), taskId, taskTitle, txHash, recordedAt,
        creationTime: _creationTime,
      }));
    }));
    return groups.flat().sort((a, b) => b.creationTime - a.creationTime).slice(0, HISTORY_LIMIT)
      .map(({ creationTime: _creationTime, ...entry }) => entry);
  },
});

export const checkConsistency = internalQuery({
  args: { ownerId: v.id("users") },
  handler: async (ctx, { ownerId }) => {
    const current = await findBalance(ctx, ownerId);
    const stored = current ? {
      availableUnits: current.availableUnits, reservedUnits: current.reservedUnits, spentUnits: current.spentUnits,
    } : EMPTY_BALANCE;
    let computed = EMPTY_BALANCE;
    let netFundingUnits = 0n;
    let validSequence = true;
    const entries = ctx.db.query("ledgerEntries").withIndex("by_owner", (q) => q.eq("ownerId", ownerId));
    for await (const entry of entries) {
      if (entry.amountUnits === 0n || (entry.amountUnits < 0n && entry.kind !== "adjustment")) {
        validSequence = false;
        continue;
      }
      computed = applyEntry(computed, entry);
      validSequence &&= validBalance(computed);
      if (entry.kind === "deposit" || entry.kind === "adjustment") netFundingUnits += entry.amountUnits;
    }
    const { availableUnits, reservedUnits, spentUnits } = computed;
    const consistent = validSequence && validBalance(computed) &&
      availableUnits + reservedUnits + spentUnits === netFundingUnits &&
      availableUnits === stored.availableUnits && reservedUnits === stored.reservedUnits && spentUnits === stored.spentUnits;
    return { consistent, computed, stored, netFundingUnits };
  },
});

export const creditLiveTestClient = internalMutation({
  args: { ownerId: v.id("users") },
  handler: async (ctx, { ownerId }) => {
    const user = await ctx.db.get("users", ownerId);
    if (process.env.ENABLE_LIVE_TEST_CREDIT !== "true" ||
      !/^cqa-client-test\+[a-z0-9]+@example\.com$/.test(user?.email ?? "")) {
      throw new ConvexError("Live test credit is disabled for this account.");
    }
    const existing = await ctx.db.query("ledgerEntries").withIndex("by_owner_kind", (q) =>
      q.eq("ownerId", ownerId).eq("kind", "adjustment"),
    ).first();
    if (!existing) await recordEntry(ctx, ownerId, { kind: "adjustment", amountUnits: 5_000_000n });
  },
});

export const allowDepositCheck = internalMutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const wallet = await findVerifiedWallet(ctx, user._id);
    if (!wallet) throw new ConvexError("Link a wallet before checking for deposits.");
    const now = Date.now();
    if (wallet.lastDepositCheckAt !== undefined && now - wallet.lastDepositCheckAt < CHECK_INTERVAL_MS) {
      throw new ConvexError("Wait a minute before checking for deposits again.");
    }
    await ctx.db.patch("verifiedWallets", wallet._id, { lastDepositCheckAt: now });
  },
});

export const getNextBlock = internalMutation({
  args: { treasury: v.string(), head: v.int64() },
  handler: (ctx, { treasury, head }) => ensureDepositCursor(ctx, treasury, head),
});

export const recordTransfers = internalMutation({
  args: {
    treasury: v.string(),
    fromBlock: v.int64(),
    transfers: v.array(v.object({
      txHash: v.string(), logIndex: v.number(), blockNumber: v.int64(), sender: v.string(), amountUnits: v.int64(),
    })),
  },
  handler: async (ctx, { treasury, fromBlock, transfers }) => {
    const cursor = await findDepositCursor(ctx, treasury);
    if (treasury !== requireTreasury()) throw new Error("The treasury changed during the deposit scan.");
    if (cursor?.nextBlock !== fromBlock) return;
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
  },
});

export const advanceCursor = internalMutation({
  args: { treasury: v.string(), fromBlock: v.int64(), toBlock: v.int64() },
  handler: async (ctx, { treasury, fromBlock, toBlock }) => {
    const cursor = await findDepositCursor(ctx, treasury);
    if (treasury !== requireTreasury()) throw new Error("The treasury changed during the deposit scan.");
    if (!cursor) throw new Error("The deposit cursor is missing.");
    if (cursor.nextBlock !== fromBlock) return cursor.nextBlock - 1n;
    await ctx.db.patch("depositCursors", cursor._id, { nextBlock: toBlock + 1n });
    return toBlock;
  },
});
