import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { hashAccessToken } from "./lib/auth";

async function validTelegramSecret(provided: string | null, expected: string | undefined) {
  if (!provided || !expected) return false;
  // Compare fixed-length hashes so neither a length mismatch nor a matching prefix short-circuits.
  const [left, right] = await Promise.all([hashAccessToken(provided), hashAccessToken(expected)]);
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

const telegramWebhook = httpAction(async (ctx, request) => {
  const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!await validTelegramSecret(provided, process.env.TELEGRAM_WEBHOOK_SECRET)) {
    return new Response(null, { status: 401 });
  }

  let update: { message?: { chat?: { id?: unknown; type?: unknown }; text?: unknown; date?: unknown } } | null;
  try {
    update = await request.json();
  } catch {
    return new Response(null);
  }
  const message = update?.message;
  const chat = message?.chat;
  if (chat?.type !== "private" || typeof chat.id !== "number" || !Number.isSafeInteger(chat.id) ||
    chat.id <= 0 || typeof message?.text !== "string") return new Response(null);

  const chatId = String(chat.id);
  const text = message.text.trim();
  const messageDate = typeof message.date === "number" && Number.isSafeInteger(message.date) &&
    message.date > 0 && message.date <= Number.MAX_SAFE_INTEGER / 1_000 ? message.date * 1_000 : undefined;
  const start = /^\/start[ \t]+([a-f0-9]{64})$/.exec(text);
  if (start) {
    const result = await ctx.runMutation(internal.telegram.startChat, { chatId, code: start[1] });
    await ctx.runAction(internal.telegramSender.send, {
      reply: { chatId, ...(result ?? { text: "This link has expired or already been used. Get a new link in CorridorQA." }) },
    });
  } else if (text === "/stop") {
    const unlinked = await ctx.runMutation(internal.telegram.stopChat, { chatId, messageDate });
    if (unlinked) {
      await ctx.runAction(internal.telegramSender.send, { reply: { chatId, text: "Telegram is unlinked." } });
    }
  }
  return new Response(null);
});

const http = httpRouter();
http.route({ path: "/telegram/webhook", method: "POST", handler: telegramWebhook });
export default http;
