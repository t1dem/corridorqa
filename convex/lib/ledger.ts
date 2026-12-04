import { ConvexError } from "convex/values";
import { INSUFFICIENT_BALANCE, rewardToUnits } from "../../src/lib/ledger-money";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

const MAX_UNITS = (1n << 63n) - 1n;
export const EMPTY_BALANCE = { availableUnits: 0n, reservedUnits: 0n, spentUnits: 0n };

type Balance = typeof EMPTY_BALANCE;
type Entry = Pick<Doc<"ledgerEntries">, "kind" | "amountUnits" | "taskId" | "taskTitle" | "txHash" | "withdrawalId">;
type Task = Pick<Doc<"tasks">, "_id" | "ownerId" | "title" | "rewardUsdt" | "rewardReserved">;

export function findBalance(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("clientBalances").withIndex("by_owner", (q) => q.eq("ownerId", ownerId)).unique();
}

export function applyEntry(balance: Balance, { kind, amountUnits }: Entry): Balance {
  if (amountUnits === 0n || (amountUnits < 0n && kind !== "adjustment")) {
    throw new Error("Invalid ledger entry amount.");
  }
  const { availableUnits, reservedUnits, spentUnits } = balance;
  switch (kind) {
    case "deposit":
    case "adjustment":
      return { availableUnits: availableUnits + amountUnits, reservedUnits, spentUnits };
    case "reserve":
      return { availableUnits: availableUnits - amountUnits, reservedUnits: reservedUnits + amountUnits, spentUnits };
    case "release":
      return { availableUnits: availableUnits + amountUnits, reservedUnits: reservedUnits - amountUnits, spentUnits };
    case "spend":
      return { availableUnits, reservedUnits: reservedUnits - amountUnits, spentUnits: spentUnits + amountUnits };
    case "withdraw":
      return { availableUnits: availableUnits - amountUnits, reservedUnits, spentUnits };
  }
}

export function validBalance({ availableUnits, reservedUnits, spentUnits }: Balance) {
  return availableUnits >= 0n && reservedUnits >= 0n && spentUnits >= 0n &&
    availableUnits + reservedUnits + spentUnits <= MAX_UNITS;
}

export async function recordEntry(
  ctx: MutationCtx, ownerId: Id<"users">, entry: Entry, current = findBalance(ctx, ownerId),
) {
  const row = await current;
  const balance = applyEntry(row ?? EMPTY_BALANCE, entry);
  if (!validBalance(balance)) throw new Error("Ledger entry would produce an invalid balance.");
  if (row) await ctx.db.patch("clientBalances", row._id, balance);
  else await ctx.db.insert("clientBalances", { ownerId, ...balance });
  await ctx.db.insert("ledgerEntries", { ownerId, ...entry, recordedAt: Date.now() });
}

export async function tryReserveTaskReward(ctx: MutationCtx, task: Task) {
  if (task.rewardReserved) return true;
  const amountUnits = BigInt(rewardToUnits(task.rewardUsdt));
  const row = await findBalance(ctx, task.ownerId);
  if ((row?.availableUnits ?? 0n) < amountUnits) return false;
  await recordEntry(ctx, task.ownerId, {
    kind: "reserve", amountUnits, taskId: task._id, taskTitle: task.title,
  }, Promise.resolve(row));
  await ctx.db.patch("tasks", task._id, { rewardReserved: true });
  return true;
}

export async function reserveTaskReward(ctx: MutationCtx, task: Task) {
  if (!await tryReserveTaskReward(ctx, task)) throw new ConvexError(INSUFFICIENT_BALANCE);
}

export async function finishTaskReserve(ctx: MutationCtx, task: Task, kind: "release" | "spend", txHash?: string) {
  if (!task.rewardReserved) return;
  await recordEntry(ctx, task.ownerId, {
    kind, amountUnits: BigInt(rewardToUnits(task.rewardUsdt)), taskId: task._id, taskTitle: task.title, txHash,
  });
  await ctx.db.patch("tasks", task._id, { rewardReserved: undefined });
}
