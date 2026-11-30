import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx, MutationCtx } from "../convex/_generated/server";
import http from "../convex/http";
import { hashAccessToken } from "../convex/lib/auth";
import { handleWebhookUpdate, notifyTaskOpened } from "../convex/telegram";
import { classifyTelegramFailure, send } from "../convex/telegramSender";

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
  const jobs: { delay: number; name: string; args: unknown }[] = [];
  const queries: string[] = [];
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    get: async (table: string, id: string) => stored(table).find((entry) => entry._id === id) ?? null,
    insert: async (table: string, data: object) => put(table, data, Date.now()),
    patch: async (table: string, id: string, patch: object) => {
      assert.ok(stored(table).some((entry) => entry._id === id), `Missing ${id}`);
      rows.set(table, stored(table).map((entry) => entry._id === id ? { ...entry, ...patch } : entry));
    },
    delete: async (table: string, id: string) => rows.set(table, stored(table).filter((entry) => entry._id !== id)),
    query(table: string) {
      queries.push(table);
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
    ctx: {
      db,
      scheduler: {
        runAfter: async (delay: number, reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
          jobs.push({ delay, name: getFunctionName(reference), args });
        },
      },
    } as unknown as MutationCtx,
    put,
    all: (table: string) => stored(table),
    jobs,
    queries,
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

function webhookActionCtx(db: ReturnType<typeof dbFixture>) {
  const replies: unknown[] = [];
  const actionCtx = {
    runMutation: async (reference: unknown, args: FunctionArgs<typeof internal.telegram.handleWebhookUpdate>) => {
      assert.equal(getFunctionName(reference as Parameters<typeof getFunctionName>[0]), "telegram:handleWebhookUpdate");
      return callHandler(internal.telegram.handleWebhookUpdate, handleWebhookUpdate, db.ctx, args);
    },
    runAction: async (_reference: unknown, args: unknown) => { replies.push(args); },
  } as unknown as ActionCtx;
  return { actionCtx, replies };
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
  const { actionCtx, replies } = webhookActionCtx(db);
  const stop = (date: number) => telegramWebhook(actionCtx, {
    update_id: date,
    message: { text: "/stop", date, chat: { id: 101, type: "private" } },
  });

  db.put("telegramLinks", { userId, chatId: "101" }, 20_000);
  assert.equal((await stop(21)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 1);

  db.put("telegramLinks", { userId, chatId: "101" }, 30_800);
  assert.equal((await stop(29)).status, 200);
  assert.equal(db.all("telegramLinks").length, 1);
  assert.equal(replies.length, 1);

  assert.equal((await stop(30)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 2);
});

test("Telegram orders start and stop updates sent in the same second", async (t) => {
  configure(t);
  const db = dbFixture();
  const { actionCtx, replies } = webhookActionCtx(db);
  const code = "a".repeat(64);
  db.put("telegramLinkCodes", { userId, codeHash: await hashAccessToken(code), expiresAt: Date.now() + 60_000 });

  const update = (updateId: number, text: string) => telegramWebhook(actionCtx, {
    update_id: updateId,
    message: { text, date: 1, chat: { id: 101, type: "private" } },
  });

  assert.equal((await update(50, `/start ${code}`)).status, 200);
  assert.equal(db.all("telegramLinks").length, 1);
  assert.equal(db.all("telegramLinks")[0].startMessageDate, 1_000);
  assert.ok(db.all("telegramLinks")[0]._creationTime > 2_000);
  assert.equal(db.all("telegramWebhookUpdates")[0]?.updateId, 50);
  assert.equal(replies.length, 1);

  assert.equal((await update(52, "hello")).status, 200);
  assert.equal((await update(50, `/start ${code}`)).status, 200);
  assert.equal(replies.length, 1);

  assert.equal((await update(49, "/stop")).status, 200);
  assert.equal(db.all("telegramLinks").length, 1);
  assert.equal(replies.length, 1);

  assert.equal((await update(51, "/stop")).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 2);
});

test("a delayed Telegram link insert still honors a stop sent later", async (t) => {
  configure(t);
  t.mock.method(Date, "now", () => 102_000);
  const db = dbFixture();
  const { actionCtx, replies } = webhookActionCtx(db);
  const code = "a".repeat(64);
  db.put("telegramLinkCodes", { userId, codeHash: await hashAccessToken(code), expiresAt: 120_000 });
  await telegramWebhook(actionCtx, {
    update_id: 50,
    message: { text: `/start ${code}`, date: 100, chat: { id: 101, type: "private" } },
  });
  await telegramWebhook(actionCtx, {
    update_id: 51,
    message: { text: "/stop", date: 101, chat: { id: 101, type: "private" } },
  });
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(replies.length, 2);
});

test("Telegram remembers a stop even if the older start has not arrived yet", async (t) => {
  configure(t);
  const db = dbFixture();
  const { actionCtx, replies } = webhookActionCtx(db);
  const code = "a".repeat(64);
  db.put("telegramLinkCodes", { userId, codeHash: await hashAccessToken(code), expiresAt: Date.now() + 60_000 });
  const update = (updateId: number, date: number, text: string) => telegramWebhook(actionCtx, {
    update_id: updateId,
    message: { text, date, chat: { id: 101, type: "private" } },
  });

  await update(51, 100, "/stop");
  await update(80, 99, "/stop");
  await update(70, 99, `/start ${code}`);
  await update(50, 100, `/start ${code}`);
  await update(51, 100, "/stop");
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(db.all("telegramLinkCodes").length, 1);
  assert.equal(db.all("telegramWebhookUpdates").length, 4);
  assert.equal(replies.length, 0);

  await update(52, 100, `/start ${code}`);
  assert.equal(db.all("telegramLinks")[0]?.startUpdateId, 52);
  assert.equal(replies.length, 1);
});

test("Telegram webhook drops a redelivered update id but accepts a lower one", async (t) => {
  configure(t);
  const db = dbFixture();
  const { actionCtx, replies } = webhookActionCtx(db);
  const stop = (updateId: number, date: number) => telegramWebhook(actionCtx, {
    update_id: updateId,
    message: { text: "/stop", date, chat: { id: 101, type: "private" } },
  });
  const lastSeen = () => db.all("telegramWebhookUpdates").at(-1)?.updateId;

  db.put("telegramLinks", { userId, chatId: "101" }, 1_000);
  assert.equal((await stop(100, 2)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(lastSeen(), 100);
  assert.equal(replies.length, 1);

  db.put("telegramLinks", { userId, chatId: "101" }, 10_000);
  assert.equal((await stop(100, 11)).status, 200);
  assert.equal(db.all("telegramLinks").length, 1);
  assert.equal(replies.length, 1);

  // After a quiet week Telegram may restart update ids from a random, possibly lower, value.
  assert.equal((await stop(7, 11)).status, 200);
  assert.equal(db.all("telegramLinks").length, 0);
  assert.equal(lastSeen(), 7);
  assert.equal(replies.length, 2);
});

test("Telegram may accept a reused update id after the retry window", async (t) => {
  configure(t);
  let now = 10_000;
  t.mock.method(Date, "now", () => now);
  const db = dbFixture();
  const { actionCtx, replies } = webhookActionCtx(db);
  const update = (text: string) => telegramWebhook(actionCtx, {
    update_id: 100,
    message: { text, date: now / 1_000, chat: { id: 101, type: "private" } },
  });

  await update("hello");
  now += 24 * 60 * 60 * 1_000;
  db.put("telegramLinks", { userId, chatId: "101" }, now - 1_000);
  await update("/stop");
  assert.equal(replies.length, 1);
  assert.equal(db.all("telegramWebhookUpdates").length, 1);
});

test("Telegram failure classification separates retryable and permanent failures", () => {
  const rateLimited = classifyTelegramFailure(429, { error_code: 429, parameters: { retry_after: 7 } });
  assert.equal(rateLimited.retryable, true);
  assert.equal(rateLimited.retryAfterMs, 7_000);
  assert.equal(rateLimited.unlink, false);
  assert.equal(classifyTelegramFailure(500, null).retryable, true);
  assert.equal(classifyTelegramFailure(0, null).retryable, true);

  const blocked = classifyTelegramFailure(403, { error_code: 403, description: "Forbidden: bot was blocked by the user" });
  assert.equal(blocked.retryable, false);
  assert.equal(blocked.unlink, true);
  const missing = classifyTelegramFailure(400, { error_code: 400, description: "Bad Request: chat not found" });
  assert.equal(missing.retryable, false);
  assert.equal(missing.unlink, true);
  const malformed = classifyTelegramFailure(400, { error_code: 400, description: "Bad Request: message is too long" });
  assert.equal(malformed.retryable, false);
  assert.equal(malformed.unlink, false);
});

test("Telegram retries transient delivery failures with backoff and retry_after", async (t) => {
  configure(t);
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json(
    { ok: false, error_code: 429, parameters: { retry_after: 7 } },
    { status: 429 },
  ));
  const notification = { userId, role: "tester", text: "Payment sent.", path: "/app/tester/work" } as const;
  const { ctx, mutations, scheduled } = senderCtx();

  await callHandler(internal.telegramSender.send, send, ctx, { notification });

  assert.equal(mutations.length, 0);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 7_000);
  assert.deepEqual(scheduled[0].args, { notification, attempt: 1 });
});

test("Telegram network retries back off and stop after the bounded attempts", async (t) => {
  configure(t);
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("network unavailable");
  });
  const notification = { userId, role: "tester", text: "Payment sent.", path: "/app/tester/work" } as const;
  const { ctx, scheduled } = senderCtx();

  await callHandler(internal.telegramSender.send, send, ctx, { notification });
  await callHandler(internal.telegramSender.send, send, ctx, { notification, attempt: 1 });
  await callHandler(internal.telegramSender.send, send, ctx, { notification, attempt: 2 });
  await callHandler(internal.telegramSender.send, send, ctx, { notification, attempt: 3 });

  assert.deepEqual(scheduled.map(({ delay }) => delay), [5_000, 20_000, 60_000]);
  assert.deepEqual(scheduled.map(({ args }) => (args as { attempt: number }).attempt), [1, 2, 3]);
});

test("Telegram permanent chat failures unlink without a retry", async (t) => {
  configure(t);
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json(
    { ok: false, error_code: 400, description: "Bad Request: chat not found" },
    { status: 400 },
  ));
  const notification = { userId, role: "tester", text: "Payment sent.", path: "/app/tester/work" } as const;
  const { ctx, mutations, scheduled } = senderCtx();

  await callHandler(internal.telegramSender.send, send, ctx, { notification });

  assert.equal(scheduled.length, 0);
  assert.deepEqual(mutations, [{ linkId }]);
});

function openTask(db: ReturnType<typeof dbFixture>) {
  const openedAt = 5_000;
  const taskId = db.put("tasks", {
    ownerId: "owner",
    title: "Checkout",
    targetCountryCode: "BR",
    visibility: "public",
    status: "open",
    rewardUsdt: 1,
    createdAt: openedAt,
    expiresAt: Date.now() + 600_000,
  }) as Id<"tasks">;
  return { taskId, openedAt };
}

function fanoutUser(db: ReturnType<typeof dbFixture>, name: string, linked: boolean, profiled = false) {
  const data: Record<string, unknown> = { countryCode: "BR" };
  if (profiled) {
    data.testerProfile = {
      os: "android", deviceModel: "Galaxy A15", carrier: "Vivo", paymentMethods: ["Pix"], languages: ["Portuguese"],
    };
  }
  const id = db.put("users", data) as Id<"users">;
  if (linked) db.put("telegramLinks", { userId: id, chatId: name });
  return id;
}

test("task fan-out skips stats and hold reads for users without Telegram links", async () => {
  const db = dbFixture();
  const { taskId, openedAt } = openTask(db);
  fanoutUser(db, "unlinked", false, true);

  await callHandler(internal.telegram.notifyTaskOpened, notifyTaskOpened, db.ctx, { taskId, openedAt, cursor: null });

  assert.equal(db.jobs.filter(({ name }) => name === "telegramSender:send").length, 0);
  assert.deepEqual(db.queries.filter((table) => table === "claims" || table === "submissions"), []);
});

test("task fan-out caps notifications for one task", async () => {
  const db = dbFixture();
  const { taskId, openedAt } = openTask(db);
  for (let index = 0; index < 105; index++) fanoutUser(db, `linked-${index}`, true);

  let args: FunctionArgs<typeof internal.telegram.notifyTaskOpened> = { taskId, openedAt, cursor: null };
  for (let step = 0; step < 8; step++) {
    const before = db.jobs.length;
    await callHandler(internal.telegram.notifyTaskOpened, notifyTaskOpened, db.ctx, args);
    const continuation = db.jobs.slice(before).find(({ name }) => name === "telegram:notifyTaskOpened");
    if (!continuation) break;
    args = continuation.args as typeof args;
  }

  assert.equal(db.jobs.filter(({ name }) => name === "telegramSender:send").length, 100);
});
