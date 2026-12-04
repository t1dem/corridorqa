import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { roleValidator } from "./validators";

export const LINK_CODE_LIFETIME_MS = 15 * 60_000;
export const telegramNotification = v.object({
  userId: v.id("users"),
  role: roleValidator,
  text: v.string(),
  path: v.string(),
  txHash: v.optional(v.string()),
});

export function telegramBotUsername() {
  const username = process.env.TELEGRAM_BOT_USERNAME?.trim();
  return username && /^[A-Za-z0-9_]{5,32}$/.test(username) ? username : null;
}

export function findTelegramLink(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("telegramLinks").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
}

export function telegramEnabled(user: Doc<"users">, role: Infer<typeof roleValidator>) {
  return (role === "tester" ? user.telegramTesterEnabled : user.telegramClientEnabled) ?? true;
}

export function safeTelegramPath(path: string) {
  // Invitation URLs are bearer credentials; Telegram only gets the signed-in work page.
  return path === "/t" || path.startsWith("/t/") ? "/app/tester/work" : path;
}

export function telegramText(value: string) {
  // Plain Telegram text still auto-links domains and mentions. Keep inserted text on one line.
  const line = value.slice(0, 1_000).replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu, " ").trim()
    .replace(/[@#]/g, (character) => character === "@" ? "＠" : "＃")
    .replace(/:\/\//g, "∶//")
    .replace(/[.。．｡](?=[\p{L}\p{N}])/gu, "․")
    .replace(/(^| )\/(?=[A-Za-z])/g, "$1／");
  const characters = Array.from(line);
  return characters.length > 160 ? `${characters.slice(0, 159).join("").trimEnd()}…` : line;
}

export function telegramReason(value: string | undefined, fallback: string) {
  const line = telegramText(value ?? "");
  const first = new Intl.Segmenter("en", { granularity: "sentence" }).segment(line)[Symbol.iterator]().next().value;
  return first?.segment.trim() || fallback;
}

export async function scheduleTelegram(
  ctx: MutationCtx, notification: Infer<typeof telegramNotification>, delay = 0,
) {
  try {
    await ctx.scheduler.runAfter(delay, internal.telegramSender.send, { notification });
  } catch {
    console.warn("Could not schedule a Telegram notification.");
  }
}

/** Money events the operator must act on. Off unless OPERATOR_TELEGRAM_CHAT_ID is set. */
export async function scheduleOperatorAlert(ctx: Pick<MutationCtx, "scheduler">, text: string) {
  const chatId = process.env.OPERATOR_TELEGRAM_CHAT_ID?.trim();
  if (!chatId) {
    console.warn(`Operator alert not sent, OPERATOR_TELEGRAM_CHAT_ID is unset: ${text}`);
    return;
  }
  try {
    await ctx.scheduler.runAfter(0, internal.telegramSender.send, { reply: { chatId, text } });
  } catch {
    console.warn("Could not schedule an operator alert.");
  }
}

export async function scheduleTaskOpened(ctx: MutationCtx, taskId: Id<"tasks">, openedAt: number) {
  try {
    await ctx.scheduler.runAfter(0, internal.telegram.notifyTaskOpened, { taskId, openedAt, cursor: null });
  } catch {
    console.warn("Could not schedule Telegram task alerts.");
  }
}
