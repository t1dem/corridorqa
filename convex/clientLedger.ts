import { ConvexError, v } from "convex/values";
import { formatUnits } from "viem";
import { USDT_DECIMALS } from "../src/lib/celo-config";
import { unitsToUsdt } from "../src/lib/ledger-money";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { requireUser } from "./lib/auth";
import {
  ensureDepositCursor, findDepositCursor, findVerifiedWallet, recordDepositTransfers, requireTreasury, treasuryAddress,
} from "./lib/deposits";
import { applyEntry, EMPTY_BALANCE, findBalance, recordEntry, validBalance } from "./lib/ledger";
import { scheduleOperatorAlert, scheduleTelegram } from "./lib/telegram";

const HISTORY_LIMIT = 50;
const CHECK_INTERVAL_MS = 60_000;
// $1: below this a manual on-chain send costs more attention than it returns.
export const MIN_WITHDRAW_UNITS = 1_000_000n;

function findOpenWithdrawal(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("withdrawals").withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .filter((q) => q.eq(q.field("status"), "requested")).first();
}

const usdt = (units: bigint) => formatUnits(units, USDT_DECIMALS);

export const balance = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const [row, wallet] = await Promise.all([findBalance(ctx, user._id), findVerifiedWallet(ctx, user._id)]);
    const { availableUnits, reservedUnits, spentUnits } = row ?? EMPTY_BALANCE;
    const open = await findOpenWithdrawal(ctx, user._id);
    return {
      availableUsdt: unitsToUsdt(availableUnits),
      reservedUsdt: unitsToUsdt(reservedUnits),
      spentUsdt: unitsToUsdt(spentUnits),
      linkedWalletAddress: wallet?.address ?? null,
      treasuryAddress: treasuryAddress(),
      pendingWithdrawal: open ? { amountUsdt: unitsToUsdt(open.amountUnits), toAddress: open.toAddress } : null,
    };
  },
});

export const history = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const kinds = { deposit: "deposit", spend: "payout", release: "return", withdraw: "withdrawal" } as const;
    const groups = await Promise.all((["deposit", "spend", "release", "withdraw", "adjustment"] as const).map(async (kind) => {
      const rows = await ctx.db.query("ledgerEntries").withIndex("by_owner_kind", (q) =>
        q.eq("ownerId", user._id).eq("kind", kind),
      ).order("desc").take(HISTORY_LIMIT);
      // Only negative adjustments are shown: they are network fees taken from the balance (chargeNetworkFee).
      // Positive ones are test credits and withdrawal refunds, which the other rows already explain.
      const entries = kind === "adjustment" ? rows.filter((row) => row.amountUnits < 0n) : rows;
      return Promise.all(entries.map(async ({ _id, _creationTime, amountUnits, taskId, taskTitle, txHash, withdrawalId, recordedAt }) => {
        const withdrawal = withdrawalId ? await ctx.db.get("withdrawals", withdrawalId) : null;
        return {
          id: _id as string, kind: kind === "adjustment" ? "fee" as const : kinds[kind],
          amountUsdt: unitsToUsdt(amountUnits < 0n ? -amountUnits : amountUnits), taskId, taskTitle,
          txHash: withdrawal?.txHash ?? txHash, recordedAt, creationTime: _creationTime,
          ...(withdrawal ? { withdrawalStatus: withdrawal.status } : {}),
        };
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
      if (entry.kind === "withdraw") netFundingUnits -= entry.amountUnits;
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

// Called by celoDeposits.creditOperatorFunding after it has found the transfer into the payout wallet on Celo.
export const recordOperatorFunding = internalMutation({
  args: { ownerId: v.id("users"), txHash: v.string(), amountUnits: v.int64() },
  handler: async (ctx, { ownerId, txHash, amountUnits }) => {
    if (!await ctx.db.get("users", ownerId)) throw new ConvexError("User not found.");
    const used = await ctx.db.query("ledgerEntries").withIndex("by_tx", (q) => q.eq("txHash", txHash)).first();
    if (used) throw new ConvexError("This transaction is already on the books.");
    await recordEntry(ctx, ownerId, { kind: "deposit", amountUnits, txHash });
    await scheduleTelegram(ctx, {
      userId: ownerId, role: "client", text: `Deposit credited: ${usdt(amountUnits)} USDT.`, path: "/app/wallet",
    });
  },
});

// The operator's own deposit also pays the CELO that Altana charges to register a payout session key.
// Taking that cost off the balance keeps client balances covered by the USD₮ actually in the wallet.
export const chargeNetworkFee = internalMutation({
  args: { ownerId: v.id("users"), txHash: v.string(), amountUnits: v.int64() },
  handler: async (ctx, { ownerId, txHash, amountUnits }) => {
    if (amountUnits <= 0n) throw new ConvexError("Fee must be positive.");
    const used = await ctx.db.query("ledgerEntries").withIndex("by_tx", (q) => q.eq("txHash", txHash)).first();
    if (used) throw new ConvexError("This transaction is already on the books.");
    await recordEntry(ctx, ownerId, { kind: "adjustment", amountUnits: -amountUnits, txHash });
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

// Lives here, not in celoDeposits.ts: a "use node" module may only export actions.
export const recordDepositBatch = internalMutation({
  args: {
    treasury: v.string(),
    fromBlock: v.int64(),
    advanceToBlock: v.optional(v.int64()),
    transfers: v.array(v.object({
      txHash: v.string(), logIndex: v.number(), blockNumber: v.int64(), sender: v.string(), amountUnits: v.int64(),
    })),
  },
  handler: async (ctx, { treasury, fromBlock, advanceToBlock, transfers }) => {
    if (treasury !== requireTreasury()) throw new Error("The treasury changed during the deposit scan.");
    const cursor = await findDepositCursor(ctx, treasury);
    if (!cursor) throw new Error("The deposit cursor is missing.");
    if (advanceToBlock !== undefined && advanceToBlock < fromBlock) throw new Error("Invalid deposit scan range.");
    // Confirmed logs remain valid after losing the cursor race; only cursor advancement is exclusive.
    await recordDepositTransfers(ctx, treasury, transfers);
    if (advanceToBlock === undefined || cursor.nextBlock !== fromBlock) return cursor.nextBlock - 1n;
    await ctx.db.patch("depositCursors", cursor._id, { nextBlock: advanceToBlock + 1n });
    return advanceToBlock;
  },
});

/** Takes the whole available balance off the books at once, so it can't fund a task while the operator sends it. */
export const requestWithdrawal = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const [wallet, row, open] = await Promise.all([
      findVerifiedWallet(ctx, user._id), findBalance(ctx, user._id), findOpenWithdrawal(ctx, user._id),
    ]);
    if (!wallet) throw new ConvexError("Link a wallet before withdrawing.");
    if (open) throw new ConvexError("Your last withdrawal is still being sent.");
    const amountUnits = row?.availableUnits ?? 0n;
    if (amountUnits < MIN_WITHDRAW_UNITS) throw new ConvexError("You can withdraw from $1 of available balance.");
    const withdrawalId = await ctx.db.insert("withdrawals", {
      ownerId: user._id, amountUnits, toAddress: wallet.address, status: "requested", requestedAt: Date.now(),
    });
    await recordEntry(ctx, user._id, { kind: "withdraw", amountUnits, withdrawalId }, Promise.resolve(row));
    await scheduleOperatorAlert(ctx, `Withdrawal ${withdrawalId}: send ${usdt(amountUnits)} USDT to ${wallet.address}.`);
  },
});

export const pendingWithdrawals = internalQuery({
  args: {},
  handler: async (ctx) => {
    const open = await ctx.db.query("withdrawals").withIndex("by_status", (q) => q.eq("status", "requested")).collect();
    return open.map(({ _id, ownerId, amountUnits, toAddress, requestedAt }) => ({
      withdrawalId: _id, ownerId, amountUsdt: usdt(amountUnits), amountUnits, toAddress, requestedAt,
    }));
  },
});

export const getWithdrawal = internalQuery({
  args: { withdrawalId: v.id("withdrawals") },
  handler: (ctx, { withdrawalId }) => ctx.db.get("withdrawals", withdrawalId),
});

// Called by celoDeposits.confirmWithdrawal after it has found the matching transfer on Celo.
export const markWithdrawalPaid = internalMutation({
  args: { withdrawalId: v.id("withdrawals"), txHash: v.string() },
  handler: async (ctx, { withdrawalId, txHash }) => {
    const withdrawal = await ctx.db.get("withdrawals", withdrawalId);
    if (!withdrawal || withdrawal.status !== "requested") throw new ConvexError("This withdrawal is not waiting to be sent.");
    const used = await ctx.db.query("withdrawals").withIndex("by_tx", (q) => q.eq("txHash", txHash)).first();
    if (used) throw new ConvexError("This transaction already settled another withdrawal.");
    await ctx.db.patch("withdrawals", withdrawalId, { status: "paid", txHash, settledAt: Date.now() });
    await scheduleTelegram(ctx, {
      userId: withdrawal.ownerId, role: "client", text: `Withdrawal sent: ${usdt(withdrawal.amountUnits)} USDT.`,
      path: "/app/wallet", txHash,
    });
  },
});

/** For a request that can't be sent: the amount goes back to the client's available balance. */
export const cancelWithdrawal = internalMutation({
  args: { withdrawalId: v.id("withdrawals") },
  handler: async (ctx, { withdrawalId }) => {
    const withdrawal = await ctx.db.get("withdrawals", withdrawalId);
    if (!withdrawal || withdrawal.status !== "requested") throw new ConvexError("This withdrawal is not waiting to be sent.");
    await ctx.db.patch("withdrawals", withdrawalId, { status: "cancelled", settledAt: Date.now() });
    await recordEntry(ctx, withdrawal.ownerId, { kind: "adjustment", amountUnits: withdrawal.amountUnits, withdrawalId });
    await scheduleTelegram(ctx, {
      userId: withdrawal.ownerId, role: "client",
      text: `Withdrawal cancelled: ${usdt(withdrawal.amountUnits)} USDT is back in your balance.`, path: "/app/wallet",
    });
  },
});
