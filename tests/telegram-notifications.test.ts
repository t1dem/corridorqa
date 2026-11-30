import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import http from "../convex/http";
import { stopChat } from "../convex/telegram";
import { send } from "../convex/telegramSender";

const userId = "user" as Id<"users">;
const linkId = "link" as Id<"telegramLinks">;

function configure(t: TestContext) {
  for (const [key, value] of Object.entries({
    APP_URL: "https://corridor.example",
    TELEGRAM_BOT_TOKEN: "fake-test-token",
    TELEGRAM_WEBHOOK_SECRET: "fake-webhook-secret",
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
  _reference: Ref, definition: unknown, ctx: ActionCtx | MutationCtx, args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  const registered = definition as {
    _handler(context: typeof ctx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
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

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Filter = (row: Row) => boolean;

function dbFixture() {
  let count = 0;
  const rows = new Map<string, Row[]>();
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    get: async (table: string, id: string) => stored(table).find((entry) => entry._id === id) ?? null,
    insert: async (table: string, data: object) => put(table, data),
    delete: async (table: string, id: string) => rows.set(table, stored(table).filter((entry) => entry._id !== id)),
    query(table: string) {
      const filters: Filter[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((entry) => entry[field] === value); return range; },
        gte(field: string, value: number) { filters.push((entry) => Number(entry[field]) >= value); return range; },
        gt(field: string, value: number) { filters.push((entry) => Number(entry[field]) > value); return range; },
      };
      const builder = {
        field: (name: string) => name,
        eq: (field: string, value: unknown): Filter => (entry) => entry[field] === value,
        and: (...predicates: Filter[]): Filter => (entry) => predicates.every((filter) => filter(entry)),
        or: (...predicates: Filter[]): Filter => (entry) => predicates.some((filter) => filter(entry)),
      };
      let ascending = true;
      const matches = () => {
        const matching = stored(table).filter((entry) => filters.every((filter) => filter(entry)));
        return ascending ? matching : matching.reverse();
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        filter(apply: (input: typeof builder) => Filter) { filters.push(apply(builder)); return query; },
        order(direction: string) { if (direction === "desc") ascending = false; return query; },
        collect: async () => matches(),
        take: async (limit: number) => matches().slice(0, limit),
        paginate: async ({ cursor, numItems }: { cursor: string | null; numItems: number }) => {
          const offset = Number(cursor ?? 0);
          const end = offset + numItems;
          const matching = matches();
          return { page: matching.slice(offset, end), continueCursor: String(end), isDone: matching.length <= end };
        },
        first: async () => matches()[0] ?? null,
        unique: async () => {
          const result = matches();
          assert.ok(result.length <= 1, `Duplicate result in ${table}`);
          return result[0] ?? null;
        },
        async *[Symbol.asyncIterator]() { yield* matches(); },
      };
      return query;
    },
  };

  function put(table: string, data: object, creationTime = 1_000 + count) {
    const id = `${table}-${++count}`;
    rows.set(table, [...stored(table), { ...data, _id: id, _creationTime: creationTime }]);
    return id;
  }

  return {
    ctx: { db } as unknown as MutationCtx,
    put,
    all: (table: string) => stored(table),
  };
}

function telegramWebhook(ctx: ActionCtx, update: object) {
  const route = http.lookup("/telegram/webhook", "POST");
  assert.ok(route);
  const handler = route[0] as unknown as { _handler(context: ActionCtx, request: Request): Promise<Response> };
  return handler._handler(ctx, new Request("https://corridor.convex.site/telegram/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "fake-webhook-secret" },
    body: JSON.stringify(update),
  }));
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

test("a replayed Telegram stop cannot unlink a newer connection", async (t) => {
  configure(t);
  const db = dbFixture();
  const replies: unknown[] = [];
  const actionCtx = {
    runMutation: async (reference: unknown, args: FunctionArgs<typeof internal.telegram.stopChat>) => {
      assert.equal(getFunctionName(reference as Parameters<typeof getFunctionName>[0]), "telegram:stopChat");
      return callHandler(internal.telegram.stopChat, stopChat, db.ctx, args);
    },
    runAction: async (_reference: unknown, args: unknown) => { replies.push(args); },
  } as unknown as ActionCtx;
  const stop = (date: number) => telegramWebhook(actionCtx, {
    update_id: date,
    message: { text: "/stop", date, chat: { id: 101, type: "private" } },
  });

  db.put("telegramLinks", { userId, chatId: "101" }, 20_000);
  assert.equal((await stop(21)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 1);

  db.put("telegramLinks", { userId, chatId: "101" }, 30_000);
  assert.equal((await stop(29)).status, 200);
  assert.equal(db.all("telegramLinks").length, 1);
  assert.equal(replies.length, 1);

  assert.equal((await stop(31)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 2);
});
