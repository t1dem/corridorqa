import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
import { send } from "../convex/telegramSender";

const userId = "user" as Id<"users">;
const linkId = "link" as Id<"telegramLinks">;

function configure(t: TestContext) {
  for (const [key, value] of Object.entries({
    APP_URL: "https://corridor.example",
    TELEGRAM_BOT_TOKEN: "fake-test-token",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function callHandler<Ref extends FunctionReference<"query" | "mutation" | "action", "public" | "internal">>(
  _reference: Ref, definition: unknown, ctx: ActionCtx, args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  const registered = definition as {
    _handler(context: ActionCtx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
  };
  return registered._handler(ctx, args);
}

function senderCtx() {
  const mutations: unknown[] = [];
  const scheduled: { delay: number; args: unknown }[] = [];
  const ctx = {
    runQuery: async () => ({ _id: linkId, _creationTime: 1, userId, chatId: "101" }),
    runMutation: async (_reference: unknown, args: unknown) => { mutations.push(args); },
    scheduler: {
      runAfter: async (delay: number, _reference: unknown, args: unknown) => {
        scheduled.push({ delay, args });
      },
    },
  } as unknown as ActionCtx;
  return { ctx, mutations, scheduled };
}

test("Telegram delivery rewrites invitation links to the tester work page", async (t) => {
  configure(t);
  const secret = "f".repeat(64);
  const bodies: { text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  });

  const { ctx } = senderCtx();
  await callHandler(internal.telegramSender.send, send, ctx, {
    notification: { userId, role: "tester", text: "Video rejected.", path: `/t/${secret}` },
  });

  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].text, "Video rejected.\nhttps://corridor.example/app/tester/work");
  assert.equal(bodies[0].text.includes(secret), false);
});
