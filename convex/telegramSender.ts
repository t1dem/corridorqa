"use node";

import { v } from "convex/values";
import { celoscanTxUrl, isTransactionHash } from "../src/lib/celo-config";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { safeTelegramPath, telegramNotification } from "./lib/telegram";

type TelegramApiResult = {
  ok?: boolean;
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
};

export type TelegramFailureClassification = {
  retryable: boolean;
  status: number;
  retryAfterMs?: number;
  unlink: boolean;
};

export function classifyTelegramFailure(status: number, result: TelegramApiResult | null): TelegramFailureClassification {
  const code = typeof result?.error_code === "number" ? result.error_code : status;
  const retryAfter = result?.parameters?.retry_after;
  const retryAfterMs = typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter > 0
    ? Math.ceil(retryAfter * 1_000)
    : undefined;
  if (status === 0 || status === 429 || status >= 500 || code === 429 || code >= 500) {
    return { retryable: true, status: code, ...(retryAfterMs ? { retryAfterMs } : {}), unlink: false };
  }
  return {
    retryable: false,
    status: code,
    unlink: code === 403 || (code === 400 && /chat not found/i.test(result?.description ?? "")),
  };
}

const RETRY_DELAYS_MS = [5_000, 20_000, 60_000] as const;
const MAX_RETRY_AFTER_MS = 120_000;

function retryDelayMs(failure: TelegramFailureClassification, attempt: number) {
  if (!failure.retryable || attempt >= RETRY_DELAYS_MS.length) return null;
  // Keep redelivery inside a few minutes even when Telegram asks for a longer cooldown.
  if (failure.retryAfterMs !== undefined && failure.retryAfterMs > MAX_RETRY_AFTER_MS) return null;
  return Math.max(RETRY_DELAYS_MS[attempt] ?? 0, failure.retryAfterMs ?? 0);
}

function appLink(path: string) {
  const base = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (!base) return null;
  try {
    const origin = new URL(base);
    const url = new URL(path, origin);
    return url.protocol === "https:" && url.origin === origin.origin && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export const send = internalAction({
  // Convex requires an object validator for args, so "one of the two" is checked in the handler.
  args: {
    notification: v.optional(telegramNotification),
    reply: v.optional(v.object({
      chatId: v.string(), text: v.string(), linkId: v.optional(v.id("telegramLinks")),
    })),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<void> => {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    let delivery;
    if (args.notification) {
      const { userId, role, text, path, txHash } = args.notification;
      const link = await ctx.runQuery(internal.telegram.recipient, { userId, role });
      if (!link) return;
      const url = appLink(safeTelegramPath(path));
      if (!url) {
        console.warn("Telegram notification dropped because the app URL is unavailable.");
        return;
      }
      const txUrl = txHash && isTransactionHash(txHash) ? celoscanTxUrl(txHash) : undefined;
      delivery = { chatId: link.chatId, linkId: link._id, text: [text, txUrl, url].filter(Boolean).join("\n") };
    } else if (args.reply) {
      delivery = args.reply;
    } else {
      return;
    }

    if (!token) {
      console.warn("Telegram message dropped because the bot is unavailable.");
      return;
    }

    let failure: TelegramFailureClassification;
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: delivery.chatId,
          text: delivery.text,
          link_preview_options: { is_disabled: true },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      const result = await response.json().then((body) => body as TelegramApiResult).catch(() => null);
      if (result?.ok === true) return;
      failure = classifyTelegramFailure(response.status, result);
      console.warn("Telegram rejected a message.", failure.status);
    } catch {
      // Fetch errors can contain the request URL, which contains the bot token.
      console.warn("Telegram message delivery failed.");
      failure = classifyTelegramFailure(0, null);
    }

    if (failure.retryable) {
      const attempt = Math.max(0, Math.floor(args.attempt ?? 0));
      const delay = retryDelayMs(failure, attempt);
      if (delay === null) {
        console.warn("Telegram message dropped after retries.");
        return;
      }
      try {
        await ctx.scheduler.runAfter(delay, internal.telegramSender.send, { ...args, attempt: attempt + 1 });
      } catch {
        console.warn("Could not schedule a Telegram retry.");
      }
      return;
    }

    if (failure.unlink && delivery.linkId) {
      await ctx.runMutation(internal.telegram.unlinkBlockedChat, { linkId: delivery.linkId });
    }
  },
});
