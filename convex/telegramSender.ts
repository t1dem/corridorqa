"use node";

import { v } from "convex/values";
import { celoscanTxUrl, isTransactionHash } from "../src/lib/celo-config";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { safeTelegramPath, telegramNotification } from "./lib/telegram";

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
  },
  handler: async (ctx, args): Promise<void> => {
    try {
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
      const result = response.ok ? await response.json() as { ok?: boolean; error_code?: number } | null : null;
      if (result?.ok === true) return;
      const status = result?.error_code === 403 ? 403 : response.status;
      console.warn("Telegram rejected a message.", status);
      if (status === 403 && delivery.linkId) {
        await ctx.runMutation(internal.telegram.unlinkBlockedChat, { linkId: delivery.linkId });
      }
    } catch {
      // Fetch errors can contain the request URL, which contains the bot token.
      console.warn("Telegram message delivery failed.");
    }
  },
});
