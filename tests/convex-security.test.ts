import assert from "node:assert/strict";
import { test } from "node:test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { releaseClaim } from "../convex/claims";
import { generateUploadUrlForClaim } from "../convex/submissions";
import { getByLinkSecret, reserveVerification } from "../convex/tester";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { MutationCtx } from "../convex/_generated/server";
import { getFirebaseProvider } from "../convex/lib/auth";
import { canAccessClaim, hashClaimAccessToken, isActiveClaim } from "../convex/lib/claims";
import { defaultWalletPolicy, fitsWeeklyCap, WEEK_MS } from "../convex/lib/policy";

const now = Date.now();
const guestToken = "a".repeat(64);
const linkSecret = "b".repeat(64);
const testerId = "tester" as Id<"users">;
const ownerId = "owner" as Id<"users">;
const taskId = "task" as Id<"tasks">;
const claimId = "claim" as Id<"claims">;
const task: Doc<"tasks"> = {
  _id: taskId, _creationTime: now, title: "Check checkout", targetUrl: "https://example.org/",
  ownerId, targetCountryCode: "BR", corridor: "wBRL", checklistPrompt: "Confirm the price",
  rewardUsdt: 1, visibility: "link_only", linkSecret, payoutMode: "manual",
  proofRequirement: "video_required", status: "claimed", activeClaimId: claimId,
  expiresAt: now + 600_000, createdAt: now, updatedAt: now,
};

const firebaseIdentity = {
  issuer: "https://securetoken.google.com/test-project",
  subject: "tester",
  tokenIdentifier: "https://securetoken.google.com/test-project|tester",
};

test("Firebase sign-in provider supports flattened, nested, and serialized claims", () => {
  assert.equal(getFirebaseProvider({
    ...firebaseIdentity, "firebase.sign_in_provider": "google.com",
  }), "google");
  assert.equal(getFirebaseProvider({
    ...firebaseIdentity, firebase: { sign_in_provider: "github.com" },
  }), "github");
  assert.equal(getFirebaseProvider({
    ...firebaseIdentity, firebase: JSON.stringify({ sign_in_provider: "password" }),
  }), "password");
});

test("Firebase sign-in rejects unsupported providers and malformed claims", () => {
  const unsupported = /This Firebase sign-in provider is unsupported/;
  assert.throws(() => getFirebaseProvider({
    ...firebaseIdentity,
    "firebase.sign_in_provider": "anonymous",
    firebase: { sign_in_provider: "google.com" },
  }), unsupported);
  assert.throws(() => getFirebaseProvider({
    ...firebaseIdentity, firebase: { sign_in_provider: "phone" },
  }), unsupported);
  assert.throws(() => getFirebaseProvider({
    ...firebaseIdentity, firebase: "{",
  }), unsupported);
});

async function guestClaim(): Promise<Doc<"claims">> {
  return {
    _id: claimId, _creationTime: now, taskId, nonce: "CQ-TEST-2345", status: "held",
    expiresAt: now + 600_000, createdAt: now, guestAccessHash: await hashClaimAccessToken(guestToken),
  };
}

function callHandler<Ref extends FunctionReference<"query" | "mutation">>(
  _reference: Ref, definition: unknown, ctx: MutationCtx, args: FunctionArgs<Ref>,
): Promise<FunctionReturnType<Ref>> {
  // Convex exposes the raw handler at runtime for tests but omits it from the public function type.
  const registered = definition as {
    _handler(context: MutationCtx, input: FunctionArgs<Ref>): Promise<FunctionReturnType<Ref>>;
  };
  return registered._handler(ctx, args);
}

test("claim credentials are independent of the invitation and account ownership", async () => {
  const claim = await guestClaim();
  assert.equal(await canAccessClaim(claim, undefined, linkSecret), false);
  assert.equal(await canAccessClaim(claim, undefined, guestToken), true);
  assert.equal(await canAccessClaim({ ...claim, guestAccessHash: undefined }, undefined, guestToken), false);
  assert.equal(await canAccessClaim({ ...claim, testerId }, undefined, guestToken), false);
  assert.equal(await canAccessClaim({ ...claim, testerId }, ownerId, guestToken), false);
  assert.equal(await canAccessClaim({ ...claim, testerId }, testerId), true);
});

test("invitation holders cannot access guest claim details, a submission video, or mutations by claim ID", async () => {
  const claim = await guestClaim();
  let readsOfVideo = 0;
  const ctx = {
    auth: { getUserIdentity: async () => null },
    db: {
      get: async (table: string) => table === "claims" ? claim : task,
      normalizeId: () => claimId,
      query: (table: string) => ({
        withIndex: () => ({
          unique: async () => {
            if (table === "tasks") return task;
            if (table === "submissions") return {
              _id: "submission", taskId, videoStorageId: "video",
            };
            return null;
          },
        }),
      }),
    },
    storage: { getUrl: async () => { readsOfVideo++; return "https://example.org/video"; } },
  } as unknown as MutationCtx;
  const params = { claimId, linkSecret };
  const publicResult = await callHandler(api.tester.getByLinkSecret, getByLinkSecret, ctx, params);
  assert.deepEqual(publicResult?.activeClaim, { status: "held" });
  assert.equal(publicResult?.submission, null);
  assert.equal(readsOfVideo, 0);
  assert.equal(publicResult && "linkSecret" in publicResult, false);
  await assert.rejects(callHandler(api.claims.releaseClaim, releaseClaim, ctx, params), /Claim not found/);
  await assert.rejects(
    callHandler(api.submissions.generateUploadUrlForClaim, generateUploadUrlForClaim, ctx, params),
    /Claim not found/,
  );
  await assert.rejects(callHandler(api.tester.reserveVerification, reserveVerification, ctx, {
    claimId, missionNonce: claim.nonce,
  }), /Claim not found/);

  const ownResult = await callHandler(api.tester.getByLinkSecret, getByLinkSecret, ctx, {
    ...params, claimAccessToken: guestToken,
  });
  assert.deepEqual(ownResult?.activeClaim, {
    _id: claimId, nonce: claim.nonce, status: "held", expiresAt: claim.expiresAt, submissionGraceExpiresAt: undefined,
  });
  assert.equal(ownResult?.submission?.videoUrl, "https://example.org/video");
  assert.equal(readsOfVideo, 1);
});

test("claim activity ends at the earlier task or claim deadline and requires the active claim ID", async () => {
  const claim = await guestClaim();
  assert.equal(isActiveClaim(task, claim, now), true);
  assert.equal(isActiveClaim({ ...task, expiresAt: now }, claim, now), false);
  assert.equal(isActiveClaim(task, { ...claim, expiresAt: now }, now), false);
  assert.equal(isActiveClaim({ ...task, activeClaimId: undefined }, claim, now), false);
  assert.equal(isActiveClaim({ ...task, status: "in_review" }, claim, now), false);
});

test("weekly budget includes old settling payouts and recent payments and releases failed payouts", async () => {
  const payouts = [
    { _id: "settling", ownerId, status: "settling", updatedAt: now - 2 * WEEK_MS, rewardUsdt: 1.125 },
    { _id: "paid", ownerId, status: "paid", updatedAt: now, rewardUsdt: 1.375 },
    { _id: "older-paid", ownerId, status: "paid", updatedAt: now - 2 * WEEK_MS, rewardUsdt: 2 },
    { _id: "failed", ownerId, status: "failed", updatedAt: now, rewardUsdt: 2 },
  ] as const;
  type Payout = typeof payouts[number];
  type Range = {
    eq<Column extends keyof Payout>(field: Column, value: Payout[Column]): Range;
    gte(field: "updatedAt", value: number): Range;
    gt(field: "sendStartedAt" | "callsId" | "txHash", value: "" | undefined): Range;
  };
  const db = {
    query: () => ({
      withIndex(index: string, apply: (range: Range) => unknown) {
        let matching: readonly Payout[] = payouts;
        const conditions: Range = {
          eq<Column extends keyof Payout>(field: Column, value: Payout[Column]) {
            matching = matching.filter((payout) => payout[field] === value);
            return conditions;
          },
          gte(field: "updatedAt", value: number) {
            matching = matching.filter((payout) => payout[field] >= value);
            return conditions;
          },
          gt(field, _value) {
            assert.equal(index, `by_owner_status_${field}`);
            matching = [];
            return conditions;
          },
        };
        apply(conditions);
        return { collect: async () => matching };
      },
    }),
  } as unknown as MutationCtx["db"];
  const policy: Doc<"walletPolicies"> = {
    ...defaultWalletPolicy(ownerId, now), weeklyCapUsdt: 4, _creationTime: now,
    _id: "policy" as Id<"walletPolicies">,
  };
  assert.equal(await fitsWeeklyCap({ db }, policy, 1.5, now), true);
  assert.equal(await fitsWeeklyCap({ db }, policy, 1.500001, now), false);
});
