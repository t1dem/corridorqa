import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { claimTask } from "../convex/claims";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { signClaimNetwork } from "../src/lib/claim-network";

const now = Date.now();
const projectId = "d-network-test";
const secret = "fake-test-network-secret";
const testerToken = "tester-account";
const testerId = "tester" as Id<"users">;
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;

const tester: Doc<"users"> = {
  _id: testerId,
  _creationTime: now,
  tokenIdentifier: testerToken,
  email: "tester@example.org",
  name: "Tester",
  authProvider: "google",
  activeRole: "tester",
  countryCode: "BR",
  testerProfile: {
    os: "android",
    deviceModel: "Pixel 8",
    carrier: "Vivo",
    paymentMethods: ["Pix"],
    languages: ["Portuguese"],
  },
  testerStats: { videosSent: 0, videosApproved: 0, totalEarnedUnits: 0, pendingUnits: 0 },
  createdAt: now,
  updatedAt: now,
};

const owner: Doc<"users"> = {
  ...tester,
  _id: ownerId,
  tokenIdentifier: "owner-account",
  activeRole: "client",
  countryCode: undefined,
  testerProfile: undefined,
  testerStats: undefined,
};

const task: Doc<"tasks"> = {
  _id: taskId,
  _creationTime: now,
  title: "Check checkout",
  targetUrl: "https://example.org/",
  ownerId,
  targetCountryCode: "BR",
  corridor: "wBRL",
  checklistPrompt: "Confirm the price",
  rewardUsdt: 1,
  visibility: "public",
  linkSecret: "b".repeat(64),
  payoutMode: "manual",
  proofRequirement: "video_required",
  status: "open",
  expiresAt: now + 600_000,
  createdAt: now,
  updatedAt: now,
};

type Row = { _id: string; _creationTime: number } & Record<string, unknown>;
type Filter = (row: Row) => boolean;

function claimFixture() {
  const rows = new Map<string, Row[]>([
    ["users", [tester, owner]],
    ["tasks", [task]],
    ["claims", []],
    ["walletPolicies", []],
    ["payouts", []],
  ]);
  let count = 0;
  const stored = (table: string) => rows.get(table) ?? [];
  const db = {
    get: async (table: string, id: string) => stored(table).find((entry) => entry._id === id) ?? null,
    insert: async (table: string, args: object) => {
      const id = `${table}-${++count}`;
      rows.set(table, [...stored(table), { ...args, _id: id, _creationTime: Date.now() + count }]);
      return id;
    },
    patch: async (table: string, id: string, patch: object) => {
      rows.set(table, stored(table).map((entry) => entry._id === id ? { ...entry, ...patch } : entry));
    },
    query(table: string) {
      const filters: Filter[] = [];
      const range = {
        eq(field: string, value: unknown) { filters.push((entry) => entry[field] === value); return range; },
        gt(field: string, value: number) { filters.push((entry) => Number(entry[field]) > value); return range; },
      };
      const query = {
        withIndex(_name: string, apply: (input: typeof range) => unknown) { apply(range); return query; },
        collect: async () => stored(table).filter((entry) => filters.every((filter) => filter(entry))),
        take: async (limit: number) => stored(table).filter((entry) => filters.every((filter) => filter(entry))).slice(0, limit),
        first: async () => stored(table).filter((entry) => filters.every((filter) => filter(entry)))[0] ?? null,
        unique: async () => {
          const matching = stored(table).filter((entry) => filters.every((filter) => filter(entry)));
          return matching.length === 1 ? matching[0] : null;
        },
      };
      return query;
    },
  };
  const ctx = {
    db,
    auth: {
      getUserIdentity: async () => ({
        issuer: `https://securetoken.google.com/${projectId}`,
        subject: testerToken,
        tokenIdentifier: testerToken,
      }),
    },
    scheduler: { runAt: async () => undefined },
  } as unknown as MutationCtx;
  return { ctx, all: (table: string) => stored(table) };
}

function setEnv(t: TestContext, key: string, value: string) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function clearEnv(t: TestContext, key: string) {
  const previous = process.env[key];
  delete process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function callHandler<Ref extends FunctionReference<"mutation">>(
  reference: Ref,
  definition: unknown,
  ctx: MutationCtx,
  args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  void reference;
  const registered = definition as {
    _handler(context: MutationCtx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
  };
  return registered._handler(ctx, args);
}

test("an unknown network country cannot claim a matching profile country task", async (t) => {
  setEnv(t, "FIREBASE_PROJECT_ID", projectId);
  setEnv(t, "TESTER_VERIFICATION_SECRET", secret);
  const fixture = claimFixture();
  const networkToken = await signClaimNetwork(secret, testerToken, null, false);

  await assert.rejects(
    callHandler(api.claims.claimTask, claimTask, fixture.ctx, { taskId, networkToken }),
    /We could not confirm your network country/,
  );
  assert.equal(fixture.all("claims").length, 0);
});

test("a missing network verification secret fails closed", async (t) => {
  setEnv(t, "FIREBASE_PROJECT_ID", projectId);
  clearEnv(t, "TESTER_VERIFICATION_SECRET");
  const fixture = claimFixture();

  await assert.rejects(
    callHandler(api.claims.claimTask, claimTask, fixture.ctx, { taskId, networkToken: "invalid" }),
    /Server network verification is not configured/,
  );
  assert.equal(fixture.all("claims").length, 0);
});
