import { LEVELS, profileMismatch } from "../src/lib/tester-product";
import { readTesterStats, reputationFromStats } from "./lib/testerStats";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { generateLinkSecret, getCurrentUser, hashAccessToken, requireUser } from "./lib/auth";
import { hasReachedClaimLimit } from "./lib/claims";
import {
  findTelegramLink, LINK_CODE_LIFETIME_MS, scheduleTelegram, telegramBotUsername, telegramEnabled, telegramText,
} from "./lib/telegram";
import { roleValidator } from "./lib/validators";

const TASK_ALERT_BATCH_SIZE = 25;
const TASK_ALERT_MAX_NOTIFICATIONS = 100;
const TASK_ALERT_SPACING_MS = 50;
const WEBHOOK_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT_WEBHOOK_UPDATES = 128;

function findLinkCode(ctx: MutationCtx, userId: Id<"users">) {
  return ctx.db.query("telegramLinkCodes").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
}

function findChat(ctx: MutationCtx, chatId: string) {
  return ctx.db.query("telegramLinks").withIndex("by_chat", (q) => q.eq("chatId", chatId)).unique();
}

type WebhookCommand = { messageDate?: number; updateId: number };

function isAtOrBefore(command: Partial<WebhookCommand>, previous: Partial<WebhookCommand>) {
  if (command.messageDate !== undefined && previous.messageDate !== undefined &&
      command.messageDate !== previous.messageDate) {
    return command.messageDate < previous.messageDate;
  }
  return command.updateId !== undefined && previous.updateId !== undefined && command.updateId <= previous.updateId;
}

function findChatStop(ctx: MutationCtx, chatId: string) {
  return ctx.db.query("telegramChatStops").withIndex("by_chat", (q) => q.eq("chatId", chatId)).unique();
}

async function recordChatStop(ctx: MutationCtx, chatId: string, stop: WebhookCommand) {
  const previous = await findChatStop(ctx, chatId);
  if (previous && isAtOrBefore(stop, previous)) return;
  if (previous) await ctx.db.patch("telegramChatStops", previous._id, stop);
  else await ctx.db.insert("telegramChatStops", { chatId, ...stop });
}

async function unlinkUser(ctx: MutationCtx, userId: Id<"users">) {
  const [link, code] = await Promise.all([findTelegramLink(ctx, userId), findLinkCode(ctx, userId)]);
  if (link) await ctx.db.delete("telegramLinks", link._id);
  if (code) await ctx.db.delete("telegramLinkCodes", code._id);
}

export const status = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    const link = await findTelegramLink(ctx, user._id);
    return {
      linked: link !== null,
      botUsername: telegramBotUsername(),
      testerEnabled: telegramEnabled(user, "tester"),
      clientEnabled: telegramEnabled(user, "client"),
    };
  },
});

export const createLink = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const botUsername = telegramBotUsername();
    if (!botUsername) throw new ConvexError("Telegram linking is unavailable.");
    const previous = await findLinkCode(ctx, user._id);
    if (previous) await ctx.db.delete("telegramLinkCodes", previous._id);
    const code = generateLinkSecret();
    const expiresAt = Date.now() + LINK_CODE_LIFETIME_MS;
    await ctx.db.insert("telegramLinkCodes", { userId: user._id, codeHash: await hashAccessToken(code), expiresAt });
    return { url: `https://t.me/${botUsername}?start=${code}`, expiresAt };
  },
});

export const unlink = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    await unlinkUser(ctx, user._id);
  },
});

export const setPreferences = mutation({
  args: { testerEnabled: v.optional(v.boolean()), clientEnabled: v.optional(v.boolean()) },
  handler: async (ctx, { testerEnabled, clientEnabled }) => {
    const user = await requireUser(ctx);
    await ctx.db.patch("users", user._id, {
      telegramTesterEnabled: testerEnabled ?? user.telegramTesterEnabled,
      telegramClientEnabled: clientEnabled ?? user.telegramClientEnabled,
    });
  },
});

async function linkChat(
  ctx: MutationCtx, chatId: string, code: string, start?: WebhookCommand,
) {
  const codeHash = await hashAccessToken(code);
  const pending = await ctx.db.query("telegramLinkCodes")
    .withIndex("by_codeHash", (q) => q.eq("codeHash", codeHash)).unique();
  if (!pending || pending.expiresAt <= Date.now()) return null;

  const [chat, previous] = await Promise.all([findChat(ctx, chatId), findTelegramLink(ctx, pending.userId)]);
  if (chat && chat.userId !== pending.userId) {
    return { text: "This chat is already linked. Send /stop before linking another account." };
  }
  // A fresh link ID lets the sender distinguish this connection from an older in-flight delivery.
  await ctx.db.delete("telegramLinkCodes", pending._id);
  if (previous) await ctx.db.delete("telegramLinks", previous._id);
  const linkId = await ctx.db.insert("telegramLinks", {
    userId: pending.userId, chatId, startUpdateId: start?.updateId, startMessageDate: start?.messageDate,
  });
  return { text: "Telegram is linked to your CorridorQA account.", linkId };
}

async function unlinkChat(ctx: MutationCtx, chatId: string, messageDate: number | undefined, updateId?: number) {
  const link = await findChat(ctx, chatId);
  if (!link) return false;
  // The link can be inserted after a later command was sent. Older links only have their creation time.
  const startDate = link.startMessageDate ?? Math.floor(link._creationTime / 1_000) * 1_000;
  if (isAtOrBefore({ messageDate, updateId }, { messageDate: startDate, updateId: link.startUpdateId })) return false;
  await unlinkUser(ctx, link.userId);
  return true;
}

async function recordWebhookUpdate(ctx: MutationCtx, chatId: string, updateId: number) {
  const cutoff = Date.now() - WEBHOOK_RETRY_WINDOW_MS;
  const recent = await ctx.db.query("telegramWebhookUpdates")
    .withIndex("by_chat", (q) => q.eq("chatId", chatId)).order("desc").take(MAX_RECENT_WEBHOOK_UPDATES);
  // Seen IDs are dropped even when other messages arrived between deliveries. Unseen IDs can arrive out of order.
  if (recent.some((entry) => entry._creationTime > cutoff && entry.updateId === updateId)) return false;
  const remove = recent.filter((entry, index) => entry._creationTime <= cutoff || index === MAX_RECENT_WEBHOOK_UPDATES - 1);
  await Promise.all(remove.map((entry) => ctx.db.delete("telegramWebhookUpdates", entry._id)));
  await ctx.db.insert("telegramWebhookUpdates", { chatId, updateId });
  return true;
}

export const startChat = internalMutation({
  args: { chatId: v.string(), code: v.string() },
  handler: async (ctx, { chatId, code }) => linkChat(ctx, chatId, code),
});

export const stopChat = internalMutation({
  args: { chatId: v.string(), messageDate: v.optional(v.number()) },
  handler: async (ctx, { chatId, messageDate }) => unlinkChat(ctx, chatId, messageDate),
});

export const handleWebhookUpdate = internalMutation({
  args: { chatId: v.string(), text: v.string(), updateId: v.number(), messageDate: v.optional(v.number()) },
  handler: async (ctx, { chatId, text, updateId, messageDate }) => {
    if (!await recordWebhookUpdate(ctx, chatId, updateId)) return null;
    const start = /^\/start[ \t]+([a-f0-9]{64})$/.exec(text);
    const command = { updateId, messageDate };
    if (start) {
      const stop = await findChatStop(ctx, chatId);
      if (stop && isAtOrBefore(command, stop)) return null;
      return { start: await linkChat(ctx, chatId, start[1], command) };
    }
    if (text === "/stop") {
      // A delayed start must see the stop even if there was no link to remove.
      await recordChatStop(ctx, chatId, command);
      return { stop: await unlinkChat(ctx, chatId, messageDate, updateId) };
    }
    return { other: true as const };
  },
});

export const recipient = internalQuery({
  args: { userId: v.id("users"), role: roleValidator },
  handler: async (ctx, { userId, role }) => {
    const user = await ctx.db.get("users", userId);
    return user && telegramEnabled(user, role) ? findTelegramLink(ctx, userId) : null;
  },
});

export const unlinkBlockedChat = internalMutation({
  args: { linkId: v.id("telegramLinks") },
  handler: async (ctx, { linkId }) => {
    if (await ctx.db.get("telegramLinks", linkId)) await ctx.db.delete("telegramLinks", linkId);
  },
});

export const notifyTaskOpened = internalMutation({
  args: { taskId: v.id("tasks"), openedAt: v.number(), cursor: v.union(v.string(), v.null()), notified: v.optional(v.number()) },
  handler: async (ctx, { taskId, openedAt, cursor, notified }) => {
    const task = await ctx.db.get("tasks", taskId);
    const now = Date.now();
    if (!task || task.visibility !== "public" || task.status !== "open" ||
      (task.reopenedAt ?? task.createdAt) !== openedAt || task.expiresAt <= now) return;

    let totalNotified = notified ?? 0;
    if (totalNotified >= TASK_ALERT_MAX_NOTIFICATIONS) return;
    const { page, continueCursor, isDone } = await ctx.db.query("users")
      .withIndex("by_country", (q) => q.eq("countryCode", task.targetCountryCode))
      .paginate({ cursor, numItems: TASK_ALERT_BATCH_SIZE });
    let delay = 0;
    for (const user of page) {
      if (totalNotified >= TASK_ALERT_MAX_NOTIFICATIONS) break;
      if (user._id === task.ownerId || !telegramEnabled(user, "tester")) continue;
      if (!await findTelegramLink(ctx, user._id)) continue;
      let maxHolds = 1;
      if (user.testerProfile) {
        const level = reputationFromStats(await readTesterStats(ctx, user)).level;
        if (profileMismatch(task, user.testerProfile, level)) continue;
        maxHolds = LEVELS[level].maxHolds;
      }
      if (await hasReachedClaimLimit(ctx, user._id, maxHolds, now)) continue;
      await scheduleTelegram(ctx, {
        userId: user._id,
        role: "tester",
        text: `New check in your country: ${telegramText(task.title)}`,
        path: `/app/tester/tasks/${taskId}`,
      }, delay);
      totalNotified++;
      delay += TASK_ALERT_SPACING_MS;
    }

    if (!isDone && totalNotified < TASK_ALERT_MAX_NOTIFICATIONS) {
      await ctx.scheduler.runAfter(TASK_ALERT_BATCH_SIZE * TASK_ALERT_SPACING_MS, internal.telegram.notifyTaskOpened, {
        taskId, openedAt, cursor: continueCursor, notified: totalNotified,
      });
    }
  },
});
